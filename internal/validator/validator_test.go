package validator

import (
	"context"
	"encoding/json"
	"testing"

	"weixue.com/tiku/internal/domain"
)

type stubRepo struct {
	tax    *domain.Taxonomy
	books  []domain.BookMeta
	byID   map[string]*domain.BookDataset
	images map[string]string
}

func (s *stubRepo) GetTaxonomy(context.Context) (*domain.Taxonomy, error) { return s.tax, nil }
func (s *stubRepo) ListBooks(context.Context) ([]domain.BookMeta, error)  { return s.books, nil }
func (s *stubRepo) GetBook(_ context.Context, id string) (domain.BookMeta, *domain.BookDataset, error) {
	for _, b := range s.books {
		if b.ID == id {
			return b, s.byID[id], nil
		}
	}
	return domain.BookMeta{}, nil, domain.ErrNotFound
}
func (s *stubRepo) ResolveMediaPath(rel string) (string, error) {
	if p, ok := s.images[rel]; ok {
		return p, nil
	}
	return "", domain.ErrNotFound
}

func mustQuestion(t *testing.T, raw string) domain.Question {
	t.Helper()
	var q domain.Question
	if err := json.Unmarshal([]byte(raw), &q); err != nil {
		t.Fatalf("unmarshal question: %v", err)
	}
	return q
}

func TestValidatorDetectsViolationsAndPassesValidData(t *testing.T) {
	tax := &domain.Taxonomy{
		Subjects: []domain.Subject{{ID: 1, Name: "Math"}},
		Chapters: []domain.BookNode{
			{
				ID: 10, SubjectID: 1, Code: "B1",
				Children: []domain.ChapterNode{
					{
						ID: 101, Code: "CH01", DataFile: "book1/questions.json",
						Children: []domain.GroupNode{{ID: 10101, QuestionCount: 1}},
					},
				},
			},
		},
		QuestionMappings: map[string]domain.QuestionMapping{
			"sec-1::Q1": {SubjectID: 1, ChapterID: 101, ChapterGroupID: 10101},
		},
	}

	t.Run("valid single_choice with existing image passes", func(t *testing.T) {
		q := mustQuestion(t, `{
			"num":"1",
			"data":{
				"type":"single_choice",
				"content":[{"_type":"image","src":"MCP题库数据/a/1.png"}],
				"exercise":{
					"title":"Q1","subject_id":1,"type_id":7,
					"item_list":[{"type_code":"single_choice","text":[],"options":[
						{"text":[],"is_right":true},{"text":[],"is_right":false}
					]}]
				}
			}
		}`)
		repo := &stubRepo{
			tax:   tax,
			books: tax.BuildBooksManifest(),
			byID: map[string]*domain.BookDataset{
				"B1_CH01_101": {Sections: []domain.Section{{ID: "sec-1", Questions: []domain.Question{q}}}},
			},
			images: map[string]string{"a/1.png": "/abs/a/1.png"},
		}
		rep, err := New(repo).ValidateAll(context.Background())
		if err != nil {
			t.Fatalf("ValidateAll: %v", err)
		}
		if !rep.Passed || len(rep.Issues) != 0 {
			t.Fatalf("expected pass with 0 issues, got passed=%v issues=%+v", rep.Passed, rep.Issues)
		}
	})

	t.Run("catches invalid type, missing image, and missing mapping", func(t *testing.T) {
		q := mustQuestion(t, `{
			"num":"2",
			"data":{
				"type":"bogus_type",
				"content":[{"_type":"image","src":"MCP题库数据/a/missing.png"}],
				"exercise":{"title":"Q2","subject_id":0,"type_id":0,"item_list":[]}
			}
		}`)
		repo := &stubRepo{
			tax:   tax,
			books: tax.BuildBooksManifest(),
			byID: map[string]*domain.BookDataset{
				"B1_CH01_101": {Sections: []domain.Section{{ID: "sec-1", Questions: []domain.Question{q}}}},
			},
			images: map[string]string{},
		}
		rep, err := New(repo).ValidateAll(context.Background())
		if err != nil {
			t.Fatalf("ValidateAll: %v", err)
		}
		if rep.Passed {
			t.Fatalf("expected validation failure")
		}
		codes := map[string]bool{}
		for _, iss := range rep.Issues {
			codes[iss.Code] = true
		}
		for _, want := range []string{"INVALID_QUESTION_TYPE", "MISSING_SUBJECT_ID", "MISSING_TYPE_ID", "EMPTY_ITEM_LIST", "MISSING_TAXONOMY_MAPPING", "MISSING_IMAGE_ASSET"} {
			if !codes[want] {
				t.Errorf("expected issue code %s, got %+v", want, codes)
			}
		}
	})
}
