package app

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestRunVersionAndHelp(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := Run(context.Background(), []string{"version"}, &stdout, &stderr); code != 0 {
		t.Fatalf("version exit code = %d, want 0", code)
	}
	if !strings.Contains(stdout.String(), "weixue-tiku") {
		t.Fatalf("unexpected version output: %q", stdout.String())
	}

	stdout.Reset()
	stderr.Reset()
	if code := Run(context.Background(), []string{"help"}, &stdout, &stderr); code != 0 {
		t.Fatalf("help exit code = %d, want 0", code)
	}
	if !strings.Contains(stdout.String(), "Commands:") {
		t.Fatalf("unexpected help output: %q", stdout.String())
	}
}

func TestRunUnknownCommand(t *testing.T) {
	var stdout, stderr bytes.Buffer
	code := Run(context.Background(), []string{"nonexistent"}, &stdout, &stderr)
	if code != 2 {
		t.Fatalf("unknown command exit code = %d, want 2", code)
	}
	if !strings.Contains(stderr.String(), "unknown command") {
		t.Fatalf("expected unknown command message in stderr, got %q", stderr.String())
	}
}

func TestBrowserBaseURL(t *testing.T) {
	cases := []struct {
		host string
		port int
		want string
	}{
		{"127.0.0.1", 8788, "http://127.0.0.1:8788"},
		{"0.0.0.0", 8788, "http://127.0.0.1:8788"},
		{"::", 8788, "http://127.0.0.1:8788"},
		{"", 9000, "http://127.0.0.1:9000"},
		{"localhost", 8080, "http://localhost:8080"},
	}
	for _, tc := range cases {
		if got := browserBaseURL(tc.host, tc.port); got != tc.want {
			t.Errorf("browserBaseURL(%q, %d) = %q, want %q", tc.host, tc.port, got, tc.want)
		}
	}
}

func TestRunServeReusesExistingInstance(t *testing.T) {
	mockSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/health" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"service":"weixue-tiku","version":"1.0.0"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer mockSrv.Close()

	otherSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"ok":true,"service":"other-service"}`))
	}))
	defer otherSrv.Close()

	if isHealthyTikuServer(context.Background(), otherSrv.URL) {
		t.Fatalf("expected non-tiku server to be rejected by health probe")
	}

	u, err := url.Parse(mockSrv.URL)
	if err != nil {
		t.Fatalf("parse mock url: %v", err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatalf("parse mock port: %v", err)
	}

	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "data"), 0o755); err != nil {
		t.Fatalf("mkdir data: %v", err)
	}
	if err := os.MkdirAll(filepath.Join(root, "MCP题库数据"), 0o755); err != nil {
		t.Fatalf("mkdir data dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(root, "data", "taxonomy.json"), []byte(`{}`), 0o644); err != nil {
		t.Fatalf("write taxonomy: %v", err)
	}

	origOpen := openBrowserFn
	defer func() { openBrowserFn = origOpen }()
	var opened string
	openBrowserFn = func(target string) error {
		opened = target
		return nil
	}

	var stdout, stderr bytes.Buffer
	code := Run(context.Background(), []string{
		"serve", "-root", root, "-host", u.Hostname(), "-port", strconv.Itoa(port), "-open",
	}, &stdout, &stderr)
	if code != 0 {
		t.Fatalf("exit code = %d, want 0 (stderr=%q)", code, stderr.String())
	}
	if opened != mockSrv.URL+"/" {
		t.Fatalf("opened URL = %q, want %q", opened, mockSrv.URL+"/")
	}
	if !strings.Contains(stdout.String(), "检测到威学题库服务已在运行") {
		t.Fatalf("expected reuse message in stdout, got %q", stdout.String())
	}
}
