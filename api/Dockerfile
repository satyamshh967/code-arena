# syntax=docker/dockerfile:1
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY migrations migrations
COPY src src
USER node
EXPOSE 4000
CMD ["node", "src/index.ts"]
