package service

import (
	"context"
	"encoding/json"
	"errors"
	"testing"

	"weixue.com/tiku/internal/domain"
)

type mockRepo struct {
	tax   *domain.Taxonomy
	books []domain.BookMeta
	byID  map[string]*domain.BookDataset
}

func (m *mockRepo) GetTaxonomy(context.Context) (*domain.Taxonomy, error) { return m.tax, nil }
func (m *mockRepo) ListBooks(context.Context) ([]domain.BookMeta, error)  { return m.books, nil }
func (m *mockRepo) GetBook(_ context.Context, id string) (domain.BookMeta, *domain.BookDataset, error) {
	for _, b := range m.books {
		if b.ID == id {
			return b, m.byID[id], nil
		}
	}
	return domain.BookMeta{}, nil, domain.ErrNotFound
}
func (m *mockRepo) ResolveMediaPath(string) (string, error) { return "", domain.ErrNotFound }

func mustDecodeQ(t *testing.T, num, qType string) domain.Question {
	t.Helper()
	raw := `{"num":"` + num + `","data":{"type":"` + qType + `","content":[],"exercise":{"title":"Q","subject_id":1,"type_id":12,"item_list":[{"type_code":"` + qType + `","text":[]}]}}}`
	var q domain.Question
	if err := json.Unmarshal([]byte(raw), &q); err != nil {
		t.Fatalf("decode q: %v", err)
	}
	return q
}

func TestServiceFilteringAndStats(t *testing.T) {
	tax := &domain.Taxonomy{
		Subjects: []domain.Subject{{ID: 1, Name: "Math"}, {ID: 2, Name: "English"}},
		Chapters: []domain.BookNode{
			{
				ID: 10, SubjectID: 1, Code: "M1",
				Children: []domain.ChapterNode{{ID: 101, Code: "C1", DataFile: "m1.json", Children: []domain.GroupNode{{ID: 10101, QuestionCount: 2}}}},
			},
			{
				ID: 20, SubjectID: 2, Code: "E1",
				Children: []domain.ChapterNode{{ID: 201, Code: "C1", DataFile: "e1.json", Children: []domain.GroupNode{{ID: 20101, QuestionCount: 1}}}},
			},
		},
		QuestionMappings: map[string]domain.QuestionMapping{
			"s1::Q1": {SubjectID: 1, ChapterID: 101, ChapterGroupID: 10101},
			"s1::Q2": {SubjectID: 1, ChapterID: 101, ChapterGroupID: 10102},
			"s2::Q1": {SubjectID: 2, ChapterID: 201, ChapterGroupID: 20101},
		},
	}

	repo := &mockRepo{
		tax:   tax,
		books: tax.BuildBooksManifest(),
		byID: map[string]*domain.BookDataset{
			"M1_C1_101": {
				ChapterTitle: "Math Ch1",
				Sections: []domain.Section{{
					ID: "s1",
					Questions: []domain.Question{
						mustDecodeQ(t, "1", "short_answer"),
						mustDecodeQ(t, "2", "fill_blank"),
					},
				}},
			},
			"E1_C1_201": {
				ChapterTitle: "Eng Ch1",
				Sections: []domain.Section{{
					ID:        "s2",
					Questions: []domain.Question{mustDecodeQ(t, "1", "reading")},
				}},
			},
		},
	}

	svc := New(repo)
	ctx := context.Background()

	// Filter books by subject.
	engBooks, err := svc.ListBooks(ctx, 2)
	if err != nil || len(engBooks) != 1 || engBooks[0].ID != "E1_C1_201" {
		t.Fatalf("ListBooks(2) = %+v, err=%v", engBooks, err)
	}

	// Filter questions by type.
	resp, err := svc.GetBookQuestions(ctx, "M1_C1_101", domain.QuestionFilter{Type: domain.TypeFillBlank})
	if err != nil {
		t.Fatalf("GetBookQuestions: %v", err)
	}
	if resp.TotalQuestions != 2 || resp.FilteredCount != 1 {
		t.Fatalf("Total=%d Filtered=%d, want 2 and 1", resp.TotalQuestions, resp.FilteredCount)
	}

	// Filter questions by group ID.
	resp, err = svc.GetBookQuestions(ctx, "M1_C1_101", domain.QuestionFilter{GroupID: 10101})
	if err != nil || resp.FilteredCount != 1 {
		t.Fatalf("GroupID filter got count=%d err=%v, want 1", resp.FilteredCount, err)
	}

	// Reject invalid MCP type.
	_, err = svc.GetBookQuestions(ctx, "M1_C1_101", domain.QuestionFilter{Type: "invalid"})
	if !errors.Is(err, domain.ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput for bad type, got %v", err)
	}

	// Stats aggregation.
	stats, err := svc.GetStats(ctx)
	if err != nil {
		t.Fatalf("GetStats: %v", err)
	}
	if stats.TotalBooks != 2 || stats.TotalQuestions != 3 || stats.TypeCounts["reading"] != 1 {
		t.Fatalf("unexpected stats: %+v", stats)
	}
}
