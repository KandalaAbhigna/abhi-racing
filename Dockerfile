# Abhi Racing image.
# The app has zero npm dependencies, so there is no `npm install` step:
# we copy the source and run it. Small image, fast builds, nothing extra to patch.

FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=8080

WORKDIR /app

# Only what the game needs at runtime (tests, docs and CI files stay out, see .dockerignore).
COPY package.json ./
COPY src ./src

# The pipeline passes the git commit here, so /healthz shows exactly which build is running.
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

# Don't run as root inside the container.
USER node

EXPOSE 8080

# Docker marks the container "unhealthy" if /healthz stops answering.
# Uses Node itself, so no curl/wget is needed in the image.
HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Exec form: node is PID 1 and receives SIGTERM from `docker stop` directly,
# so the server can say goodbye to players and shut down cleanly.
CMD ["node", "src/server.js"]
