package server

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"strings"

	"weixue.com/tiku/internal/config"
	"weixue.com/tiku/internal/service"
)

const maxHeaderBytes = 1 << 20 // 1 MiB

// Server encapsulates the HTTP server, router, and service dependencies.
type Server struct {
	cfg     config.Config
	svc     *service.TikuService
	logger  *slog.Logger
	version string
	handler http.Handler
	httpSrv *http.Server
}

// New creates a configured Server with REST API routes, safe media delivery, and
// an embedded static web frontend.
func New(cfg config.Config, svc *service.TikuService, webFS fs.FS, logger *slog.Logger, version string) *Server {
	if logger == nil {
		logger = slog.Default()
	}
	s := &Server{
		cfg:     cfg,
		svc:     svc,
		logger:  logger,
		version: version,
	}

	mux := http.NewServeMux()
	// REST API v1 endpoints.
	mux.HandleFunc("GET /api/v1/health", s.handleHealth)
	mux.HandleFunc("GET /api/v1/question-types", s.handleQuestionTypes)
	mux.HandleFunc("GET /api/v1/taxonomy", s.handleTaxonomy)
	mux.HandleFunc("GET /api/v1/books", s.handleListBooks)
	mux.HandleFunc("GET /api/v1/books/{id}/questions", s.handleBookQuestions)
	mux.HandleFunc("GET /api/v1/stats", s.handleStats)
	mux.HandleFunc("GET /api/v1/validate", s.handleValidate)
	mux.HandleFunc("/api/", s.handleAPINotFound)

	// Safe read-only media assets (question images/audio) from MCP题库数据/.
	mux.HandleFunc(mediaRoutePrefix, s.handleMedia)

	// Embedded SPA static frontend.
	if webFS != nil {
		fileServer := http.FileServerFS(webFS)
		mux.Handle("/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/favicon.ico" {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			if strings.HasPrefix(r.URL.Path, "/css/") || strings.HasPrefix(r.URL.Path, "/js/") || strings.HasPrefix(r.URL.Path, "/assets/") {
				w.Header().Set("Cache-Control", "public, max-age=300")
			} else {
				w.Header().Set("Cache-Control", "no-cache")
			}
			fileServer.ServeHTTP(w, r)
		}))
	}

	s.handler = withRecover(logger, withRequestID(withSecurityHeaders(withLogging(logger, withPathGuard(mux)))))
	s.httpSrv = &http.Server{
		Addr:              cfg.Addr(),
		Handler:           s.handler,
		ReadHeaderTimeout: cfg.ReadHeaderTimeout,
		ReadTimeout:       cfg.ReadTimeout,
		WriteTimeout:      cfg.WriteTimeout,
		IdleTimeout:       cfg.IdleTimeout,
		MaxHeaderBytes:    maxHeaderBytes,
	}
	return s
}

// Handler returns the root http.Handler (primarily for httptest integration tests).
func (s *Server) Handler() http.Handler {
	return s.handler
}

// ListenAndServe binds the configured TCP address and blocks until ctx is canceled
// or an unrecoverable listener error occurs, performing graceful shutdown on exit.
func (s *Server) ListenAndServe(ctx context.Context, onReady func(baseURL string)) error {
	ln, err := net.Listen("tcp", s.cfg.Addr())
	if err != nil {
		return fmt.Errorf("listen on %s: %w", s.cfg.Addr(), err)
	}

	baseURL := fmt.Sprintf("http://%s", ln.Addr().String())
	s.logger.Info("WeiXue Tiku server started", "url", baseURL, "root", s.cfg.RootDir)
	if onReady != nil {
		onReady(baseURL)
	}

	errCh := make(chan error, 1)
	go func() {
		if serveErr := s.httpSrv.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			errCh <- serveErr
			return
		}
		errCh <- nil
	}()

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), s.cfg.ShutdownTimeout)
		defer cancel()
		s.logger.Info("shutting down server gracefully")
		if err := s.httpSrv.Shutdown(shutdownCtx); err != nil {
			return fmt.Errorf("graceful shutdown: %w", err)
		}
		return <-errCh
	case err := <-errCh:
		return err
	}
}
