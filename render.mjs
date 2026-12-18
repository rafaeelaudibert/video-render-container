// Make a video of someone's year: open the app in a headless browser with their trips, ask it
// for one frame at a time (the page's ?render mode), and pipe the frames to ffmpeg.
// Nothing here depends on how fast the machine is: a slow one takes longer and makes the same file.
/* global window, document -- the functions handed to page.evaluate run in the browser */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

/** Chromium in the Docker image, or Chrome where it lives on a Mac, for trying this locally. */
const CHROME =
  process.env.CHROME_PATH ??
  ['/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync) ??
  '/usr/bin/chromium';
const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg';
// A server has no graphics card: WebGL runs on the processor (SwiftShader), where each frame
// costs a tenth of a second or more. RENDER_GPU=1 uses the machine's own card, for a host that
// has one or for trying this on a laptop.
const GPU = process.env.RENDER_GPU === '1';
/** Ask the page for its cheaper drawing (no multisampling). Off with a graphics card, which does not need it. */
const LIGHT = !GPU && process.env.RENDER_FULL !== '1';
/** Frames asked for in one round trip to the page. */
const BATCH = 6;

// RENDER_GL_FLAGS replaces the flags below, space separated: headless Chrome on a Linux machine
// with a graphics card does not use the card unless told how to reach it.
const GL_FLAGS = process.env.RENDER_GL_FLAGS
  ? process.env.RENDER_GL_FLAGS.split(/\s+/).filter(Boolean)
  : GPU
    ? []
    : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];

const launch = () =>
  puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', '--mute-audio', ...GL_FLAGS],
  });

/** What WebGL is drawn with on this page, e.g. "ANGLE (NVIDIA, Vulkan 1.4 (NVIDIA RTX 2000 Ada…". */
const drawnWith = (page) =>
  page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return 'no WebGL';
    const names = gl.getExtension('WEBGL_debug_renderer_info');
    return String(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  });

const isSoftware = (name) => /swiftshader|llvmpipe|software|no webgl/i.test(name);

/** Open the browser as a render would and say what it draws with: a check that a host's graphics card is in use. */
export async function graphics() {
  const browser = await launch();
  try {
    const name = await drawnWith(await browser.newPage());
    return { drawnWith: name, hardware: !isSoftware(name), browser: await browser.version() };
  } finally {
    await browser.close();
  }
}

/**
 * @param {object} job
 * @param {string} job.site Where the app is served, e.g. https://lifemap.example
 * @param {unknown} job.doc The trips to draw (the same JSON the app keeps).
 * @param {number|null} job.year The year to show, or null for every year.
 * @param {'landscape'|'square'|'portrait'} job.format
 * @param {number} job.fps
 * @param {string} job.out Path of the MP4 to write.
 * @param {string} [job.token] Sent with requests for the account's photos.
 * @param {(done: {frames: number}) => void} [job.onProgress]
 * @returns {Promise<{frames: number, seconds: number, width: number, height: number}>}
 */
export async function renderVideo({ site, doc, year, format, fps, out, token, onProgress }) {
  const started = Date.now();
  const browser = await launch();
  let ffmpeg;
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    page.on('pageerror', (err) => console.error('[page]', err.message));

    // The app reads its trips from local storage: put them there before any of its code runs.
    await page.evaluateOnNewDocument((json) => localStorage.setItem('lifemap.doc', json), JSON.stringify(doc));

    // Photos belong to an account, and the job's token is what lets this browser read them.
    if (token) {
      await page.setRequestInterception(true);
      page.on('request', (request) => {
        const isPhoto = request.url().startsWith(`${site}/api/photos/`);
        void request.continue(isPhoto ? { headers: { ...request.headers(), 'X-Render-Token': token } } : {});
      });
    }

    await page.goto(`${site}/app?render=${LIGHT ? 'light' : 'full'}&year=${year ?? 'all'}`, {
      waitUntil: 'load',
      timeout: 60_000,
    });
    await page.waitForFunction(() => 'lifemapRender' in window, { timeout: 60_000 });
    // A host that is paid for its graphics card must use it: in software the video would come out
    // right, but many times slower, and nobody would notice until the bill.
    if (GPU) {
      const name = await drawnWith(page);
      if (isSoftware(name)) throw new Error(`The graphics card is not in use: WebGL is drawn with ${name}`);
    }
    const info = await page.evaluate((f, rate) => window.lifemapRender.start(f, rate), format, fps);

    ffmpeg = spawn(
      FFMPEG,
      [
        '-loglevel',
        'error',
        '-y',
        '-f',
        'image2pipe',
        '-framerate',
        String(fps),
        '-c:v',
        'mjpeg',
        '-i',
        '-',
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '20',
        '-maxrate',
        '8M',
        '-bufsize',
        '16M',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        out,
      ],
      { stdio: ['pipe', 'inherit', 'inherit'] },
    );
    const encoded = once(ffmpeg, 'close');
    // If ffmpeg dies, writing to it fails; the exit code below says why.
    ffmpeg.stdin.on('error', () => undefined);

    let frames = 0;
    for (;;) {
      const batch = await page.evaluate((count) => {
        const out = [];
        for (let i = 0; i < count; i++) {
          const frame = window.lifemapRender.next();
          if (frame === null) return { frames: out, done: true };
          out.push(frame);
        }
        return { frames: out, done: false };
      }, BATCH);
      for (const frame of batch.frames) {
        if (!ffmpeg.stdin.write(Buffer.from(frame, 'base64'))) await once(ffmpeg.stdin, 'drain');
      }
      frames += batch.frames.length;
      onProgress?.({ frames });
      if (batch.done) break;
      if (ffmpeg.exitCode !== null) throw new Error(`ffmpeg stopped early with code ${ffmpeg.exitCode}`);
    }
    ffmpeg.stdin.end();
    const [code] = await encoded;
    if (code !== 0) throw new Error(`ffmpeg failed with code ${code}`);
    if (!frames) throw new Error('The page produced no frames.');
    return { frames, seconds: (Date.now() - started) / 1000, width: info.width, height: info.height };
  } finally {
    ffmpeg?.kill();
    await browser.close();
  }
}
