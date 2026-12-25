package domain

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strconv"
)

// FlexString unmarshals JSON values that may appear as either a string, a number, or null.
// This accommodates fields such as pdfPage that may be serialized as 12 or "12-13".
type FlexString string

// UnmarshalJSON parses a JSON string, number, or null into FlexString.
func (f *FlexString) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		*f = ""
		return nil
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return fmt.Errorf("decode FlexString string: %w", err)
		}
		*f = FlexString(s)
		return nil
	}
	var num json.Number
	dec := json.NewDecoder(bytes.NewReader(trimmed))
	dec.UseNumber()
	if err := dec.Decode(&num); err != nil {
		return fmt.Errorf("decode FlexString value %q: %w", string(trimmed), err)
	}
	*f = FlexString(num.String())
	return nil
}

// MarshalJSON always emits FlexString as a JSON string (or empty string).
func (f FlexString) MarshalJSON() ([]byte, error) {
	return json.Marshal(string(f))
}

// String returns the underlying string value.
func (f FlexString) String() string {
	return string(f)
}

// FlexInt unmarshals a JSON integer or numeric string.
type FlexInt int

// UnmarshalJSON parses a JSON number or quoted integer into FlexInt.
func (fi *FlexInt) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		*fi = 0
		return nil
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return fmt.Errorf("decode FlexInt string: %w", err)
		}
		if s == "" {
			*fi = 0
			return nil
		}
		n, err := strconv.Atoi(s)
		if err != nil {
			return fmt.Errorf("parse FlexInt %q: %w", s, err)
		}
		*fi = FlexInt(n)
		return nil
	}
	var n int
	if err := json.Unmarshal(trimmed, &n); err != nil {
		return fmt.Errorf("decode FlexInt number: %w", err)
	}
	*fi = FlexInt(n)
	return nil
}

// FlexIntSlice unmarshals a JSON integer, array of integers, or null.
// This supports MCP schemas where fields like exercise.subject_id may be
// serialized as either 1 or [1].
type FlexIntSlice []int

// UnmarshalJSON decodes a single integer, integer array, or null into FlexIntSlice.
func (fs *FlexIntSlice) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		*fs = nil
		return nil
	}
	if trimmed[0] == '[' {
		var nums []int
		if err := json.Unmarshal(trimmed, &nums); err != nil {
			return fmt.Errorf("decode FlexIntSlice array: %w", err)
		}
		*fs = FlexIntSlice(nums)
		return nil
	}
	var single int
	if err := json.Unmarshal(trimmed, &single); err != nil {
		return fmt.Errorf("decode FlexIntSlice scalar: %w", err)
	}
	*fs = FlexIntSlice{single}
	return nil
}

// HasPositive reports whether the slice contains at least one positive integer.
func (fs FlexIntSlice) HasPositive() bool {
	for _, v := range fs {
		if v > 0 {
			return true
		}
	}
	return false
}

// PortableText represents MCP rich-text content that is normally a slice of PortableBlock
// nodes, but may occasionally appear as a plain string or null in legacy records.
type PortableText struct {
	Blocks []PortableBlock
	Plain  string
	isRaw  bool
}

// UnmarshalJSON decodes a PortableText array, plain string, or null.
func (p *PortableText) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		p.Blocks = nil
		p.Plain = ""
		p.isRaw = false
		return nil
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return fmt.Errorf("decode PortableText string: %w", err)
		}
		p.Blocks = nil
		p.Plain = s
		p.isRaw = true
		return nil
	}
	var blocks []PortableBlock
	if err := json.Unmarshal(trimmed, &blocks); err != nil {
		return fmt.Errorf("decode PortableText blocks: %w", err)
	}
	p.Blocks = blocks
	p.Plain = ""
	p.isRaw = false
	return nil
}

// MarshalJSON preserves the original JSON representation (array or string).
func (p PortableText) MarshalJSON() ([]byte, error) {
	if p.isRaw {
		return json.Marshal(p.Plain)
	}
	if p.Blocks == nil {
		return []byte("[]"), nil
	}
	return json.Marshal(p.Blocks)
}

// IsEmpty reports whether the PortableText contains neither blocks nor plain text.
func (p PortableText) IsEmpty() bool {
	return len(p.Blocks) == 0 && p.Plain == ""
}

// ImageSources returns all image block src paths referenced inside this PortableText.
func (p PortableText) ImageSources() []string {
	var srcs []string
	for _, b := range p.Blocks {
		if b.Type == "image" && b.Src != "" {
			srcs = append(srcs, b.Src)
		}
	}
	return srcs
}
