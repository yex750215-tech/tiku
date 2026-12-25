// Package app wires CLI subcommands, dependency injection, structured logging,
// and process lifecycle management for WeiXue Tiku.
package app

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"text/tabwriter"
	"time"

	"weixue.com/tiku/internal/config"
	"weixue.com/tiku/internal/repository"
	"weixue.com/tiku/internal/server"
	"weixue.com/tiku/internal/service"
	"weixue.com/tiku/web"
)

// Build metadata populated at link time via -ldflags.
var (
	Version = "1.0.0"
	Commit  = "dev"

	openBrowserFn = launchBrowser
)

// Run executes the CLI command specified by args and returns an exit code.
func Run(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		// Default behavior (including double-clicking tiku.exe on Windows): start local preview server and open browser.
		return runServe(ctx, []string{"-open"}, stdout, stderr)
	}

	switch args[0] {
	case "serve":
		return runServe(ctx, args[1:], stdout, stderr)
	case "validate":
		return runValidate(ctx, args[1:], stdout, stderr)
	case "stats":
		return runStats(ctx, args[1:], stdout, stderr)
	case "version", "-v", "--version":
		fmt.Fprintf(stdout, "weixue-tiku %s (%s, %s/%s, %s)\n", Version, Commit, runtime.GOOS, runtime.GOARCH, runtime.Version())
		return 0
	case "help", "-h", "--help":
		printUsage(stdout)
		return 0
	default:
		if strings.HasPrefix(args[0], "-") {
			return runServe(ctx, args, stdout, stderr)
		}
		fmt.Fprintf(stderr, "unknown command %q\n\n", args[0])
		printUsage(stderr)
		return 2
	}
}

func runServe(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	cfg := config.Default()
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(stderr)

	rootDir := fs.String("root", cfg.RootDir, "project root directory containing data/taxonomy.json and MCP题库数据/")
	host := fs.String("host", cfg.Host, "host interface to bind")
	port := fs.Int("port", cfg.Port, "TCP port to listen on (0 for ephemeral)")
	openBrowser := fs.Bool("open", false, "automatically open browser when server is ready")
	logLevel := fs.String("log-level", cfg.LogLevel, "log level: debug, info, warn, error")
	logFormat := fs.String("log-format", cfg.LogFormat, "log format: text, json")

	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	cfg = cfg.WithRootDir(*rootDir)
	cfg.Host = *host
	cfg.Port = *port
	cfg.OpenBrowser = *openBrowser
	cfg.LogLevel = *logLevel
	cfg.LogFormat = *logFormat

	if err := cfg.Validate(); err != nil {
		fmt.Fprintf(stderr, "configuration error: %v\n", err)
		return 1
	}

	logger := newLogger(stderr, cfg.LogLevel, cfg.LogFormat)

	// If double-clicked (or invoked with -open) while an instance is already
	// running on the same port, reuse it and open the browser instead of failing
	// with "address already in use" and closing the window immediately.
	if cfg.OpenBrowser && cfg.Port > 0 {
		existingURL := browserBaseURL(cfg.Host, cfg.Port)
		if isHealthyTikuServer(ctx, existingURL) {
			fmt.Fprintf(stdout, "检测到威学题库服务已在运行：%s/\n", existingURL)
			if err := openBrowserFn(existingURL + "/"); err != nil {
				logger.Warn("could not open browser automatically", "error", err)
			}
			return 0
		}
	}

	svc, err := buildService(cfg)
	if err != nil {
		logger.Error("failed to initialize service", "error", err)
		return 1
	}

	// Warm taxonomy cache on startup to fail fast on malformed index data.
	books, err := svc.ListBooks(ctx, 0)
	if err != nil {
		logger.Error("failed to load taxonomy index", "error", err)
		return 1
	}
	logger.Info("loaded MCP taxonomy index", "books", len(books))

	staticFS, err := web.StaticFS()
	if err != nil {
		logger.Error("failed to initialize embedded web assets", "error", err)
		return 1
	}

	srv := server.New(cfg, svc, staticFS, logger, Version)

	sigCtx, stop := signal.NotifyContext(ctx, os.Interrupt, syscall.SIGTERM)
	defer stop()

	onReady := func(baseURL string) {
		fmt.Fprintf(stdout, "威学题库服务已启动：%s/\n", baseURL)
		fmt.Fprintf(stdout, "健康检查接口：%s/api/v1/health\n", baseURL)
		if cfg.OpenBrowser {
			fmt.Fprintf(stdout, "正在自动打开默认浏览器...\n")
			go func() {
				if err := openBrowserFn(baseURL + "/"); err != nil {
					logger.Warn("could not open browser automatically", "error", err)
					fmt.Fprintf(stderr, "自动打开浏览器失败，请手动复制访问：%s/\n", baseURL)
				}
			}()
		}
	}

	if err := srv.ListenAndServe(sigCtx, onReady); err != nil {
		logger.Error("server exited with error", "error", err)
		return 1
	}
	return 0
}

