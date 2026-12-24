# syntax=docker/dockerfile:1
# One target per language. Each is a compiler plus the runner, which must start as root to switch users.
FROM golang:1.26-alpine AS box
WORKDIR /src
COPY go.mod ./
COPY proto proto
COPY box box
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /box ./box

FROM python:3.13-slim AS python
COPY --from=box /box /box
ENTRYPOINT ["/box"]

FROM node:24-slim AS node
COPY --from=box /box /box
ENTRYPOINT ["/box"]

FROM debian:13-slim AS cpp
RUN apt-get update && apt-get install -y --no-install-recommends g++ && rm -rf /var/lib/apt/lists/*
ENV TMPDIR=/work
COPY --from=box /box /box
ENTRYPOINT ["/box"]

FROM eclipse-temurin:21-jdk-noble AS java
COPY --from=box /box /box
ENTRYPOINT ["/box"]
