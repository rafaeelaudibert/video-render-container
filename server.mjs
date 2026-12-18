// The renderer as a small server. It takes one kind of request, from the site that wants a video:
//   POST /jobs  { id, site, callback, token }   (Authorization: Bearer RENDER_KEY)
// and answers at once. The video is then made in the background, one at a time, and handed
// back to `callback`, which is also where it reads what to draw (job.mjs).
//
// It runs anywhere Node, Chromium and ffmpeg do: the Dockerfile beside it is what Cloudflare
// Containers builds, and the same image works on any other host.
import http from 'node:http';
import { isJob, runJob } from './job.mjs';

const PORT = Number(process.env.PORT ?? 8080);
const KEY = process.env.RENDER_KEY ?? '';
/** Stop the process after this long with nothing to do, so a container is not paid for idle. Unset: never. */
const IDLE_EXIT_SECONDS = Number(process.env.IDLE_EXIT_SECONDS ?? 0);

/** Jobs waiting. One video at a time: a second browser would halve the speed of both. */
const queue = [];
let working = false;
let idleTimer;

function restIfIdle() {
  clearTimeout(idleTimer);
  if (!IDLE_EXIT_SECONDS || working || queue.length) return;
  idleTimer = setTimeout(() => {
    console.log('nothing to do, stopping');
    process.exit(0);
  }, IDLE_EXIT_SECONDS * 1000);
}

async function work() {
  if (working) return;
  working = true;
  clearTimeout(idleTimer);
  for (let job = queue.shift(); job; job = queue.shift()) await runJob(job);
  working = false;
  restIfIdle();
}

http
  .createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true, waiting: queue.length, working });
    if (req.method !== 'POST' || req.url !== '/jobs') return send(404, { error: 'not found' });
    if (!KEY || req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: 'wrong key' });
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 10_000) req.destroy();
    });
    req.on('end', () => {
      let job;
      try {
        job = JSON.parse(body);
      } catch {
        return send(400, { error: 'not JSON' });
      }
      if (!isJob(job)) return send(400, { error: 'not a job' });
      queue.push(job);
      void work();
      send(202, { accepted: true, ahead: queue.length - 1 });
    });
  })
  .listen(PORT, () => {
    console.log(`renderer listening on ${PORT}`);
    restIfIdle();
  });