func runValidate(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	cfg := config.Default()
	fs := flag.NewFlagSet("validate", flag.ContinueOnError)
	fs.SetOutput(stderr)

	rootDir := fs.String("root", cfg.RootDir, "project root directory")
	asJSON := fs.Bool("json", false, "output validation report as JSON")

	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	cfg = cfg.WithRootDir(*rootDir)
	if err := cfg.Validate(); err != nil {
		fmt.Fprintf(stderr, "configuration error: %v\n", err)
		return 1
	}

	svc, err := buildService(cfg)
	if err != nil {
		fmt.Fprintf(stderr, "init error: %v\n", err)
		return 1
	}

	report, err := svc.Validate(ctx)
	if err != nil {
		fmt.Fprintf(stderr, "validation execution failed: %v\n", err)
		return 1
	}

	if *asJSON {
		enc := json.NewEncoder(stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(report)
	} else {
		tw := tabwriter.NewWriter(stdout, 0, 0, 2, ' ', 0)
		fmt.Fprintf(tw, "BOOK ID\tQUESTIONS\tIMAGES\tERRORS\tWARNINGS\n")
		for _, b := range report.Books {
			fmt.Fprintf(tw, "%s\t%d\t%d\t%d\t%d\n", b.BookID, b.QuestionCount, b.ImageCount, b.ErrorCount, b.WarningCount)
		}
		_ = tw.Flush()
		fmt.Fprintf(stdout, "\nTotal: %d books, %d questions, %d images, %d issues | Passed: %v\n",
			report.TotalBooks, report.TotalQuestions, report.TotalImages, len(report.Issues), report.Passed)
		for _, iss := range report.Issues {
			fmt.Fprintf(stdout, "  [%s] %s (%s %s): %s\n", strings.ToUpper(string(iss.Severity)), iss.Code, iss.BookID, iss.QuestionKey, iss.Message)
		}
	}

	if !report.Passed {
		return 1
	}
	return 0
}

func runStats(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	cfg := config.Default()
	fs := flag.NewFlagSet("stats", flag.ContinueOnError)
	fs.SetOutput(stderr)

	rootDir := fs.String("root", cfg.RootDir, "project root directory")
	asJSON := fs.Bool("json", false, "output statistics as JSON")

	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}

	cfg = cfg.WithRootDir(*rootDir)
	if err := cfg.Validate(); err != nil {
		fmt.Fprintf(stderr, "configuration error: %v\n", err)
		return 1
	}

	svc, err := buildService(cfg)
	if err != nil {
		fmt.Fprintf(stderr, "init error: %v\n", err)
		return 1
	}

	stats, err := svc.GetStats(ctx)
	if err != nil {
		fmt.Fprintf(stderr, "stats error: %v\n", err)
		return 1
	}

	if *asJSON {
		enc := json.NewEncoder(stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(stats)
		return 0
	}

	fmt.Fprintf(stdout, "WeiXue Tiku Statistics\n")
	fmt.Fprintf(stdout, "Subjects: %d | Books: %d | Questions: %d | Images: %d\n\n",
		stats.TotalSubjects, stats.TotalBooks, stats.TotalQuestions, stats.TotalImages)

	tw := tabwriter.NewWriter(stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintf(tw, "MCP QUESTION TYPE\tCOUNT\n")
	types := make([]string, 0, len(stats.TypeCounts))
	for k := range stats.TypeCounts {
		types = append(types, k)
	}
	slices.Sort(types)
	for _, t := range types {
		fmt.Fprintf(tw, "%s\t%d\n", t, stats.TypeCounts[t])
	}
	_ = tw.Flush()
	return 0
}

func buildService(cfg config.Config) (*service.TikuService, error) {
	repo, err := repository.NewFSRepository(cfg.RootDir, cfg.TaxonomyPath, cfg.DataDir)
	if err != nil {
		return nil, err
	}
	return service.New(repo), nil
}

func newLogger(w io.Writer, levelStr, format string) *slog.Logger {
	var level slog.Level
	switch strings.ToLower(strings.TrimSpace(levelStr)) {
	case "debug":
		level = slog.LevelDebug
	case "warn", "warning":
		level = slog.LevelWarn
	case "error":
		level = slog.LevelError
	default:
		level = slog.LevelInfo
	}
	opts := &slog.HandlerOptions{Level: level}
	if strings.EqualFold(strings.TrimSpace(format), "json") {
		return slog.New(slog.NewJSONHandler(w, opts))
	}
	return slog.New(slog.NewTextHandler(w, opts))
}

func browserBaseURL(host string, port int) string {
	h := strings.TrimSpace(host)
	switch h {
	case "", "0.0.0.0", "::", "[::]":
		h = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(h, strconv.Itoa(port))
}

func isHealthyTikuServer(ctx context.Context, baseURL string) bool {
	probeCtx, cancel := context.WithTimeout(ctx, 800*time.Millisecond)
	defer cancel()

	req, err := http.NewRequestWithContext(probeCtx, http.MethodGet, baseURL+"/api/v1/health", nil)
	if err != nil {
		return false
	}
	client := &http.Client{Timeout: 800 * time.Millisecond}
	resp, err := client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return false
	}
	var payload struct {
		OK      bool   `json:"ok"`
		Service string `json:"service"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&payload); err != nil {
		return false
	}
	return payload.OK && payload.Service == "weixue-tiku"
}

func launchBrowser(targetURL string) error {
	switch runtime.GOOS {
	case "windows":
		// Prefer Chrome / Edge with --new-window so the preview reliably pops to
		// the foreground (some third-party default handlers like QuarkHTM exit 0 silently).
		for _, exe := range []string{
			`C:\Program Files\Google\Chrome\Application\chrome.exe`,
			`C:\Program Files (x86)\Google\Chrome\Application\chrome.exe`,
			`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`,
			`C:\Program Files\Microsoft\Edge\Application\msedge.exe`,
		} {
			if _, err := os.Stat(exe); err == nil {
				return exec.Command(exe, "--new-window", targetURL).Start()
			}
		}
		psCmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", "Start-Process '"+strings.ReplaceAll(targetURL, "'", "''")+"'")
		return psCmd.Run()
	case "darwin":
		return exec.Command("open", targetURL).Start()
	default:
		return exec.Command("xdg-open", targetURL).Start()
	}
}

func printUsage(w io.Writer) {
	fmt.Fprint(w, `WeiXue Tiku — MCP Question Bank Server & Validator

Usage:
  tiku [command] [flags]

Commands:
  serve       Start HTTP server with embedded frontend and REST API (default)
  validate    Validate MCP schema, taxonomy mappings, and image assets across all books
  stats       Print live statistics across all configured books and MCP question types
  version     Print version and Go runtime information
  help        Show this help message

Examples:
  tiku serve -port 8788 -open
  tiku validate -json
  tiku stats
`)
}
