package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"testing"
)

func request(t *testing.T, method, path string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, nil)
	rec := httptest.NewRecorder()
	newHandler().ServeHTTP(rec, req)
	return rec
}

func TestHealthz(t *testing.T) {
	rec := request(t, http.MethodGet, "/healthz")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("invalid JSON: %v", err)
	}
	if body["ok"] != true || body["service"] != serviceName || body["mode"] != "shell" {
		t.Fatalf("unexpected health body: %#v", body)
	}
	if body["arch"] != runtime.GOARCH {
		t.Fatalf("arch = %v, want %s", body["arch"], runtime.GOARCH)
	}
}

func TestStatusIsHonestShell(t *testing.T) {
	rec := request(t, http.MethodGet, "/api/v1/status")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var s shellStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &s); err != nil {
		t.Fatalf("invalid JSON: %v", err)
	}
	if s.Schema != "roveplot.shell.car.v1" || !s.Shell || s.Service != serviceName {
		t.Fatalf("unexpected shell metadata: %#v", s)
	}
	if s.Safety.Mode != "HOLD" || s.Safety.RemoteControl || s.Safety.Arm {
		t.Fatalf("shell must not report armed or remote control: %#v", s.Safety)
	}
	if s.Hardware.Lidar != "not_connected" || s.Cloud.Connected {
		t.Fatalf("shell must not fabricate hardware or cloud: %#v / %#v", s.Hardware, s.Cloud)
	}
	if len(s.Warnings) == 0 {
		t.Fatal("expected shell warnings")
	}
}

func TestControlIsNotImplemented(t *testing.T) {
	for _, path := range []string{"/api/v1/control/estop", "/api/v1/control/arm", "/api/v1/control/velocity"} {
		rec := request(t, http.MethodPost, path)
		if rec.Code != http.StatusNotImplemented {
			t.Fatalf("%s status = %d, want 501", path, rec.Code)
		}
		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("invalid JSON: %v", err)
		}
		if body["error"] != "not_implemented" {
			t.Fatalf("%s unexpected body: %#v", path, body)
		}
	}
}

func TestRootAndUnknown(t *testing.T) {
	rec := request(t, http.MethodGet, "/")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("root = %d / %q", rec.Code, rec.Header().Get("Content-Type"))
	}
	if !strings.Contains(rec.Body.String(), "车端空壳") {
		t.Fatal("root page must say 车端空壳")
	}
	if rec := request(t, http.MethodGet, "/no-such"); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown = %d, want 404", rec.Code)
	}
	if rec := request(t, http.MethodPost, "/healthz"); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST /healthz = %d, want 405", rec.Code)
	}
}
