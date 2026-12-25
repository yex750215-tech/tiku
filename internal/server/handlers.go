package server

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"weixue.com/tiku/internal/domain"
)

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	books, err := s.svc.ListBooks(r.Context(), 0)
	if err != nil {
		writeDomainError(w, r, s.logger, err)
		return
	}
	writeJSON(w, r, s.logger, http.StatusOK, map[string]any{
		"ok":         true,
		"service":    "weixue-tiku",
		"version":    s.version,
		"booksCount": len(books),
	})
}

func (s *Server) handleQuestionTypes(w http.ResponseWriter, r *http.Request) {
	types := domain.SupportedQuestionTypes()
	writeJSON(w, r, s.logger, http.StatusOK, map[string]any{
		"ok":    true,
		"total": len(types),
		"types": types,
	})
}

func (s *Server) handleTaxonomy(w http.ResponseWriter, r *http.Request) {
	tax, err := s.svc.GetTaxonomy(r.Context())
	if err != nil {
		writeDomainError(w, r, s.logger, err)
		return
	}
	books, err := s.svc.ListBooks(r.Context(), 0)
	if err != nil {
		writeDomainError(w, r, s.logger, err)
		return
	}
	writeJSON(w, r, s.logger, http.StatusOK, map[string]any{
		"ok":       true,
		"taxonomy": tax,
		"books":    books,
	})
}

func (s *Server) handleListBooks(w http.ResponseWriter, r *http.Request) {
	subjectID, err := parseOptionalPositiveInt(r.URL.Query().Get("subject_id"), "subject_id")
	if err != nil {
		writeDomainError(w, r, s.logger, err)
		return
	}
	books, err := s.svc.ListBooks(r.Context(), subjectID)
	if err != nil {
		writeDomainError(w, r, s.logger, err)
		return
	}
	writeJSON(w, r, s.logger, http.StatusOK, map[string]any{
		"ok":    true,
		"total": len(books),
		"books": books,
	})
}

func (s *Server) handleBookQuestions(w http.ResponseWriter, r *http.Request) {
	bookID := strings.TrimSpace(r.PathValue("id"))
	subjectID, err := parseOptionalPositiveInt(r.URL.Query().Get("subject_id"), "subject_id")
	if err != nil {
		writeDomainError(w, r, s.logger, err)
		return
	}
	groupID, err := parseOptionalPositiveInt(r.URL.Query().Get("group_id"), "group_id")
	if err != nil {
		writeDomainError(w, r, s.logger, err)
		return
	}
	qType := strings.TrimSpace(r.URL.Query().Get("type"))
	if qType == "all" {
		qType = ""
	}

	resp, err := s.svc.GetBookQuestions(r.Context(), bookID, domain.QuestionFilter{
		SubjectID: subjectID,
		GroupID:   groupID,
		Type:      domain.QuestionType(qType),
	})
	if err != nil {
		writeDomainError(w, r, s.logger, err)
		return
	}
	writeJSON(w, r, s.logger, http.StatusOK, map[string]any{
		"ok":             true,
		"meta":           resp.Meta,
		"chapterTitle":   resp.ChapterTitle,
		"bookCode":       resp.BookCode,
		"totalQuestions": resp.TotalQuestions,
		"filteredCount":  resp.FilteredCount,
		"sections":       resp.Sections,
	})
}

func (s *Server) handleStats(w http.ResponseWriter, r *http.Request) {
	stats, err := s.svc.GetStats(r.Context())
	if err != nil {
		writeDomainError(w, r, s.logger, err)
		return
	}
	writeJSON(w, r, s.logger, http.StatusOK, map[string]any{
		"ok":    true,
		"stats": stats,
	})
}

func (s *Server) handleValidate(w http.ResponseWriter, r *http.Request) {
	report, err := s.svc.Validate(r.Context())
	if err != nil {
		writeDomainError(w, r, s.logger, err)
		return
	}
	writeJSON(w, r, s.logger, http.StatusOK, map[string]any{
		"ok":     report.Passed,
		"report": report,
	})
}

func (s *Server) handleAPINotFound(w http.ResponseWriter, r *http.Request) {
	writeError(w, r, s.logger, http.StatusNotFound, "UNKNOWN_ENDPOINT", fmt.Sprintf("unknown API endpoint: %s", r.URL.Path))
}

func parseOptionalPositiveInt(raw, name string) (int, error) {
	val := strings.TrimSpace(raw)
	if val == "" || val == "all" {
		return 0, nil
	}
	n, err := strconv.Atoi(val)
	if err != nil || n <= 0 {
		return 0, fmt.Errorf("query parameter %q must be a positive integer: %w", name, domain.ErrInvalidInput)
	}
	return n, nil
}
