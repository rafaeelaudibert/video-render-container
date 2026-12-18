// Try a render by hand:
//   node cli.mjs <page-url> <api> <out.mp4> [format] [fps] [storageKey=file ...]
// e.g. node cli.mjs "http://localhost:8787/page?id=7" frames out.mp4 landscape 30 doc=doc.json
import { readFile } from 'node:fs/promises';
import { renderVideo } from './render.mjs';

const [address, api, out, format = 'landscape', fps = '30', ...stored] = process.argv.slice(2);
if (!address || !api || !out) {
  console.error('usage: node cli.mjs <page-url> <api> <out.mp4> [format] [fps] [storageKey=file ...]');
  process.exit(2);
}
const url = new URL(address);
const storage = {};
for (const entry of stored) {
  const at = entry.indexOf('=');
  storage[entry.slice(0, at)] = await readFile(entry.slice(at + 1), 'utf8');
}
let last = 0;
const done = await renderVideo({
  site: url.origin,
  page: url.pathname + url.search,
  api,
  storage,
  format,
  fps: Number(fps),
  out,
  onProgress({ frames }) {
    if (frames - last >= 300) console.log(`${(last = frames)} frames`);
  },
});
console.log(
  `${done.frames} frames (${(done.frames / Number(fps)).toFixed(1)} s of video, ${done.width}×${done.height}) in ${done.seconds.toFixed(1)} s`,
);
