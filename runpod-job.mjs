// One job for the Runpod worker (handler.py): the job arrives as JSON on standard input, and the
// last line printed is the result as JSON. { "selftest": true } only reports what Chrome draws with.
import { text } from 'node:stream/consumers';
import { isJob, runJob } from './job.mjs';
import { graphics } from './render.mjs';

const input = JSON.parse(await text(process.stdin));
let result;
if (input?.selftest === true) result = { ok: true, ...(await graphics()) };
else if (isJob(input)) result = await runJob(input);
else result = { ok: false, error: 'not a job' };
console.log(JSON.stringify(result));
