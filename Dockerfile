# Cloud Run image for express-proxy. Built by cloudbuild.yaml (scripts/deploy.sh, or CD on push to main).
FROM node:25-slim

WORKDIR /usr/src/app
ENV RUNTIME=prod PORT=8080

# Production dependencies only, exactly as locked.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# .dockerignore is an allowlist: only server.js, components/ and the package files reach the image.
COPY . ./

# Run as the image's unprivileged user. node is PID 1, so it receives Cloud Run's SIGTERM directly.
USER node
EXPOSE 8080
CMD ["node", "server.js"]
