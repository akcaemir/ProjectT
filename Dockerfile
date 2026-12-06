FROM node:22.16.0-bookworm-slim

# Chromium renders the game, FFmpeg encodes it, fonts make names readable, tini reaps Chromium's child processes.
# Mesa is the OpenGL Chromium uses for WebGL: on the NVIDIA card through Direct3D 12 when docker-compose.yml passes
# the GPU in, otherwise llvmpipe on the CPU.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium ffmpeg fonts-dejavu-core ca-certificates tini \
      libgl1-mesa-dri libegl-mesa0 libegl1 libgles2 \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PUPPETEER_SKIP_DOWNLOAD=true \
    CHROME_PATH=/usr/bin/chromium \
    NO_SANDBOX=1 \
    CHROME_EXTRA_ARGS=--use-angle=gl-egl \
    DATA_DIR=/data \
    HOST=0.0.0.0 \
    PORT=8000
# NO_SANDBOX: Chromium's own sandbox needs kernel features Docker's default seccomp profile blocks.
# The container is the sandbox instead: non-root user, and the browser only ever loads our local game page.
# CHROME_EXTRA_ARGS: WebGL on Mesa GL measured ~30% less CPU and higher fps than Chromium's built-in SwiftShader.

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY index.html admin.html ./
COPY src ./src
COPY server ./server
COPY assets ./assets

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server/index.js"]
