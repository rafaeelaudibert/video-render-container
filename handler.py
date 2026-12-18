"""The renderer as a Runpod Serverless worker: each queued job is handed to runpod-job.mjs."""

import json
import subprocess
from pathlib import Path

import runpod

JOB = str(Path(__file__).with_name("runpod-job.mjs"))
# A year takes a few minutes; anything near this long is stuck.
LIMIT_SECONDS = 25 * 60


def handler(job):
    try:
        done = subprocess.run(
            ["node", JOB],
            input=json.dumps(job["input"]),
            stdout=subprocess.PIPE,
            text=True,
            timeout=LIMIT_SECONDS,
        )
    except subprocess.TimeoutExpired:
        return {"error": f"gave up after {LIMIT_SECONDS} seconds"}
    lines = done.stdout.strip().splitlines()
    for line in lines[:-1]:
        print(line, flush=True)
    try:
        result = json.loads(lines[-1])
    except (IndexError, ValueError):
        return {"error": f"the renderer stopped with code {done.returncode} and no result"}
    if not result.get("ok"):
        return {"error": result.get("error", "failed")}
    return result


runpod.serverless.start({"handler": handler})
