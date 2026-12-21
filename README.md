# video-render-container

Turns a web page into an MP4. A headless Chromium opens your page and asks it for one frame at a time, and
ffmpeg encodes the frames.

Nothing is recorded in real time, so nothing is dropped: a slow machine takes longer and makes the same video.
It suits anything a browser can draw, such as canvas, WebGL and three.js animations, animated charts, or
"year in review" videos made for each user. It has no audio, and the page has to cooperate (see below).

It was made for [Year of Travel](https://yearoftravel.com), but knows nothing about it.

- [Try it in two minutes](#try-it-in-two-minutes)
- [What your page has to do](#what-your-page-has-to-do)
- [Rendering on a server](#rendering-on-a-server)
- [Deploying it](#deploying-it): [Runpod with a graphics card](#on-runpod-with-a-graphics-card), or [any Docker host](#on-any-docker-host)
- [Settings](#settings)
- [When something goes wrong](#when-something-goes-wrong)

## Try it in two minutes

You need Node 22 or later, ffmpeg, and Chrome or Chromium.

```sh
git clone https://github.com/rafaeelaudibert/video-render-container
cd video-render-container
npm install
```

Save this page as `demo.html`. It draws a ball crossing the screen for three seconds:

```html
<!doctype html>
<canvas id="canvas"></canvas>
<script>
  const canvas = document.getElementById('canvas');
  const ctx = canvas.getContext('2d');
  let frame = 0;
  let total = 0;

  window.demo = {
    start(format, fps) {
      [canvas.width, canvas.height] = format === 'portrait' ? [1080, 1920] : [1920, 1080];
      total = 3 * fps;
      return { width: canvas.width, height: canvas.height };
    },
    next() {
      if (frame === total) return null;
      const progress = frame++ / (total - 1);
      ctx.fillStyle = '#1b2563';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#ff4fb0';
      ctx.beginPath();
      ctx.arc(100 + progress * (canvas.width - 200), canvas.height / 2, 80, 0, Math.PI * 2);
      ctx.fill();
      return canvas.toDataURL('image/jpeg', 0.95).split(',')[1];
    },
  };
</script>
```

Serve the folder, and make the video from another terminal:

```sh
python3 -m http.server 8000
```

```sh
node cli.mjs http://localhost:8000/demo.html demo out.mp4 landscape 30
```

`out.mp4` is 90 frames, 3 seconds at 1920×1080. The arguments are the page's address, the name of the object it
puts on `window`, the file to write, the format, and the frames per second. Any `key=file` after those puts the
file's contents in the page's local storage under that key before the page loads.

## What your page has to do

Put an object on `window`, under any name, with two functions:

| Function | Returns |
| --- | --- |
| `start(format, fps)` | `{ width, height }` of the video, in pixels. Both must be even. `format` is whatever string the job was given. |
| `next()` | The next frame, as a base64 JPEG with no `data:` prefix, or `null` after the last one. |

`start` can be `async`, but `next` cannot: it has to return the frame itself, not a promise. So load everything
first. Either load it in `start`, or add the object to `window` only once the page is ready: the renderer waits
up to 60 seconds for it to appear.

**Draw from the frame number, never from the clock.** `requestAnimationFrame`, `Date.now()`, timers and CSS
animations keep running in real time while frames are drawn at another speed. Work out the time as
`frame / fps` and draw that moment. CSS animations can be driven the same way: pause what
`document.getAnimations()` returns and set each one's `currentTime`.

The page is opened with `?render=full` when there is a graphics card, and `?render=light` when there is none, so
it can draw something cheaper (no antialiasing, say). It is also how the page knows that it is being rendered.

With WebGL, read the canvas in the same task that draws it, or create the context with
`preserveDrawingBuffer: true`. Otherwise the frames come out empty.

## Rendering on a server

A server does not take the page's address directly. It takes a small job, asks your site what to draw, and sends
the video back to your site:

```
your site  ── job { id, site, callback, token } ──▶  renderer
your site  ◀── GET  callback ──────────────────────  what should I draw?
your site  ◀── opens the page, asks for frames ────
your site  ◀── PUT  callback/video ────────────────  the MP4
           or  POST callback/failed ───────────────  { "error": "…" }
```

The job:

```json
{
  "id": "42",
  "site": "https://example.com",
  "callback": "https://example.com/render-jobs/42",
  "token": "a random secret made for this job"
}
```

`callback` has to be on `site`, and the renderer must be able to reach both. Your site answers three requests,
each sent with `Authorization: Bearer <token>`:

| Request | What your site does |
| --- | --- |
| `GET callback` | Answers `{ "page": "/demo.html", "api": "demo", "format": "landscape", "storage": {} }`. `page` is a path on `site`, `api` the object's name on `window`, and `storage` (optional) is put in local storage. |
| `PUT callback/video` | Saves the body, an MP4. |
| `POST callback/failed` | Notes the `error`. |

Requests the page makes to `site` carry the token as `X-Render-Token`, so the page can load what is private to that job.
Make a new token for each job, and stop accepting it when the job ends.

### Try the whole exchange

This is a complete site that orders a video of `demo.html`. Save it as `site.mjs`:

```js
import { createWriteStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { pipeline } from 'node:stream/promises';

const site = 'http://localhost:3000';
const job = { id: '42', site, callback: `${site}/render-jobs/42`, token: crypto.randomUUID() };

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, site);
  if (pathname === '/demo.html') {
    res.setHeader('Content-Type', 'text/html');
    return res.end(await readFile('demo.html'));
  }
  if (!pathname.startsWith('/render-jobs/42')) return res.writeHead(404).end();
  if (req.headers.authorization !== `Bearer ${job.token}`) return res.writeHead(401).end();

  if (req.method === 'GET') return res.end(JSON.stringify({ page: '/demo.html', api: 'demo', format: 'landscape' }));
  if (req.method === 'PUT') {
    await pipeline(req, createWriteStream('from-server.mp4'));
    console.log('saved from-server.mp4');
  } else {
    for await (const chunk of req) console.error(String(chunk));
  }
  res.end();
  server.close();
});

server.listen(3000, async () => {
  const answer = await fetch('http://localhost:8080/jobs', {
    method: 'POST',
    headers: { Authorization: 'Bearer dev-key' },
    body: JSON.stringify(job),
  });
  console.log(answer.status, await answer.text());
});
```

Start the renderer, then the site in another terminal:

```sh
RENDER_KEY=dev-key npm start
```

```sh
node site.mjs
```

It prints `202` and that the job was accepted, and a few seconds later `saved from-server.mp4`.

## Deploying it

| | Runpod Serverless | Any Docker host |
| --- | --- | --- |
| Image | `Dockerfile.runpod`, already published | `Dockerfile`, which you build |
| Graphics card | NVIDIA | None: WebGL is drawn by the processor |
| Queue | Runpod's | In memory: one video at a time, and waiting jobs are lost on a restart |
| Best for | WebGL and three.js | 2D pages, short videos, low volume |

As a guide, a 139-second WebGL video at 1080p and 30 fps took 3 min 13 s on an RTX 2000 Ada, about 3 cents. In
software it took about 8 minutes on an M3 Pro, and a small server will be slower.

### On Runpod, with a graphics card

Workers start when a job arrives and stop when the queue is empty, so an idle endpoint costs nothing.

1. In the [Serverless section of the Runpod console](https://www.console.runpod.io/serverless), choose **New
   Endpoint**, then **Import from Docker Registry**.
2. For the container image, use a commit's tag from
   [the published image](https://github.com/rafaeelaudibert/video-render-container/pkgs/container/video-render-container)
   so that it only changes when you change it:

   ```
   ghcr.io/rafaeelaudibert/video-render-container:12e97d8dd259864343d44785177f20901526c903
   ```

3. Configure the endpoint:

   | Setting | Value | Why |
   | --- | --- | --- |
   | Endpoint type | Queue | `handler.py` takes jobs from the queue |
   | GPU | Any 16 GB card | The cheapest ones are enough |
   | Active workers | 0 | Pay only while rendering |
   | Max workers | 1 to begin with | How many videos can be made at once, and so your top spend |
   | Idle timeout | 5 seconds | |
   | Execution timeout | 1800 seconds | The default of 600 stops long videos |
   | Container disk | 10 GB | |

   No environment variables are needed.

4. Deploy it, and create an API key in Runpod's settings. Then check that Chromium is using the card:

   ```sh
   export ENDPOINT_ID=... RUNPOD_API_KEY=...
   curl "https://api.runpod.ai/v2/$ENDPOINT_ID/run" \
     -H "Authorization: Bearer $RUNPOD_API_KEY" -H 'Content-Type: application/json' \
     -d '{ "input": { "selftest": true } }'
   ```

   Ask for the result with the `id` that comes back. The first start is slower, as the image is downloaded.

   ```sh
   curl "https://api.runpod.ai/v2/$ENDPOINT_ID/status/THE_ID" -H "Authorization: Bearer $RUNPOD_API_KEY"
   ```

   `output` should say `"hardware": true`, with the card's name in `drawnWith`.

5. Order videos from your backend by posting the job to the same `/run` address, as `input`:

   ```json
   { "input": { "id": "42", "site": "https://example.com", "callback": "https://example.com/render-jobs/42", "token": "…" } }
   ```

Keep the API key on your server. Your site must be on the public internet: Runpod cannot reach `localhost`.

To run your own version, fork this repository. The workflow in `.github/workflows/image.yml` publishes to this
repository's name, so change its `tags` to yours, push to `main`, and make the package public on GitHub so that
Runpod can pull it.

### On any Docker host

This works on a VPS, Fly.io, Cloud Run, Cloudflare Containers, or anywhere else that runs a container. It needs
no graphics card. Give it at least 2 processors and 2 GB of memory to begin with, and more for WebGL.

```sh
docker build -t video-render-container .
docker run -d -p 8080:8080 -e RENDER_KEY="$(openssl rand -hex 32)" video-render-container
```

Keep the key: your backend sends it with each job. Without a `RENDER_KEY`, every job is refused.

| Request | |
| --- | --- |
| `POST /jobs` | Takes a job, with `Authorization: Bearer <RENDER_KEY>`. Answers `202` at once and makes the video afterwards. |
| `GET /health` | `{ "ok": true, "waiting": 0, "working": false }` |

The video is made after the request is answered, so a host that pauses containers between requests will pause the
render too: turn that off (on Cloud Run, choose instance-based billing).

Put it behind HTTPS, and share the key only with your own backend: whoever has it can make the browser
open any address the server can reach.

## Settings

All are environment variables, and all are optional except `RENDER_KEY` for the HTTP server.

| Variable | Default | |
| --- | --- | --- |
| `RENDER_KEY` | | The key `POST /jobs` asks for |
| `PORT` | `8080` | |
| `IDLE_EXIT_SECONDS` | `0` (never) | Stop the server after this long with no jobs, for hosts that charge by the second and start it again |
| `RENDER_FPS` | `30` | Frames per second of videos made from jobs |
| `RENDER_GPU` | | `1` uses the machine's graphics card, and fails the job if WebGL is drawn in software. `Dockerfile.runpod` sets it |
| `RENDER_GL_FLAGS` | | Replaces the graphics flags given to Chromium, separated by spaces |
| `RENDER_FULL` | | `1` opens the page with `?render=full` even with no graphics card |
| `CHROME_PATH` | found by itself | |
| `FFMPEG_PATH` | `ffmpeg` | |

The videos are H.264 at CRF 20, up to 8 Mbit/s. To change that, edit the ffmpeg arguments in `render.mjs`.

## When something goes wrong

- **`Waiting failed`, after 60 seconds:** the object never appeared on `window`. Check that `api` is its exact name, and
  look for `[page]` lines in the log, which are the page's own errors.
- **`The graphics card is not in use`:** Chromium fell back to drawing in software. On Linux it needs to be told how
  to reach the card, as `Dockerfile.runpod` does.
- **Frames flash pink on an NVIDIA card:** Chromium is using EGL. Use Vulkan, as `Dockerfile.runpod` does.
- **The video is black or empty:** see the note about WebGL above.
- **Something moves at the wrong speed, or is caught halfway:** it still follows the clock and not the frame number.
- **`ffmpeg failed`:** the usual cause is an odd width or height.
- **Fonts or emoji are missing:** the images only have Liberation fonts. Use web fonts in your page, or add font packages to the Dockerfile.

## What is in here

| File | |
| --- | --- |
| `render.mjs` | Makes one video of a page |
| `cli.mjs` | Runs it by hand |
| `job.mjs` | One job: asks the site what to draw, and sends the video back |
| `server.mjs`, `Dockerfile` | Takes jobs over HTTP, without a graphics card |
| `handler.py`, `runpod-job.mjs`, `Dockerfile.runpod` | Takes jobs from a Runpod queue, with an NVIDIA card |

## Licence

[MIT](LICENSE)
