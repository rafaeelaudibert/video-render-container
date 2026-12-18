# video-render-container

Renders videos: a headless browser draws a web page frame by frame and ffmpeg encodes the frames.

The page has to cooperate. It is opened with `?render=light` or `?render=full` added, and must put an
object on `window` with `start(format, fps)`, which returns `{ width, height }`, and `next()`, which
returns one frame as a base64 JPEG, or `null` after the last one.

- `render.mjs` makes one video. `cli.mjs` runs it by hand.
- `job.mjs` is one job: it asks the site that ordered the video what to draw, and sends the MP4 back.
- `server.mjs` takes jobs over HTTP. `handler.py` takes them from a Runpod Serverless queue.
- `Dockerfile` is for a host without a graphics card, `Dockerfile.runpod` for one with an NVIDIA card.

The image built from `Dockerfile.runpod` is published to `ghcr.io/rafaeelaudibert/video-render-container`
on every push to `main`, tagged with the commit.
