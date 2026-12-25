package repository

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"weixue.com/tiku/internal/domain"
)

func setupTestFixture(t *testing.T) (*FSRepository, string) {
	t.Helper()
	root := t.TempDir()
	dataDir := filepath.Join(root, "MCP题库数据")
	bookDir := filepath.Join(dataDir, "book1")
	imgDir := filepath.Join(bookDir, "images")
	taxDir := filepath.Join(root, "data")

	for _, dir := range []string{imgDir, taxDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", dir, err)
		}
	}

	// Write a minimal 1x1 PNG file.
	pngBytes := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	if err := os.WriteFile(filepath.Join(imgDir, "q1.png"), pngBytes, 0o600); err != nil {
		t.Fatalf("write image: %v", err)
	}

	questionsJSON := `{
		"chapterTitle": "Chapter 1",
		"bookCode": "B1",
		"totalQuestions": 1,
		"sections": [
			{
				"id": "sec-1",
				"title": "Exercise 1.1",
				"group": "1.1",
				"pdfPage": 5,
				"questions": [
					{
						"num": "1",
						"data": {
							"type": "short_answer",
							"content": [{"_type": "image", "src": "MCP题库数据/book1/images/q1.png"}],
							"exercise": {
								"title": "Q1",
								"subject_id": 1,
								"type_id": 12,
								"item_list": [{"type_code": "short_answer", "text": []}]
							}
						}
					}
				]
			}
		]
	}`
	if err := os.WriteFile(filepath.Join(bookDir, "questions.json"), []byte(questionsJSON), 0o600); err != nil {
		t.Fatalf("write questions.json: %v", err)
	}

	taxonomyJSON := `{
		"schemaVersion": "1.0",
		"updatedAt": "2026-12-15",
		"subjects": [{"id": 1, "code": "math", "name": "DSE数学"}],
		"chapters": [
			{
				"id": 10,
				"subject_id": 1,
				"code": "B1",
				"name": "Book 1",
				"children": [
					{
						"id": 101,
						"code": "CH01",
						"name": "Chapter 1",
						"shortName": "Book 1 Ch.1 (1题)",
						"sourceFile": "MCP题库数据/book1",
						"dataFile": "MCP题库数据/book1/questions.json",
						"children": [{"id": 10101, "code": "G1", "name": "1.1", "questionCount": 1}]
					}
				]
			}
		],
		"questionMappings": {
			"sec-1::Q1": {"subject_id": 1, "chapter_id": 101, "chapter_group_id": 10101}
		}
	}`
	taxPath := filepath.Join(taxDir, "taxonomy.json")
	if err := os.WriteFile(taxPath, []byte(taxonomyJSON), 0o600); err != nil {
		t.Fatalf("write taxonomy.json: %v", err)
	}

	repo, err := NewFSRepository(root, taxPath, dataDir)
	if err != nil {
		t.Fatalf("NewFSRepository: %v", err)
	}
	return repo, root
}

func TestFSRepositoryConcurrentAccess(t *testing.T) {
	repo, _ := setupTestFixture(t)
	ctx := context.Background()

	var wg sync.WaitGroup
	for range 16 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			books, err := repo.ListBooks(ctx)
			if err != nil {
				t.Errorf("ListBooks: %v", err)
				return
			}
			if len(books) != 1 {
				t.Errorf("len(books) = %d, want 1", len(books))
				return
			}
			_, ds, err := repo.GetBook(ctx, books[0].ID)
			if err != nil {
				t.Errorf("GetBook: %v", err)
				return
			}
			if len(ds.Sections) != 1 || len(ds.Sections[0].Questions) != 1 {
				t.Errorf("unexpected dataset shape: %+v", ds)
			}
		}()
	}
	wg.Wait()
}

func TestFSRepositoryNotFound(t *testing.T) {
	repo, _ := setupTestFixture(t)
	_, _, err := repo.GetBook(context.Background(), "NON_EXISTENT")
	if !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}
}

func TestFSRepositoryResolveMediaPathSecurity(t *testing.T) {
	repo, _ := setupTestFixture(t)

	tests := []struct {
		name    string
		relPath string
		wantErr error
	}{
		{name: "valid png", relPath: "book1/images/q1.png", wantErr: nil},
		{name: "missing png", relPath: "book1/images/missing.png", wantErr: domain.ErrNotFound},
		{name: "path traversal", relPath: "../data/taxonomy.json", wantErr: domain.ErrForbiddenPath},
		{name: "encoded-like traversal", relPath: "book1/../../data/taxonomy.json", wantErr: domain.ErrForbiddenPath},
		{name: "backslash rejected", relPath: `book1\images\q1.png`, wantErr: domain.ErrForbiddenPath},
		{name: "disallowed json extension", relPath: "book1/questions.json", wantErr: domain.ErrForbiddenPath},
		{name: "empty path", relPath: "", wantErr: domain.ErrForbiddenPath},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := repo.ResolveMediaPath(tc.relPath)
			if tc.wantErr == nil {
				if err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				if got == "" {
					t.Fatalf("expected non-empty resolved path")
				}
				return
			}
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("error = %v, want %v", err, tc.wantErr)
			}
		})
	}
}
