# syntax=docker/dockerfile:1
# 巡野 ROVEPLOT · 云端空壳镜像（scratch + 静态 Go 二进制）
# 只包含状态 API、/healthz 与内嵌说明页；没有数据库、LiveKit、WSS 网关、对象存储或身份服务。
ARG GO_VERSION=1.27
FROM golang:${GO_VERSION}-alpine AS build

ARG VERSION=0.1.0-shell
ARG COMMIT=unknown
WORKDIR /src

COPY go.mod ./
COPY main.go ./
COPY web ./web

RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
    go build -trimpath -ldflags "-s -w -X main.version=${VERSION} -X main.commit=${COMMIT}" \
    -o /out/cloudd .

FROM scratch

ARG VERSION=0.1.0-shell
ARG COMMIT=unknown

LABEL org.opencontainers.image.title="roveplot-cloud-shell" \
      org.opencontainers.image.description="RovePlot cloud shell: status API only; no real cloud services" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${COMMIT}" \
      org.opencontainers.image.source="https://github.com/jaycabin/roveplot"

COPY --from=build /out/cloudd /app/cloudd
WORKDIR /app
ENV ROVEPLOT_CLOUD_LISTEN=:8080

# Numeric non-root user; scratch has no /etc/passwd and needs none.
USER 65532:65532
EXPOSE 8080

ENTRYPOINT ["/app/cloudd"]
CMD ["serve"]
