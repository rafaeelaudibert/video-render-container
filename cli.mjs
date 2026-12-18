// Try a render by hand:
//   node cli.mjs <site> <trips.json> <out.mp4> [format] [fps] [year]
import { readFile } from 'node:fs/promises';
import { renderVideo } from './render.mjs';

const [site, docPath, out, format = 'landscape', fps = '30', year] = process.argv.slice(2);
if (!site || !docPath || !out) {
  console.error('usage: node cli.mjs <site> <trips.json> <out.mp4> [landscape|square|portrait] [fps] [year]');
  process.exit(2);
}
const doc = JSON.parse(await readFile(docPath, 'utf8'));
let last = 0;
const done = await renderVideo({
  site,
  doc,
  year: year ? Number(year) : null,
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
