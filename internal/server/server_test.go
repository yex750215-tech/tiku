package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"testing/fstest"

	"weixue.com/tiku/internal/config"
	"weixue.com/tiku/internal/repository"
	"weixue.com/tiku/internal/service"
)

func newTestServer(t *testing.T) *Server {
	t.Helper()
	root := t.TempDir()
	dataDir := filepath.Join(root, "MCP题库数据")
	bookDir := filepath.Join(dataDir, "demo")
	imgDir := filepath.Join(bookDir, "images")
	taxDir := filepath.Join(root, "data")
	for _, dir := range []string{imgDir, taxDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
	}

	pngBytes := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	if err := os.WriteFile(filepath.Join(imgDir, "fig.png"), pngBytes, 0o600); err != nil {
		t.Fatalf("write png: %v", err)
	}

	questionsJSON := `{
		"chapterTitle": "Demo Chapter",
		"totalQuestions": 2,
		"sections": [{
			"id": "sec-1",
			"title": "Unit 1",
			"questions": [
				{
					"num": "1",
					"data": {
						"type": "short_answer",
						"content": [{"_type": "image", "src": "MCP题库数据/demo/images/fig.png"}],
						"exercise": {"title": "Q1", "subject_id": 1, "type_id": 12, "item_list": [{"type_code": "short_answer", "text": []}]}
					}
				},
				{
					"num": "2",
					"data": {
						"type": "fill_blank",
						"content": [],
						"exercise": {"title": "Q2", "subject_id": 1, "type_id": 11, "item_list": [{"type_code": "fill_blank", "text": [], "blanks": [{"name": "空1", "answer": "42"}]}]}
					}
				}
			]
		}]
	}`
	if err := os.WriteFile(filepath.Join(bookDir, "questions.json"), []byte(questionsJSON), 0o600); err != nil {
		t.Fatalf("write questions: %v", err)
	}

	taxJSON := `{
		"schemaVersion": "1.0",
		"subjects": [{"id": 1, "code": "math", "name": "DSE数学"}],
		"chapters": [{
			"id": 1, "subject_id": 1, "code": "DEMO", "name": "Demo Book",
			"children": [{
				"id": 10, "code": "CH1", "name": "Demo Chapter", "shortName": "Demo (2题)",
				"sourceFile": "MCP题库数据/demo", "dataFile": "MCP题库数据/demo/questions.json",
				"children": [{"id": 100, "code": "G1", "name": "Group 1", "questionCount": 2}]
			}]
		}],
		"questionMappings": {
			"sec-1::Q1": {"subject_id": 1, "chapter_id": 10, "chapter_group_id": 100},
			"sec-1::Q2": {"subject_id": 1, "chapter_id": 10, "chapter_group_id": 100}
		}
	}`
	taxPath := filepath.Join(taxDir, "taxonomy.json")
	if err := os.WriteFile(taxPath, []byte(taxJSON), 0o600); err != nil {
		t.Fatalf("write taxonomy: %v", err)
	}

	repo, err := repository.NewFSRepository(root, taxPath, dataDir)
	if err != nil {
		t.Fatalf("NewFSRepository: %v", err)
	}
	svc := service.New(repo)
	webFS := fstest.MapFS{
		"index.html": {Data: []byte("<!doctype html><html><body>tiku</body></html>")},
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	return New(config.Default().WithRootDir(root), svc, webFS, logger, "test")
}

func TestServerEndpoints(t *testing.T) {
	srv := newTestServer(t)
	h := srv.Handler()

	t.Run("health check and security headers", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/health", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		if rec.Header().Get("X-Request-Id") == "" {
			t.Errorf("missing X-Request-Id header")
		}
		if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("missing X-Content-Type-Options header")
		}
		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if body["ok"] != true || body["booksCount"] != float64(1) {
			t.Fatalf("unexpected health body: %+v", body)
		}
	})

	t.Run("question types returns 16 MCP types", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/question-types", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		var body struct {
			Total int `json:"total"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		if body.Total != 16 {
			t.Fatalf("total = %d, want 16", body.Total)
		}
	})

	t.Run("filter book questions by MCP type", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/books/DEMO_CH1_10/questions?type=fill_blank", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200, body=%s", rec.Code, rec.Body.String())
		}
		var body struct {
			TotalQuestions int `json:"totalQuestions"`
			FilteredCount  int `json:"filteredCount"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		if body.TotalQuestions != 2 || body.FilteredCount != 1 {
			t.Fatalf("got total=%d filtered=%d, want 2 and 1", body.TotalQuestions, body.FilteredCount)
		}
	})

	t.Run("invalid type returns 400", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/books/DEMO_CH1_10/questions?type=unknown", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("status = %d, want 400", rec.Code)
		}
	})

	t.Run("missing book returns 404", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/books/NO_SUCH_BOOK/questions", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("status = %d, want 404", rec.Code)
		}
	})

	t.Run("unknown API route returns 404 JSON", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/does-not-exist", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("status = %d, want 404", rec.Code)
		}
	})

	t.Run("validate endpoint passes clean fixture", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/validate", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200", rec.Code)
		}
		var body struct {
			OK bool `json:"ok"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		if !body.OK {
			t.Fatalf("expected validate ok=true, body=%s", rec.Body.String())
		}
	})

	t.Run("media serves valid PNG and blocks JSON & traversal", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/MCP题库数据/demo/images/fig.png", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("png status = %d, want 200", rec.Code)
		}

		reqJSON := httptest.NewRequest(http.MethodGet, "/MCP题库数据/demo/questions.json", nil)
		recJSON := httptest.NewRecorder()
		h.ServeHTTP(recJSON, reqJSON)
		if recJSON.Code != http.StatusForbidden {
			t.Fatalf("json media status = %d, want 403", recJSON.Code)
		}

		reqTrav := httptest.NewRequest(http.MethodGet, "/MCP题库数据/../data/taxonomy.json", nil)
		recTrav := httptest.NewRecorder()
		h.ServeHTTP(recTrav, reqTrav)
		if recTrav.Code != http.StatusForbidden {
			t.Fatalf("traversal status = %d, want 403", recTrav.Code)
		}
	})

	t.Run("embedded frontend served at root", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/", nil)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("root status = %d, want 200", rec.Code)
		}
	})
}
