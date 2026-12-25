package domain

import (
	"encoding/json"
	"testing"
)

func TestSupportedQuestionTypes(t *testing.T) {
	types := SupportedQuestionTypes()
	if len(types) != 16 {
		t.Fatalf("SupportedQuestionTypes() len = %d, want 16", len(types))
	}
	for _, spec := range types {
		if !spec.Code.IsValid() {
			t.Errorf("expected type %q to be valid", spec.Code)
		}
	}
	if QuestionType("legacy_unknown").IsValid() {
		t.Errorf("expected unknown type to be invalid")
	}
}

func TestFlexStringUnmarshal(t *testing.T) {
	tests := []struct {
		name string
		raw  string
		want string
	}{
		{name: "string", raw: `"12-13"`, want: "12-13"},
		{name: "integer", raw: `42`, want: "42"},
		{name: "null", raw: `null`, want: ""},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var f FlexString
			if err := json.Unmarshal([]byte(tc.raw), &f); err != nil {
				t.Fatalf("Unmarshal(%s) error: %v", tc.raw, err)
			}
			if f.String() != tc.want {
				t.Fatalf("got %q, want %q", f.String(), tc.want)
			}
		})
	}
}

func TestFlexIntSliceUnmarshal(t *testing.T) {
	tests := []struct {
		name    string
		raw     string
		wantPos bool
		wantLen int
	}{
		{name: "scalar positive", raw: `1`, wantPos: true, wantLen: 1},
		{name: "array positive", raw: `[1, 2]`, wantPos: true, wantLen: 2},
		{name: "empty array", raw: `[]`, wantPos: false, wantLen: 0},
		{name: "null", raw: `null`, wantPos: false, wantLen: 0},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var fs FlexIntSlice
			if err := json.Unmarshal([]byte(tc.raw), &fs); err != nil {
				t.Fatalf("Unmarshal(%s) error: %v", tc.raw, err)
			}
			if len(fs) != tc.wantLen {
				t.Fatalf("len = %d, want %d", len(fs), tc.wantLen)
			}
			if fs.HasPositive() != tc.wantPos {
				t.Fatalf("HasPositive() = %v, want %v", fs.HasPositive(), tc.wantPos)
			}
		})
	}
}

func TestPortableTextPolymorphicAndImages(t *testing.T) {
	t.Run("array with image", func(t *testing.T) {
		raw := `[{"_type":"block","children":[{"_type":"span","text":"hello"}]},{"_type":"image","src":"MCP题库数据/a/b.png"}]`
		var pt PortableText
		if err := json.Unmarshal([]byte(raw), &pt); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if pt.IsEmpty() {
			t.Fatalf("expected non-empty PortableText")
		}
		srcs := pt.ImageSources()
		if len(srcs) != 1 || srcs[0] != "MCP题库数据/a/b.png" {
			t.Fatalf("ImageSources() = %v, want [MCP题库数据/a/b.png]", srcs)
		}
	})

	t.Run("plain string fallback", func(t *testing.T) {
		var pt PortableText
		if err := json.Unmarshal([]byte(`"plain text"`), &pt); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if pt.Plain != "plain text" {
			t.Fatalf("Plain = %q, want %q", pt.Plain, "plain text")
		}
		out, err := json.Marshal(pt)
		if err != nil {
			t.Fatalf("marshal: %v", err)
		}
		if string(out) != `"plain text"` {
			t.Fatalf("Marshal() = %s, want %q", string(out), `"plain text"`)
		}
	})
}

func TestQuestionUnmarshalPreservesRawData(t *testing.T) {
	raw := `{
		"num": "1",
		"data": {
			"type": "single_choice",
			"custom_extra_field": "preserve-me",
			"content": [],
			"exercise": {
				"title": "Q1",
				"subject_id": 1,
				"type_id": 7,
				"item_list": [{"type_code": "single_choice", "text": [], "options": [{"text": [], "is_right": true}]}]
			}
		}
	}`

	var q Question
	if err := json.Unmarshal([]byte(raw), &q); err != nil {
		t.Fatalf("unmarshal question: %v", err)
	}
	if q.Parsed.Type != TypeSingleChoice {
		t.Fatalf("Parsed.Type = %q, want %q", q.Parsed.Type, TypeSingleChoice)
	}
	if len(q.Parsed.Exercise.ItemList) != 1 {
		t.Fatalf("ItemList len = %d, want 1", len(q.Parsed.Exercise.ItemList))
	}

	reEncoded, err := json.Marshal(q)
	if err != nil {
		t.Fatalf("marshal question: %v", err)
	}
	var generic map[string]any
	if err := json.Unmarshal(reEncoded, &generic); err != nil {
		t.Fatalf("unmarshal re-encoded: %v", err)
	}
	dataMap, ok := generic["data"].(map[string]any)
	if !ok || dataMap["custom_extra_field"] != "preserve-me" {
		t.Fatalf("expected custom_extra_field to be preserved in RawData")
	}
}
