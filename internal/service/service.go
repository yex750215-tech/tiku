// Package service implements application business logic for querying, filtering,
// summarizing, and validating MCP question bank data.
package service

import (
	"context"
	"fmt"

	"weixue.com/tiku/internal/domain"
	"weixue.com/tiku/internal/repository"
	"weixue.com/tiku/internal/validator"
)

// TikuService orchestrates question bank queries, filtering, statistics, and validation.
type TikuService struct {
	repo      repository.Repository
	validator *validator.Validator
}

// New constructs a TikuService with the provided repository.
func New(repo repository.Repository) *TikuService {
	return &TikuService{
		repo:      repo,
		validator: validator.New(repo),
	}
}

// GetTaxonomy returns the full MCP taxonomy index.
func (s *TikuService) GetTaxonomy(ctx context.Context) (*domain.Taxonomy, error) {
	return s.repo.GetTaxonomy(ctx)
}

// ListBooks returns all configured books, optionally filtered by subjectID (> 0).
func (s *TikuService) ListBooks(ctx context.Context, subjectID int) ([]domain.BookMeta, error) {
	books, err := s.repo.ListBooks(ctx)
	if err != nil {
		return nil, err
	}
	if subjectID <= 0 {
		return books, nil
	}
	filtered := make([]domain.BookMeta, 0, len(books))
	for _, b := range books {
		if b.SubjectID == subjectID {
			filtered = append(filtered, b)
		}
	}
	return filtered, nil
}

// GetBookQuestions returns a book's sections and questions filtered by subject, chapter group,
// and MCP question type. If bookID is empty, the first configured book is returned.
func (s *TikuService) GetBookQuestions(ctx context.Context, bookID string, filter domain.QuestionFilter) (*domain.FilteredBookResponse, error) {
	if filter.Type != "" && !filter.Type.IsValid() {
		return nil, fmt.Errorf("unknown MCP question type %q: %w", filter.Type, domain.ErrInvalidInput)
	}

	if bookID == "" {
		books, err := s.repo.ListBooks(ctx)
		if err != nil {
			return nil, err
		}
		if len(books) == 0 {
			return nil, fmt.Errorf("no books configured: %w", domain.ErrNotFound)
		}
		bookID = books[0].ID
	}

	tax, err := s.repo.GetTaxonomy(ctx)
	if err != nil {
		return nil, err
	}

	meta, ds, err := s.repo.GetBook(ctx, bookID)
	if err != nil {
		return nil, err
	}

	totalQuestions := 0
	filteredCount := 0
	outSections := make([]domain.Section, 0, len(ds.Sections))

	for _, sec := range ds.Sections {
		totalQuestions += len(sec.Questions)
		matched := make([]domain.Question, 0, len(sec.Questions))
		for _, q := range sec.Questions {
			if matchesFilter(sec.ID, q, tax, filter) {
				matched = append(matched, q)
			}
		}
		if len(matched) == 0 {
			continue
		}
		filteredCount += len(matched)
		secCopy := sec
		secCopy.Questions = matched
		outSections = append(outSections, secCopy)
	}

	return &domain.FilteredBookResponse{
		Meta:           meta,
		ChapterTitle:   ds.ChapterTitle,
		BookCode:       ds.BookCode,
		TotalQuestions: totalQuestions,
		FilteredCount:  filteredCount,
		Sections:       outSections,
	}, nil
}

// GetStats computes live statistics across all configured books and datasets.
func (s *TikuService) GetStats(ctx context.Context) (*domain.SystemStats, error) {
	tax, err := s.repo.GetTaxonomy(ctx)
	if err != nil {
		return nil, err
	}
	books, err := s.repo.ListBooks(ctx)
	if err != nil {
		return nil, err
	}

	stats := &domain.SystemStats{
		TotalBooks:    len(books),
		TotalSubjects: len(tax.Subjects),
		TypeCounts:    make(map[string]int),
		Books:         books,
	}

	for _, meta := range books {
		_, ds, err := s.repo.GetBook(ctx, meta.ID)
		if err != nil {
			return nil, fmt.Errorf("load book %q for stats: %w", meta.ID, err)
		}
		for _, sec := range ds.Sections {
			for _, q := range sec.Questions {
				stats.TotalQuestions++
				stats.TypeCounts[string(q.Parsed.Type)]++
				stats.TotalImages += len(q.Parsed.ImageSources())
			}
		}
	}

	return stats, nil
}

// Validate runs a complete MCP schema and asset integrity audit across all datasets.
func (s *TikuService) Validate(ctx context.Context) (*validator.Report, error) {
	return s.validator.ValidateAll(ctx)
}

// ResolveMediaPath resolves a relative path inside MCP题库数据/ for safe static serving.
func (s *TikuService) ResolveMediaPath(relPath string) (string, error) {
	return s.repo.ResolveMediaPath(relPath)
}

func matchesFilter(sectionID string, q domain.Question, tax *domain.Taxonomy, filter domain.QuestionFilter) bool {
	if filter.Type != "" && q.Parsed.Type != filter.Type {
		return false
	}
	if filter.SubjectID <= 0 && filter.GroupID <= 0 {
		return true
	}

	mapping, ok := resolveQuestionMapping(sectionID, q, tax)
	if !ok {
		return false
	}
	if filter.SubjectID > 0 && mapping.SubjectID != filter.SubjectID {
		return false
	}
	if filter.GroupID > 0 && mapping.ChapterGroupID != filter.GroupID {
		return false
	}
	return true
}

func resolveQuestionMapping(sectionID string, q domain.Question, tax *domain.Taxonomy) (domain.QuestionMapping, bool) {
	if tax != nil && tax.QuestionMappings != nil {
		if m, ok := tax.QuestionMappings[domain.MappingKey(sectionID, q.Num)]; ok {
			return m, true
		}
	}
	if len(q.Parsed.Exercise.Tag) > 0 {
		t := q.Parsed.Exercise.Tag[0]
		m := domain.QuestionMapping{SubjectID: t.SubjectID}
		if len(t.ChapterID) > 0 {
			m.ChapterID = t.ChapterID[0]
		}
		return m, true
	}
	return domain.QuestionMapping{}, false
}
