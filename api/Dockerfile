# syntax=docker/dockerfile:1
# The API, which also serves the web app. Build from the repository folder: docker build -f api/Dockerfile .
FROM node:24-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web .
RUN npm run build

FROM node:24-alpine
WORKDIR /app
COPY api/package.json api/package-lock.json ./
RUN npm ci --omit=dev
COPY api/migrations migrations
COPY api/src src
COPY --from=web /web/dist web
ENV WEB_DIR=/app/web
USER node
EXPOSE 4000
CMD ["node", "src/index.ts"]
