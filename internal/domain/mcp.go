package domain

// QuestionType represents one of the 16 authoritative weixue-question-bank MCP question type codes.
type QuestionType string

const (
	TypeSingleChoice         QuestionType = "single_choice"
	TypeMultipleChoice       QuestionType = "multiple_choice"
	TypeSingleChoiceDropdown QuestionType = "single_choice_dropdown"
	TypeFillBlank            QuestionType = "fill_blank"
	TypeShortAnswer          QuestionType = "short_answer"
	TypeReading              QuestionType = "reading"
	TypeGroupReading         QuestionType = "group_reading"
	TypeSATReading           QuestionType = "sat_reading"
	TypeClozeFill            QuestionType = "cloze_fill"
	TypeCloseFillDrag        QuestionType = "close_fill_drag"
	TypeListening            QuestionType = "listening"
	TypeListeningClozeFill   QuestionType = "listening_cloze_fill"
	TypeGroupListening       QuestionType = "group_listening"
	TypeSpeaking             QuestionType = "speaking"
	TypeWriting              QuestionType = "writing"
	TypeGroupWriting         QuestionType = "group_writing"
)

// QuestionTypeSpec describes a supported MCP question type.
type QuestionTypeSpec struct {
	Code     QuestionType `json:"code"`
	Label    string       `json:"label"`
	Category string       `json:"category"`
}

var supportedQuestionTypes = []QuestionTypeSpec{
	{Code: TypeShortAnswer, Label: "简答", Category: "basic"},
	{Code: TypeFillBlank, Label: "填空", Category: "basic"},
	{Code: TypeSingleChoice, Label: "单选", Category: "basic"},
	{Code: TypeSingleChoiceDropdown, Label: "下拉单选", Category: "basic"},
	{Code: TypeMultipleChoice, Label: "多选", Category: "basic"},
	{Code: TypeReading, Label: "阅读题", Category: "reading"},
	{Code: TypeGroupReading, Label: "雅思阅读", Category: "reading"},
	{Code: TypeSATReading, Label: "SAT阅读", Category: "reading"},
	{Code: TypeListening, Label: "听力理解", Category: "listening"},
	{Code: TypeListeningClozeFill, Label: "听力完形", Category: "listening"},
	{Code: TypeGroupListening, Label: "雅思听力", Category: "listening"},
	{Code: TypeClozeFill, Label: "完型填空", Category: "cloze"},
	{Code: TypeCloseFillDrag, Label: "完形拖拽", Category: "cloze"},
	{Code: TypeSpeaking, Label: "口语", Category: "productive"},
	{Code: TypeWriting, Label: "写作", Category: "productive"},
	{Code: TypeGroupWriting, Label: "雅思写作", Category: "productive"},
}

var validQuestionTypeSet = func() map[QuestionType]QuestionTypeSpec {
	m := make(map[QuestionType]QuestionTypeSpec, len(supportedQuestionTypes))
	for _, spec := range supportedQuestionTypes {
		m[spec.Code] = spec
	}
	return m
}()

// SupportedQuestionTypes returns a defensive copy of all 16 authoritative MCP question types.
func SupportedQuestionTypes() []QuestionTypeSpec {
	out := make([]QuestionTypeSpec, len(supportedQuestionTypes))
	copy(out, supportedQuestionTypes)
	return out
}

// IsValid reports whether qt is one of the 16 authoritative MCP question types.
func (qt QuestionType) IsValid() bool {
	_, ok := validQuestionTypeSet[qt]
	return ok
}
