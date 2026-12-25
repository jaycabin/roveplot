// 巡野 ROVEPLOT · 云端空壳（shell）
//
// 这是一个可构建的最小云端容器：只提供自己的健康检查、空壳状态 API 与一个说明页。
// 它不包含：真实账号/OIDC、控制租约、LiveKit SFU、WebSocket 遥测、数据库、对象存储或任何真实机器人数据。
// 它不是 docs/03 的部署实现；所有未接入的服务都必须如实报告为 not_implemented。
package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"
)

const serviceName = "roveplot-cloud"

// 构建时由 -ldflags "-X main.version=... -X main.commit=..." 覆盖。
var (
	version = "0.1.0-shell"
	commit  = "dev"
)

//go:embed web/index.html
var indexHTML string

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

type shellStatus struct {
	Schema   string    `json:"schema"`
	Service  string    `json:"service"`
	Shell    bool      `json:"shell"`
	Version  string    `json:"version"`
	Commit   string    `json:"commit"`
	Build    buildInfo `json:"build"`
	Listen   string    `json:"listen"`
	Services struct {
		API       string `json:"api"`
		Realtime  string `json:"realtime_gateway"`
		Media     string `json:"livekit_media"`
		Database  string `json:"postgres_timescale"`
		Cache     string `json:"valkey"`
		Storage   string `json:"object_storage"`
		Identity  string `json:"keycloak_oidc"`
		DevicePKI string `json:"step_ca_mtls"`
	} `json:"services"`
	Capabilities struct {
		Auth            bool `json:"auth"`
		ControlLease    bool `json:"control_lease"`
		RealtimeWSS     bool `json:"realtime_wss"`
		LiveKit         bool `json:"livekit"`
		MissionStore    bool `json:"mission_store"`
		ObjectUpload    bool `json:"object_upload"`
		RobotConnection bool `json:"robot_connection"`
	} `json:"capabilities"`
	Warnings []string `json:"warnings"`
}

type buildInfo struct {
	Version string `json:"version"`
	Commit  string `json:"commit"`
	GoOS    string `json:"goos"`
	GoArch  string `json:"goarch"`
}

func currentStatus() shellStatus {
	var s shellStatus
	s.Schema = "roveplot.shell.cloud.v1"
	s.Service = serviceName
	s.Shell = true
	s.Version = version
	s.Commit = commit
	s.Build = buildInfo{Version: version, Commit: commit, GoOS: runtime.GOOS, GoArch: runtime.GOARCH}
	s.Listen = envOr("ROVEPLOT_CLOUD_LISTEN", ":8080")

	s.Services.API = "up"
	s.Services.Realtime = "not_implemented"
	s.Services.Media = "not_implemented"
	s.Services.Database = "not_implemented"
	s.Services.Cache = "not_implemented"
	s.Services.Storage = "not_implemented"
	s.Services.Identity = "not_implemented"
	s.Services.DevicePKI = "not_implemented"

	s.Warnings = []string{
		"云端空壳：尚未接入 LiveKit、实时网关、数据库、对象存储、Keycloak 或 step-ca。",
		"这是构建链路占位，不是 docs/03 的生产部署，也不处理任何真实机器人或用户数据。",
	}
	return s
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func methodNotAllowed(w http.ResponseWriter, allow string) {
	w.Header().Set("Allow", allow)
	writeJSON(w, http.StatusMethodNotAllowed, map[string]any{
		"error": "method_not_allowed",
		"allow": allow,
	})
}

func newHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")

		switch {
		case r.URL.Path == "/":
			if r.Method != http.MethodGet {
				methodNotAllowed(w, http.MethodGet)
				return
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Content-Security-Policy",
				"default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
			_, _ = w.Write([]byte(indexHTML))

		case r.URL.Path == "/healthz":
			if r.Method != http.MethodGet {
				methodNotAllowed(w, http.MethodGet)
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":      true,
				"service": serviceName,
				"version": version,
				"arch":    runtime.GOARCH,
				"mode":    "shell",
			})

		case r.URL.Path == "/api/v1/shell":
			if r.Method != http.MethodGet {
				methodNotAllowed(w, http.MethodGet)
				return
			}
			writeJSON(w, http.StatusOK, currentStatus())

		case strings.HasPrefix(r.URL.Path, "/api/"):
			// 所有真实业务面在空壳里都不存在，明确 501 而不是伪造成功。
			writeJSON(w, http.StatusNotImplemented, map[string]any{
				"error":  "not_implemented",
				"shell":  true,
				"detail": "云端空壳尚未接入账号、租约、实时网关、媒体、数据或存储服务。",
			})

		default:
			http.NotFound(w, r)
		}
	})
}

func runServer(listen string) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	srv := &http.Server{
		Addr:              listen,
		Handler:           newHandler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("%s %s (%s/%s, commit %s)", serviceName, version, runtime.GOOS, runtime.GOARCH, commit)
		log.Printf("云端空壳：GET /healthz, GET /api/v1/shell；所有 /api/v1/* 业务面返回 501。")
		log.Printf("listening on %s", listen)
		err := srv.ListenAndServe()
		if errors.Is(err, http.ErrServerClosed) {
			err = nil
		}
		errCh <- err
	}()

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
		return nil
	case err := <-errCh:
		return err
	}
}

func main() {
	log.SetFlags(0)
	log.SetPrefix("cloudd: ")
	listen := envOr("ROVEPLOT_CLOUD_LISTEN", ":8080")
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "version", "--version", "-v":
			fmt.Printf("%s %s (%s/%s, commit %s)\n", serviceName, version, runtime.GOOS, runtime.GOARCH, commit)
			return
		case "serve":
			// 仅支持 serve；地址由环境变量控制（容器内默认为 :8080）。
		default:
			fmt.Fprintf(os.Stderr, "未知命令 %q\n用法：cloudd [serve]\n", os.Args[1])
			os.Exit(2)
		}
	}
	if err := runServer(listen); err != nil {
		log.Fatalf("server error: %v", err)
	}
}
