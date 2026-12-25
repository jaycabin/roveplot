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
	rec := request(t, http.MethodGet, "/api/v1/shell")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var s shellStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &s); err != nil {
		t.Fatalf("invalid JSON: %v", err)
	}
	if s.Schema != "roveplot.shell.cloud.v1" || !s.Shell || s.Service != serviceName {
		t.Fatalf("unexpected shell metadata: %#v", s)
	}
	if s.Services.API != "up" || s.Services.Realtime != "not_implemented" || s.Services.Media != "not_implemented" || s.Services.Database != "not_implemented" {
		t.Fatalf("shell must not claim real services: %#v", s.Services)
	}
	if s.Capabilities.Auth || s.Capabilities.ControlLease || s.Capabilities.LiveKit || s.Capabilities.RobotConnection {
		t.Fatalf("shell must not claim capabilities: %#v", s.Capabilities)
	}
	if len(s.Warnings) == 0 {
		t.Fatal("expected shell warnings")
	}
}

func TestBusinessRoutesAre501(t *testing.T) {
	for _, path := range []string{"/api/v1/robots", "/api/v1/missions", "/api/v1/leases"} {
		rec := request(t, http.MethodPost, path)
		if rec.Code != http.StatusNotImplemented {
			t.Fatalf("%s status = %d, want 501", path, rec.Code)
		}
	}
}

func TestRootAndUnknown(t *testing.T) {
	rec := request(t, http.MethodGet, "/")
	if rec.Code != http.StatusOK || !strings.Contains(rec.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("root = %d / %q", rec.Code, rec.Header().Get("Content-Type"))
	}
	if !strings.Contains(rec.Body.String(), "云端空壳") {
		t.Fatal("root page must say 云端空壳")
	}
	if rec := request(t, http.MethodGet, "/no-such"); rec.Code != http.StatusNotFound {
		t.Fatalf("unknown = %d, want 404", rec.Code)
	}
	if rec := request(t, http.MethodPost, "/healthz"); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST /healthz = %d, want 405", rec.Code)
	}
}
