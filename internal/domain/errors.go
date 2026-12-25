// Package domain defines core business entities, MCP contract types, and domain errors.
package domain

import "errors"

var (
	// ErrNotFound indicates a requested entity (such as a book or resource) does not exist.
	ErrNotFound = errors.New("resource not found")
	// ErrInvalidInput indicates malformed or out-of-range caller input.
	ErrInvalidInput = errors.New("invalid input")
	// ErrForbiddenPath indicates an attempted directory traversal or access outside allowed roots.
	ErrForbiddenPath = errors.New("forbidden path")
	// ErrValidationFailed indicates one or more MCP data integrity violations were found.
	ErrValidationFailed = errors.New("validation failed")
)
