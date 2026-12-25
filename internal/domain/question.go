package domain

import (
	"encoding/json"
	"fmt"
)

// BookDataset represents the root JSON structure of a single book's questions.json file.
type BookDataset struct {
	ChapterTitle   string    `json:"chapterTitle"`
	BookCode       string    `json:"bookCode,omitempty"`
	TotalQuestions int       `json:"totalQuestions"`
	Sections       []Section `json:"sections"`
}

// Section groups questions belonging to a textbook unit, exercise, or passage.
type Section struct {
	ID          string     `json:"id"`
	Title       string     `json:"title"`
	Group       string     `json:"group,omitempty"`
	GroupName   string     `json:"groupName,omitempty"`
	ChapterPath []string   `json:"chapterPath,omitempty"`
	BookPage    string     `json:"bookPage,omitempty"`
	PDFPage     FlexString `json:"pdfPage,omitempty"`
	Questions   []Question `json:"questions"`
}

// Question represents a single question entry inside a Section.
// RawData preserves the exact underlying MCP JSON payload for lossless API responses
// and frontend JSON inspection, while Parsed exposes strongly-typed fields for
// server-side filtering and strict schema validation.
type Question struct {
	Num      string          `json:"num"`
	Seq      int             `json:"seq,omitempty"`
	SeqLabel string          `json:"seq_label,omitempty"`
	Level    *string         `json:"level,omitempty"`
	Layout   json.RawMessage `json:"layout,omitempty"`
	RawData  json.RawMessage `json:"data"`
	Parsed   QuestionData    `json:"-"`
}

// UnmarshalJSON decodes Question and eagerly parses RawData into Parsed.
func (q *Question) UnmarshalJSON(data []byte) error {
	type alias struct {
		Num      string          `json:"num"`
		Seq      int             `json:"seq,omitempty"`
		SeqLabel string          `json:"seq_label,omitempty"`
		Level    *string         `json:"level,omitempty"`
		Layout   json.RawMessage `json:"layout,omitempty"`
		RawData  json.RawMessage `json:"data"`
	}
	var a alias
	if err := json.Unmarshal(data, &a); err != nil {
		return fmt.Errorf("unmarshal question: %w", err)
	}
	q.Num = a.Num
	q.Seq = a.Seq
	q.SeqLabel = a.SeqLabel
	q.Level = a.Level
	q.Layout = a.Layout
	q.RawData = a.RawData

	if len(a.RawData) > 0 {
		if err := json.Unmarshal(a.RawData, &q.Parsed); err != nil {
			return fmt.Errorf("unmarshal question Q%s data: %w", a.Num, err)
		}
	}
	return nil
}

// QuestionData holds the strongly-typed MCP question payload.
type QuestionData struct {
	Type     QuestionType `json:"type"`
	Content  PortableText `json:"content"`
	Exercise Exercise     `json:"exercise"`
}

// Exercise represents the MCP exercise envelope inside QuestionData.
type Exercise struct {
	Title     string         `json:"title"`
	SubjectID FlexIntSlice   `json:"subject_id"`
	TypeID    int            `json:"type_id"`
	Type      string         `json:"type,omitempty"`
	Tag       []ExerciseTag  `json:"tag,omitempty"`
	ItemList  []ExerciseItem `json:"item_list"`
}

// ExerciseTag links an exercise to its MCP subject and chapter IDs.
type ExerciseTag struct {
	SubjectID int   `json:"subject_id"`
	ChapterID []int `json:"chapter_id,omitempty"`
}

// ExerciseItem represents a single sub-question or prompt within an Exercise.
type ExerciseItem struct {
	Sort     FlexInt          `json:"sort,omitempty"`
	Num      FlexInt          `json:"num,omitempty"`
	TypeCode string           `json:"type_code"`
	Text     PortableText     `json:"text"`
	Options  []ExerciseOption `json:"options,omitempty"`
	Blanks   []Blank          `json:"blanks,omitempty"`
	Answer   PortableText     `json:"answer,omitempty"`
	Analysis PortableText     `json:"analysis,omitempty"`
}

// ExerciseOption represents one selectable choice for single/multiple choice items.
type ExerciseOption struct {
	Sort    FlexInt      `json:"sort,omitempty"`
	Text    PortableText `json:"text"`
	IsRight bool         `json:"is_right"`
}

// Blank represents a fill-in-the-blank answer slot.
type Blank struct {
	Sort            FlexInt  `json:"sort,omitempty"`
	Name            string   `json:"name,omitempty"`
	Answer          string   `json:"answer,omitempty"`
	AcceptedAnswers []string `json:"accepted_answers,omitempty"`
}

// PortableBlock represents a single node inside a PortableText array.
type PortableBlock struct {
	Key         string          `json:"_key,omitempty"`
	Type        string          `json:"_type"`
	Style       string          `json:"style,omitempty"`
	Src         string          `json:"src,omitempty"`
	Alt         string          `json:"alt,omitempty"`
	Latex       string          `json:"latex,omitempty"`
	DisplayMode string          `json:"displayMode,omitempty"`
	Children    []PortableChild `json:"children,omitempty"`
}

// PortableChild represents an inline span, formula, or blank marker within a PortableBlock.
type PortableChild struct {
	Key         string   `json:"_key,omitempty"`
	Type        string   `json:"_type"`
	Text        string   `json:"text,omitempty"`
	Marks       []string `json:"marks,omitempty"`
	Latex       string   `json:"latex,omitempty"`
	DisplayMode string   `json:"displayMode,omitempty"`
	Label       string   `json:"label,omitempty"`
	Answer      string   `json:"answer,omitempty"`
}

// ImageSources collects all image paths referenced anywhere inside a QuestionData.
func (qd QuestionData) ImageSources() []string {
	var srcs []string
	srcs = append(srcs, qd.Content.ImageSources()...)
	for _, it := range qd.Exercise.ItemList {
		srcs = append(srcs, it.Text.ImageSources()...)
		srcs = append(srcs, it.Answer.ImageSources()...)
		srcs = append(srcs, it.Analysis.ImageSources()...)
		for _, opt := range it.Options {
			srcs = append(srcs, opt.Text.ImageSources()...)
		}
	}
	return srcs
}

// QuestionFilter specifies optional query filters when listing questions in a book.
type QuestionFilter struct {
	SubjectID int
	GroupID   int
	Type      QuestionType
}

// FilteredBookResponse is returned by the service and HTTP API for a book's filtered questions.
type FilteredBookResponse struct {
	Meta           BookMeta  `json:"meta"`
	ChapterTitle   string    `json:"chapterTitle"`
	BookCode       string    `json:"bookCode,omitempty"`
	TotalQuestions int       `json:"totalQuestions"`
	FilteredCount  int       `json:"filteredCount"`
	Sections       []Section `json:"sections"`
}

// SystemStats summarizes verified runtime metrics across the repository.
type SystemStats struct {
	TotalBooks     int            `json:"totalBooks"`
	TotalSubjects  int            `json:"totalSubjects"`
	TotalQuestions int            `json:"totalQuestions"`
	TotalImages    int            `json:"totalImages"`
	TypeCounts     map[string]int `json:"typeCounts"`
	Books          []BookMeta     `json:"books"`
}
