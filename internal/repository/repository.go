// Package repository provides storage abstractions and implementations for loading
// taxonomy indices, book datasets, and safe media asset resolution.
package repository

import (
	"context"

	"weixue.com/tiku/internal/domain"
)

// Repository defines read-only access to the MCP taxonomy and question bank datasets.
type Repository interface {
	// GetTaxonomy returns the parsed taxonomy index.
	GetTaxonomy(ctx context.Context) (*domain.Taxonomy, error)
	// ListBooks returns the flattened catalog of all configured books.
	ListBooks(ctx context.Context) ([]domain.BookMeta, error)
	// GetBook returns metadata and full dataset for a book by its canonical ID.
	GetBook(ctx context.Context, bookID string) (domain.BookMeta, *domain.BookDataset, error)
	// ResolveMediaPath validates and resolves a relative media path inside the data root.
	ResolveMediaPath(relPath string) (string, error)
}
