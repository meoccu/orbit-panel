# syntax=docker/dockerfile:1
# Build a stats-enabled sing-box core (with_v2ray_api) first.
FROM golang:1.26-alpine AS core
ARG SINGBOX_VERSION=1.14.4
RUN apk add --no-cache git
WORKDIR /src
RUN git clone --depth 1 --branch "v${SINGBOX_VERSION}" https://github.com/SagerNet/sing-box .
RUN CGO_ENABLED=0 go build \
    -tags "with_v2ray_api,with_quic,with_clash_api,with_acme,with_utls" \
    -trimpath \
    -ldflags "-s -w -X github.com/sagernet/sing-box/constant.Version=${SINGBOX_VERSION}" \
    -o /out/sing-box ./cmd/sing-box

FROM node:24-alpine
RUN apk add --no-cache ca-certificates tzdata
WORKDIR /app
COPY package.json ./
COPY bin ./bin
COPY src ./src
COPY public ./public
COPY docker/entrypoint.sh /entrypoint.sh
COPY --from=core /out/sing-box /opt/orbit-core/sing-box
RUN chmod +x /entrypoint.sh /opt/orbit-core/sing-box
ENV ORBIT_HOME=/data
ENV ORBIT_HOST=0.0.0.0
ENV ORBIT_PORT=8080
VOLUME ["/data"]
EXPOSE 8080
ENTRYPOINT ["/bin/sh", "/entrypoint.sh"]
