# The Lifemap renderer: Node, Chromium and ffmpeg. See server.mjs.
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends chromium ffmpeg fonts-liberation ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV CHROME_PATH=/usr/bin/chromium \
    NODE_ENV=production \
    PORT=8080

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY render.mjs job.mjs server.mjs ./

USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
