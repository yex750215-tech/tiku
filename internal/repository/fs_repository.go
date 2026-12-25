package repository

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"

	"weixue.com/tiku/internal/domain"
)

var allowedMediaExts = map[string]struct{}{
	".png":  {},
	".jpg":  {},
	".jpeg": {},
	".gif":  {},
	".webp": {},
	".svg":  {},
	".mp3":  {},
	".wav":  {},
	".ogg":  {},
	".m4a":  {},
}

// FSRepository loads taxonomy and book JSON datasets from the local filesystem with
// concurrency-safe in-memory caching and strict path-traversal containment.
type FSRepository struct {
	rootDir      string
	taxonomyPath string
	dataDir      string

	mu       sync.RWMutex
	taxonomy *domain.Taxonomy
	books    []domain.BookMeta
	bookByID map[string]domain.BookMeta
	datasets map[string]*domain.BookDataset
}

// NewFSRepository constructs a filesystem-backed Repository.
func NewFSRepository(rootDir, taxonomyPath, dataDir string) (*FSRepository, error) {
	absRoot, err := filepath.Abs(rootDir)
	if err != nil {
		return nil, fmt.Errorf("resolve root dir %q: %w", rootDir, err)
	}
	absTax, err := filepath.Abs(taxonomyPath)
	if err != nil {
		return nil, fmt.Errorf("resolve taxonomy path %q: %w", taxonomyPath, err)
	}
	absData, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, fmt.Errorf("resolve data dir %q: %w", dataDir, err)
	}

	return &FSRepository{
		rootDir:      absRoot,
		taxonomyPath: absTax,
		dataDir:      absData,
		datasets:     make(map[string]*domain.BookDataset),
	}, nil
}

// GetTaxonomy loads and caches data/taxonomy.json.
func (r *FSRepository) GetTaxonomy(ctx context.Context) (*domain.Taxonomy, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	r.mu.RLock()
	if r.taxonomy != nil {
		tax := r.taxonomy
		r.mu.RUnlock()
		return tax, nil
	}
	r.mu.RUnlock()

	r.mu.Lock()
	defer r.mu.Unlock()
	if r.taxonomy != nil {
		return r.taxonomy, nil
	}

	if err := r.loadTaxonomyLocked(); err != nil {
		return nil, err
	}
	return r.taxonomy, nil
}

// ListBooks returns a defensive copy of all configured book metadata entries.
func (r *FSRepository) ListBooks(ctx context.Context) ([]domain.BookMeta, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if _, err := r.GetTaxonomy(ctx); err != nil {
		return nil, err
	}

	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]domain.BookMeta, len(r.books))
	copy(out, r.books)
	return out, nil
}

// GetBook loads and caches a single book's questions.json dataset by canonical book ID.
func (r *FSRepository) GetBook(ctx context.Context, bookID string) (domain.BookMeta, *domain.BookDataset, error) {
	if err := ctx.Err(); err != nil {
		return domain.BookMeta{}, nil, err
	}
	bookID = strings.TrimSpace(bookID)
	if bookID == "" {
		return domain.BookMeta{}, nil, fmt.Errorf("book id is empty: %w", domain.ErrInvalidInput)
	}
	if _, err := r.GetTaxonomy(ctx); err != nil {
		return domain.BookMeta{}, nil, err
	}

	r.mu.RLock()
	meta, ok := r.bookByID[bookID]
	if !ok {
		r.mu.RUnlock()
		return domain.BookMeta{}, nil, fmt.Errorf("book %q: %w", bookID, domain.ErrNotFound)
	}
	if ds, cached := r.datasets[bookID]; cached {
		r.mu.RUnlock()
		return meta, ds, nil
	}
	r.mu.RUnlock()

	fullPath, err := r.resolveContainedPath(r.rootDir, meta.DataFile)
	if err != nil {
		return domain.BookMeta{}, nil, fmt.Errorf("book %q data file: %w", bookID, err)
	}

	raw, err := os.ReadFile(fullPath)
	if err != nil {
		if os.IsNotExist(err) {
			return domain.BookMeta{}, nil, fmt.Errorf("book %q file %q: %w", bookID, meta.DataFile, domain.ErrNotFound)
		}
		return domain.BookMeta{}, nil, fmt.Errorf("read book %q (%s): %w", bookID, fullPath, err)
	}

	var ds domain.BookDataset
	if err := json.Unmarshal(raw, &ds); err != nil {
		return domain.BookMeta{}, nil, fmt.Errorf("decode book %q (%s): %w", bookID, fullPath, err)
	}

	r.mu.Lock()
	if existing, exists := r.datasets[bookID]; exists {
		r.mu.Unlock()
		return meta, existing, nil
	}
	r.datasets[bookID] = &ds
	r.mu.Unlock()

	return meta, &ds, nil
}

