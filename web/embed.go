// Package web embeds the static frontend assets into the compiled Go binary.
package web

import (
	"embed"
	"io/fs"
)

//go:embed static
var embeddedFS embed.FS

// StaticFS returns an fs.FS rooted at web/static.
func StaticFS() (fs.FS, error) {
	return fs.Sub(embeddedFS, "static")
}
