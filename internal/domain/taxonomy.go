package domain

import "fmt"

// Taxonomy represents the top-level MCP subject, chapter, and question mapping index.
type Taxonomy struct {
	SchemaVersion    string                     `json:"schemaVersion"`
	UpdatedAt        string                     `json:"updatedAt"`
	Note             string                     `json:"note"`
	Subjects         []Subject                  `json:"subjects"`
	Chapters         []BookNode                 `json:"chapters"`
	QuestionMappings map[string]QuestionMapping `json:"questionMappings"`
	Stats            TaxonomyStats              `json:"stats"`
}

// Subject describes an academic subject (e.g., DSE Mathematics, DSE English Reading).
type Subject struct {
	ID          int     `json:"id"`
	Code        string  `json:"code"`
	Name        string  `json:"name"`
	EnglishName string  `json:"englishName,omitempty"`
	Description string  `json:"description,omitempty"`
	Status      string  `json:"status,omitempty"`
	Stages      []Stage `json:"stages,omitempty"`
}

// Stage describes a curriculum stage inside a Subject.
type Stage struct {
	ID     string `json:"id"`
	Code   string `json:"code"`
	Name   string `json:"name"`
	Active bool   `json:"active"`
}

// BookNode is a top-level textbook or practice series containing one or more ChapterNodes.
type BookNode struct {
	ID        int           `json:"id"`
	SubjectID int           `json:"subject_id"`
	Code      string        `json:"code"`
	Name      string        `json:"name"`
	ShortName string        `json:"shortName,omitempty"`
	Children  []ChapterNode `json:"children"`
}

// ChapterNode represents a loadable book/chapter dataset with its section groups.
type ChapterNode struct {
	ID         int         `json:"id"`
	Code       string      `json:"code"`
	Name       string      `json:"name"`
	ShortName  string      `json:"shortName,omitempty"`
	SourceFile string      `json:"sourceFile,omitempty"`
	DataFile   string      `json:"dataFile,omitempty"`
	Children   []GroupNode `json:"children"`
}

// GroupNode groups related exercise sections within a ChapterNode.
type GroupNode struct {
	ID            int           `json:"id"`
	ParentID      int           `json:"parentId,omitempty"`
	Depth         int           `json:"depth,omitempty"`
	Path          []string      `json:"path,omitempty"`
	Code          string        `json:"code"`
	GroupKey      string        `json:"groupKey,omitempty"`
	Name          string        `json:"name"`
	ShortName     string        `json:"shortName,omitempty"`
	QuestionCount int           `json:"questionCount"`
	Children      []SectionNode `json:"children"`
}

// SectionNode describes a single exercise section inside a GroupNode.
type SectionNode struct {
	ID            int        `json:"id"`
	Code          string     `json:"code"`
	SectionID     string     `json:"sectionId,omitempty"`
	Name          string     `json:"name"`
	BookPage      string     `json:"bookPage,omitempty"`
	PDFPage       FlexString `json:"pdfPage,omitempty"`
	QuestionCount int        `json:"questionCount"`
	ParentID      int        `json:"parentId,omitempty"`
}

// QuestionMapping binds a question key ("<section_id>::Q<num>") to its MCP subject and chapter hierarchy.
type QuestionMapping struct {
	QuestionKey      string `json:"question_key,omitempty"`
	SubjectID        int    `json:"subject_id"`
	BookID           int    `json:"book_id,omitempty"`
	ChapterID        int    `json:"chapter_id"`
	ChapterGroupID   int    `json:"chapter_group_id"`
	SectionNodeID    int    `json:"section_node_id,omitempty"`
	SectionID        string `json:"section_id,omitempty"`
	QuestionNum      string `json:"question_num,omitempty"`
	QuestionSeq      int    `json:"question_seq,omitempty"`
	QuestionSeqLabel string `json:"question_seq_label,omitempty"`
}

// TaxonomyStats summarizes counts across the entire question bank.
type TaxonomyStats struct {
	TotalBooks     int            `json:"totalBooks"`
	TotalQuestions int            `json:"totalQuestions"`
	MappingCount   int            `json:"mappingCount"`
	TypeCounts     map[string]int `json:"typeCounts"`
}

// BookMeta is a flattened, API-friendly descriptor for a loadable book/chapter dataset.
type BookMeta struct {
	ID            string `json:"id"`
	SubjectID     int    `json:"subjectId"`
	BookID        int    `json:"bookId"`
	BookCode      string `json:"bookCode"`
	BookName      string `json:"bookName"`
	ChapterID     int    `json:"chapterId"`
	ChapterCode   string `json:"chapterCode"`
	Label         string `json:"label"`
	SourcePath    string `json:"sourcePath"`
	DataFile      string `json:"dataFile"`
	QuestionCount int    `json:"questionCount"`
	GroupCount    int    `json:"groupCount"`
}

// BuildBooksManifest extracts a deterministic list of BookMeta entries from the Taxonomy tree.
func (t *Taxonomy) BuildBooksManifest() []BookMeta {
	if t == nil {
		return nil
	}
	books := make([]BookMeta, 0, len(t.Chapters))
	for _, b := range t.Chapters {
		subjectID := b.SubjectID
		if subjectID == 0 {
			subjectID = 1
		}
		for _, c := range b.Children {
			if c.DataFile == "" && c.SourceFile == "" {
				continue
			}
			qCount := 0
			for _, g := range c.Children {
				qCount += g.QuestionCount
			}
			label := c.ShortName
			if label == "" {
				label = fmt.Sprintf("%s (%d题)", c.Name, qCount)
			}
			dataFile := c.DataFile
			if dataFile == "" && c.SourceFile != "" {
				dataFile = c.SourceFile + "/questions.json"
			}
			books = append(books, BookMeta{
				ID:            fmt.Sprintf("%s_%s_%d", b.Code, c.Code, c.ID),
				SubjectID:     subjectID,
				BookID:        b.ID,
				BookCode:      b.Code,
				BookName:      b.Name,
				ChapterID:     c.ID,
				ChapterCode:   c.Code,
				Label:         label,
				SourcePath:    c.SourceFile,
				DataFile:      dataFile,
				QuestionCount: qCount,
				GroupCount:    len(c.Children),
			})
		}
	}
	return books
}

// MappingKey constructs the canonical lookup key for QuestionMappings.
func MappingKey(sectionID, questionNum string) string {
	return sectionID + "::Q" + questionNum
}
