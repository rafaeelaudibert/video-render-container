// One render job, start to finish: ask the site that ordered the video what to draw, make the
// video, and send it back. Used by the job server (server.mjs) and by the Runpod worker (runpod-job.mjs).
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderVideo } from './render.mjs';

const FPS = Number(process.env.RENDER_FPS ?? 30);

/**
 * { id, site, callback, token }: `callback` is an address on `site` that answers
 *   GET            -> { page, api, storage, format }  (what to draw; see renderVideo)
 *   PUT  /video    <- the finished MP4
 *   POST /failed   <- { error }
 * each with Authorization: Bearer <token>.
 */
export const isJob = (job) =>
  job &&
  typeof job.id === 'string' &&
  typeof job.token === 'string' &&
  /^https?:\/\//.test(job.site) &&
  typeof job.callback === 'string' &&
  // What to draw is only ever read from, and the video only ever sent to, the site being drawn.
  job.callback.startsWith(`${job.site}/`);

async function callback(job, path, init) {
  const res = await fetch(`${job.callback}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${job.token}`, ...init?.headers },
  });
  if (!res.ok)
    throw new Error(`${init?.method ?? 'GET'} ${path} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res;
}

/**
 * Make one video and hand it back. A failure is reported to the site and returned, not thrown.
 * @returns {Promise<{ok: true, frames: number, seconds: number, bytes: number} | {ok: false, error: string}>}
 */
export async function runJob(job) {
  const dir = await mkdtemp(join(tmpdir(), 'render-'));
  const out = join(dir, 'video.mp4');
  try {
    const details = await (await callback(job, '')).json();
    const done = await renderVideo({
      site: job.site,
      page: details.page,
      api: details.api,
      storage: details.storage,
      format: details.format,
      fps: FPS,
      out,
      token: job.token,
    });
    const { size } = await stat(out);
    console.log(`job ${job.id}: ${done.frames} frames in ${done.seconds.toFixed(0)} s, ${(size / 1e6).toFixed(1)} MB`);
    await callback(job, '/video', {
      method: 'PUT',
      headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(size) },
      body: createReadStream(out),
      duplex: 'half',
    });
    return { ok: true, frames: done.frames, seconds: done.seconds, bytes: size };
  } catch (err) {
    console.error(`job ${job.id} failed:`, err);
    const error = err instanceof Error ? err.message : String(err);
    await callback(job, '/failed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ error: error.slice(0, 1500) }),
    }).catch((e) => console.error(`job ${job.id}: the failure could not be reported:`, e));
    return { ok: false, error };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
