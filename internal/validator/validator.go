// Package validator verifies MCP schema compliance, taxonomy mapping consistency,
// and image asset integrity across all configured question bank datasets.
package validator

import (
	"context"
	"fmt"
	"strings"

	"weixue.com/tiku/internal/domain"
	"weixue.com/tiku/internal/repository"
)

// Severity classifies a validation finding.
type Severity string

const (
	SeverityError   Severity = "error"
	SeverityWarning Severity = "warning"
)

// Issue describes a single schema or asset violation discovered during validation.
type Issue struct {
	Severity    Severity `json:"severity"`
	BookID      string   `json:"bookId,omitempty"`
	QuestionKey string   `json:"questionKey,omitempty"`
	Code        string   `json:"code"`
	Message     string   `json:"message"`
}

// BookReport summarizes validation counters for one book dataset.
type BookReport struct {
	BookID        string `json:"bookId"`
	Label         string `json:"label"`
	QuestionCount int    `json:"questionCount"`
	ImageCount    int    `json:"imageCount"`
	ErrorCount    int    `json:"errorCount"`
	WarningCount  int    `json:"warningCount"`
}

// Report aggregates validation results across the entire question bank.
type Report struct {
	Passed         bool           `json:"passed"`
	TotalBooks     int            `json:"totalBooks"`
	TotalQuestions int            `json:"totalQuestions"`
	TotalImages    int            `json:"totalImages"`
	TypeCounts     map[string]int `json:"typeCounts"`
	Books          []BookReport   `json:"books"`
	Issues         []Issue        `json:"issues"`
}

// Validator validates MCP datasets loaded from a Repository.
type Validator struct {
	repo repository.Repository
}

// New constructs a Validator backed by repo.
func New(repo repository.Repository) *Validator {
	return &Validator{repo: repo}
}

// ValidateAll checks the taxonomy index, every configured book, every question's MCP
// structure, taxonomy mapping coverage, and referenced image assets.
func (v *Validator) ValidateAll(ctx context.Context) (*Report, error) {
	tax, err := v.repo.GetTaxonomy(ctx)
	if err != nil {
		return nil, fmt.Errorf("load taxonomy for validation: %w", err)
	}
	books, err := v.repo.ListBooks(ctx)
	if err != nil {
		return nil, fmt.Errorf("list books for validation: %w", err)
	}

	subjectIDs := make(map[int]struct{}, len(tax.Subjects))
	for _, s := range tax.Subjects {
		subjectIDs[s.ID] = struct{}{}
	}
	groupIDs := make(map[int]struct{})
	for _, b := range tax.Chapters {
		for _, c := range b.Children {
			for _, g := range c.Children {
				groupIDs[g.ID] = struct{}{}
			}
		}
	}

	report := &Report{
		Passed:     true,
		TotalBooks: len(books),
		TypeCounts: make(map[string]int),
		Books:      make([]BookReport, 0, len(books)),
		Issues:     make([]Issue, 0),
	}

	addIssue := func(br *BookReport, sev Severity, bookID, qKey, code, msg string) {
		report.Issues = append(report.Issues, Issue{
			Severity:    sev,
			BookID:      bookID,
			QuestionKey: qKey,
			Code:        code,
			Message:     msg,
		})
		if sev == SeverityError {
			report.Passed = false
			if br != nil {
				br.ErrorCount++
			}
		} else if br != nil {
			br.WarningCount++
		}
	}

	seenKeys := make(map[string]struct{}, len(tax.QuestionMappings))

	for _, meta := range books {
		if err := ctx.Err(); err != nil {
			return nil, err
		}

		br := BookReport{
			BookID: meta.ID,
			Label:  meta.Label,
		}

		_, ds, err := v.repo.GetBook(ctx, meta.ID)
		if err != nil {
			addIssue(&br, SeverityError, meta.ID, "", "BOOK_LOAD_FAILED", err.Error())
			report.Books = append(report.Books, br)
			continue
		}

		for _, sec := range ds.Sections {
			if strings.TrimSpace(sec.ID) == "" {
				addIssue(&br, SeverityError, meta.ID, "", "EMPTY_SECTION_ID", fmt.Sprintf("section %q has empty id", sec.Title))
			}

			for _, q := range sec.Questions {
				br.QuestionCount++
				report.TotalQuestions++
				qKey := domain.MappingKey(sec.ID, q.Num)

				if _, dup := seenKeys[qKey]; dup {
					addIssue(&br, SeverityError, meta.ID, qKey, "DUPLICATE_QUESTION_KEY", "duplicate question key across datasets")
				}
				seenKeys[qKey] = struct{}{}

				v.validateQuestion(&br, meta.ID, qKey, q, tax, subjectIDs, groupIDs, report, addIssue)
			}
		}

		if meta.QuestionCount > 0 && br.QuestionCount != meta.QuestionCount {
			addIssue(&br, SeverityWarning, meta.ID, "", "BOOK_COUNT_MISMATCH",
				fmt.Sprintf("taxonomy declares %d questions but dataset contains %d", meta.QuestionCount, br.QuestionCount))
		}

		report.Books = append(report.Books, br)
	}

	return report, nil
}