// ResolveMediaPath validates that relPath points to an allowed media file strictly inside dataDir.
func (r *FSRepository) ResolveMediaPath(relPath string) (string, error) {
	cleaned := strings.TrimPrefix(relPath, "/")
	if cleaned == "" || strings.ContainsRune(cleaned, '\x00') || strings.ContainsRune(cleaned, '\\') {
		return "", fmt.Errorf("malformed media path %q: %w", relPath, domain.ErrForbiddenPath)
	}

	// Reject any dot-dot segments prior to cleaning.
	for _, seg := range strings.Split(cleaned, "/") {
		if seg == ".." {
			return "", fmt.Errorf("path traversal rejected for %q: %w", relPath, domain.ErrForbiddenPath)
		}
	}

	slashClean := path.Clean("/" + cleaned)
	ext := strings.ToLower(path.Ext(slashClean))
	if _, ok := allowedMediaExts[ext]; !ok {
		return "", fmt.Errorf("unsupported media extension %q: %w", ext, domain.ErrForbiddenPath)
	}

	fullPath, err := r.resolveContainedPath(r.dataDir, strings.TrimPrefix(slashClean, "/"))
	if err != nil {
		return "", err
	}

	info, err := os.Stat(fullPath)
	if err != nil {
		if os.IsNotExist(err) {
			return "", fmt.Errorf("media %q: %w", relPath, domain.ErrNotFound)
		}
		return "", fmt.Errorf("stat media %q: %w", relPath, err)
	}
	if info.IsDir() || !info.Mode().IsRegular() {
		return "", fmt.Errorf("media %q is not a regular file: %w", relPath, domain.ErrForbiddenPath)
	}

	return fullPath, nil
}

// loadTaxonomyLocked reads taxonomy.json and builds internal lookup maps. Caller must hold r.mu.Lock().
func (r *FSRepository) loadTaxonomyLocked() error {
	raw, err := os.ReadFile(r.taxonomyPath)
	if err != nil {
		return fmt.Errorf("read taxonomy %q: %w", r.taxonomyPath, err)
	}

	var tax domain.Taxonomy
	if err := json.Unmarshal(raw, &tax); err != nil {
		return fmt.Errorf("decode taxonomy %q: %w", r.taxonomyPath, err)
	}

	books := tax.BuildBooksManifest()
	byID := make(map[string]domain.BookMeta, len(books))
	for _, b := range books {
		byID[b.ID] = b
	}

	r.taxonomy = &tax
	r.books = books
	r.bookByID = byID
	return nil
}

// resolveContainedPath ensures relPath resolves strictly inside baseDir without escaping via
// relative traversal or symlink redirection.
func (r *FSRepository) resolveContainedPath(baseDir, relPath string) (string, error) {
	if strings.ContainsRune(relPath, '\x00') {
		return "", fmt.Errorf("null byte in path: %w", domain.ErrForbiddenPath)
	}
	candidate := filepath.Join(baseDir, filepath.FromSlash(relPath))
	absCandidate, err := filepath.Abs(candidate)
	if err != nil {
		return "", fmt.Errorf("resolve path %q: %w", relPath, err)
	}

	rel, err := filepath.Rel(baseDir, absCandidate)
	if err != nil {
		return "", fmt.Errorf("check containment for %q: %w", relPath, domain.ErrForbiddenPath)
	}
	if rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", fmt.Errorf("path %q escapes base directory: %w", relPath, domain.ErrForbiddenPath)
	}

	// If file exists, also verify symlinks do not escape baseDir.
	if resolved, err := filepath.EvalSymlinks(absCandidate); err == nil {
		resolvedBase, baseErr := filepath.EvalSymlinks(baseDir)
		if baseErr == nil {
			symRel, relErr := filepath.Rel(resolvedBase, resolved)
			if relErr != nil || symRel == ".." || strings.HasPrefix(symRel, ".."+string(filepath.Separator)) {
				return "", fmt.Errorf("symlink %q escapes base directory: %w", relPath, domain.ErrForbiddenPath)
			}
		}
	}

	return absCandidate, nil
}
