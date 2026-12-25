// Package server implements the HTTP transport layer, REST API endpoints,
// safe media serving, middleware, and embedded frontend delivery.
package server

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"weixue.com/tiku/internal/domain"
)

// apiError is the standardized error envelope returned by all JSON API routes.
type apiError struct {
	OK        bool   `json:"ok"`
	Error     string `json:"error"`
	Code      string `json:"code"`
	RequestID string `json:"requestId,omitempty"`
}

func writeJSON(w http.ResponseWriter, r *http.Request, logger *slog.Logger, status int, payload any) {
	body, err := json.Marshal(payload)
	if err != nil {
		logger.Error("failed to marshal JSON response", "path", r.URL.Path, "error", err)
		http.Error(w, `{"ok":false,"error":"internal serialization error","code":"INTERNAL_ERROR"}`, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if r.Method == http.MethodHead {
		return
	}
	if _, err := w.Write(body); err != nil {
		logger.Debug("failed to write HTTP response body", "path", r.URL.Path, "error", err)
	}
}

func writeError(w http.ResponseWriter, r *http.Request, logger *slog.Logger, status int, code, message string) {
	writeJSON(w, r, logger, status, apiError{
		OK:        false,
		Error:     message,
		Code:      code,
		RequestID: requestIDFromContext(r.Context()),
	})
}

func writeDomainError(w http.ResponseWriter, r *http.Request, logger *slog.Logger, err error) {
	switch {
	case errors.Is(err, domain.ErrInvalidInput):
		writeError(w, r, logger, http.StatusBadRequest, "INVALID_INPUT", err.Error())
	case errors.Is(err, domain.ErrForbiddenPath):
		writeError(w, r, logger, http.StatusForbidden, "FORBIDDEN_PATH", "access denied")
	case errors.Is(err, domain.ErrNotFound):
		writeError(w, r, logger, http.StatusNotFound, "NOT_FOUND", err.Error())
	default:
		logger.Error("request failed with internal error", "path", r.URL.Path, "error", err)
		writeError(w, r, logger, http.StatusInternalServerError, "INTERNAL_ERROR", "internal server error")
	}
}
