// 巡野 ROVEPLOT · 车端空壳（shell）
//
// 这是三端空壳的第一版车端进程：只有状态 API、自检与一个内嵌的只读状态页。
// 它不包含：真实运动控制、Nav2、避障、LiDAR/IMU/编码器、安全 MCU 通讯、控制租约或云端链路。
// 所有“安全”字段只描述空壳状态，不能当作安全验收或实车能力。
package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"flag"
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

const serviceName = "roveplot-car"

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

type buildInfo struct {
	Version string `json:"version"`
	Commit  string `json:"commit"`
	GoOS    string `json:"goos"`
	GoArch  string `json:"goarch"`
}

type shellStatus struct {
	Schema   string `json:"schema"`
	Service  string `json:"service"`
	Shell    bool   `json:"shell"`
	Version  string `json:"version"`
	Commit   string `json:"commit"`
	Build    buildInfo `json:"build"`
	Safety   struct {
		Mode          string `json:"mode"`
		Reason        string `json:"reason"`
		HardwareEstop string `json:"hardware_estop"`
		Lease         string `json:"lease"`
		RemoteControl bool   `json:"remote_control"`
		Arm           bool   `json:"arm"`
	} `json:"safety"`
	Navigation struct {
		Mode string  `json:"mode"`
		Map  string  `json:"map"`
		Pose *string `json:"pose"`
	} `json:"navigation"`
	Hardware struct {
		Lidar      string `json:"lidar"`
		IMU        string `json:"imu"`
		Encoders   string `json:"encoders"`
		SafetyMCU  string `json:"safety_mcu"`
		MotorPower string `json:"motor_power"`
	} `json:"hardware"`
	Cloud struct {
		Connected     bool   `json:"connected"`
		Mode          string `json:"mode"`
		Realtime      string `json:"realtime"`
		Media         string `json:"media"`
		ControlLease  string `json:"control_lease"`
	} `json:"cloud"`
	Warnings []string `json:"warnings"`
}

func currentStatus() shellStatus {
	var s shellStatus
	s.Schema = "roveplot.shell.car.v1"
	s.Service = serviceName
	s.Shell = true
	s.Version = version
	s.Commit = commit
	s.Build = buildInfo{Version: version, Commit: commit, GoOS: runtime.GOOS, GoArch: runtime.GOARCH}

	// 未接任何硬件、也未实现安全监督：只能停在 HOLD 的“空壳”表达里。
	s.Safety.Mode = "HOLD"
	s.Safety.Reason = "shell: hardware, safety supervisor, control lease and arm are not implemented"
	s.Safety.HardwareEstop = "not_connected"
	s.Safety.Lease = "none"
	s.Safety.RemoteControl = false
	s.Safety.Arm = false

	s.Navigation.Mode = "IDLE"
	s.Navigation.Map = "none"

	s.Hardware.Lidar = "not_connected"
	s.Hardware.IMU = "not_connected"
	s.Hardware.Encoders = "not_connected"
	s.Hardware.SafetyMCU = "not_connected"
	s.Hardware.MotorPower = "not_connected"

	s.Cloud.Connected = false
	s.Cloud.Mode = "not_configured"
	s.Cloud.Realtime = "not_implemented"
	s.Cloud.Media = "not_implemented"
	s.Cloud.ControlLease = "not_implemented"

	s.Warnings = []string{
		"车端空壳：不包含真实运动控制、安全监督、避障或云端链路。",
		"状态中的 HOLD / not_connected 只表达空壳没有硬件与安全实现，不代表实车已验证安全。",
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

// newHandler 是全部 HTTP 面；不读取真实硬件，不持有真实控制能力。
func newHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")

		switch {
		case r.URL.Path == "/" :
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

		case r.URL.Path == "/api/v1/status":
			if r.Method != http.MethodGet {
				methodNotAllowed(w, http.MethodGet)
				return
			}
			writeJSON(w, http.StatusOK, currentStatus())

		case strings.HasPrefix(r.URL.Path, "/api/v1/control/"):
			// 刻意不实现任何控制面；包括急停、接管、速度、任务。
			writeJSON(w, http.StatusNotImplemented, map[string]any{
				"error":  "not_implemented",
				"shell":  true,
				"detail": "车端空壳没有控制面：无真实运动控制、租约、arm 或急停回路。",
			})

		case strings.HasPrefix(r.URL.Path, "/api/"):
			writeJSON(w, http.StatusNotFound, map[string]any{
				"error": "not_found",
				"shell": true,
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
		log.Printf("车端空壳仅提供状态 API：GET /healthz, GET /api/v1/status；没有真实控制、导航或传感器。")
		log.Printf("listening on http://%s", listen)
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

func serve(args []string) {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	listen := fs.String("listen", envOr("ROVEPLOT_CAR_LISTEN", "127.0.0.1:8090"), "HTTP listen address (loopback by default; no auth in the shell)")
	fs.Usage = func() {
		fmt.Fprintln(fs.Output(), "用法：roverd serve [--listen 127.0.0.1:8090]")
		fmt.Fprintln(fs.Output(), "只读状态 API；默认只绑定本机回环。空壳不包含控制面。")
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		os.Exit(2)
	}
	if err := runServer(*listen); err != nil {
		log.Fatalf("server error: %v", err)
	}
}

func printVersion() {
	fmt.Printf("%s %s (%s/%s, commit %s)\n", serviceName, version, runtime.GOOS, runtime.GOARCH, commit)
}

func printCheck() {
	fmt.Println("巡野 ROVEPLOT · 车端空壳自检")
	fmt.Printf("程序        : %s %s (%s/%s, commit %s)\n", serviceName, version, runtime.GOOS, runtime.GOARCH, commit)
	fmt.Println("安全状态    : SHELL / HOLD（不是硬件状态，也不是实车验证）")
	fmt.Println("传感器      : LiDAR / IMU / 编码器 / 安全 MCU 均未接入")
	fmt.Println("控制面      : 无（无租约、无 arm、无急停回路、无运动输出）")
	fmt.Println("云端        : 未配置")
	fmt.Println("结论        : 空壳可启动；不能用于真实车辆或安全验收。")
}

func usage() {
	fmt.Println("巡野 ROVEPLOT · 车端空壳（headless）")
	fmt.Println()
	fmt.Println("用法：")
	fmt.Println("  roverd version                    输出版本与构建架构")
	fmt.Println("  roverd check                      打印空壳自检与未接入项")
	fmt.Println("  roverd serve [--listen ADDR]      只读状态 API 与自检页（默认 127.0.0.1:8090）")
	fmt.Println("  roverd help                       显示本帮助")
	fmt.Println()
	fmt.Println("边界：空壳不包含真实运动控制、导航、避障、传感器、安全 MCU 或云端链路。")
}

func main() {
	log.SetFlags(0)
	log.SetPrefix("roverd: ")

	if len(os.Args) < 2 {
		usage()
		return
	}
	switch os.Args[1] {
	case "version", "--version", "-v":
		printVersion()
	case "check":
		printCheck()
	case "serve":
		serve(os.Args[2:])
	case "help", "--help", "-h":
		usage()
	default:
		fmt.Fprintf(os.Stderr, "未知命令 %q\n\n", os.Args[1])
		usage()
		os.Exit(2)
	}
}