func (v *Validator) validateQuestion(
	br *BookReport,
	bookID, qKey string,
	q domain.Question,
	tax *domain.Taxonomy,
	subjectIDs, groupIDs map[int]struct{},
	report *Report,
	addIssue func(*BookReport, Severity, string, string, string, string),
) {
	qd := q.Parsed
	if !qd.Type.IsValid() {
		addIssue(br, SeverityError, bookID, qKey, "INVALID_QUESTION_TYPE",
			fmt.Sprintf("unsupported MCP question type %q", qd.Type))
	} else {
		report.TypeCounts[string(qd.Type)]++
	}

	if !qd.Exercise.SubjectID.HasPositive() {
		addIssue(br, SeverityError, bookID, qKey, "MISSING_SUBJECT_ID", "exercise.subject_id must contain a positive subject ID")
	}
	if qd.Exercise.TypeID <= 0 {
		addIssue(br, SeverityError, bookID, qKey, "MISSING_TYPE_ID", "exercise.type_id must be positive")
	}
	if len(qd.Exercise.ItemList) == 0 {
		addIssue(br, SeverityError, bookID, qKey, "EMPTY_ITEM_LIST", "exercise.item_list must not be empty")
	}

	switch qd.Type {
	case domain.TypeSingleChoice, domain.TypeSingleChoiceDropdown, domain.TypeMultipleChoice:
		if len(qd.Exercise.ItemList) > 0 {
			opts := qd.Exercise.ItemList[0].Options
			if len(opts) < 2 {
				addIssue(br, SeverityError, bookID, qKey, "INSUFFICIENT_OPTIONS",
					fmt.Sprintf("%s requires at least 2 options, got %d", qd.Type, len(opts)))
			}
			rightCount := 0
			for _, opt := range opts {
				if opt.IsRight {
					rightCount++
				}
			}
			if rightCount == 0 {
				addIssue(br, SeverityError, bookID, qKey, "NO_CORRECT_OPTION", "choice question has no option with is_right=true")
			} else if (qd.Type == domain.TypeSingleChoice || qd.Type == domain.TypeSingleChoiceDropdown) && rightCount != 1 {
				addIssue(br, SeverityError, bookID, qKey, "MULTIPLE_CORRECT_SINGLE_CHOICE",
					fmt.Sprintf("%s expects exactly 1 right option, got %d", qd.Type, rightCount))
			}
		}
	case domain.TypeFillBlank:
		if len(qd.Exercise.ItemList) > 0 && len(qd.Exercise.ItemList[0].Blanks) == 0 {
			addIssue(br, SeverityError, bookID, qKey, "EMPTY_BLANKS", "fill_blank item_list[0].blanks must not be empty")
		}
	}

	// Verify taxonomy mapping integrity.
	mapping, mapped := tax.QuestionMappings[qKey]
	if !mapped {
		addIssue(br, SeverityError, bookID, qKey, "MISSING_TAXONOMY_MAPPING", "question key absent from taxonomy.questionMappings")
	} else {
		if _, ok := subjectIDs[mapping.SubjectID]; !ok {
			addIssue(br, SeverityError, bookID, qKey, "UNKNOWN_MAPPING_SUBJECT",
				fmt.Sprintf("mapping subject_id %d not found in taxonomy.subjects", mapping.SubjectID))
		}
		if _, ok := groupIDs[mapping.ChapterGroupID]; !ok {
			addIssue(br, SeverityError, bookID, qKey, "UNKNOWN_MAPPING_GROUP",
				fmt.Sprintf("mapping chapter_group_id %d not found in taxonomy.chapters", mapping.ChapterGroupID))
		}
	}

	// Verify every referenced image asset resolves inside MCP题库数据/.
	for _, imgSrc := range qd.ImageSources() {
		br.ImageCount++
		report.TotalImages++
		rel := strings.TrimPrefix(imgSrc, "MCP题库数据/")
		rel = strings.TrimPrefix(rel, "/MCP题库数据/")
		if _, err := v.repo.ResolveMediaPath(rel); err != nil {
			addIssue(br, SeverityError, bookID, qKey, "MISSING_IMAGE_ASSET",
				fmt.Sprintf("referenced image %q could not be resolved: %v", imgSrc, err))
		}
	}
}
