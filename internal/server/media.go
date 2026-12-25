package server

import (
	"errors"
	"net/http"
	"strings"

	"weixue.com/tiku/internal/domain"
)

const mediaRoutePrefix = "/MCP题库数据/"

func (s *Server) handleMedia(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}

	// Reject raw path traversal sequences before net/http normalization.
	if strings.Contains(r.URL.RawPath, "..") || strings.Contains(r.URL.Path, "..") {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}

	relPath := strings.TrimPrefix(r.URL.Path, mediaRoutePrefix)
	fullPath, err := s.svc.ResolveMediaPath(relPath)
	if err != nil {
		switch {
		case errors.Is(err, domain.ErrNotFound):
			http.NotFound(w, r)
		case errors.Is(err, domain.ErrForbiddenPath):
			http.Error(w, "Forbidden", http.StatusForbidden)
		default:
			s.logger.Error("failed to resolve media asset", "path", r.URL.Path, "error", err)
			http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		}
		return
	}

	w.Header().Set("Cache-Control", "public, max-age=3600")
	http.ServeFile(w, r, fullPath)
}
