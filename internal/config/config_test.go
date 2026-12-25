package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestConfigValidate(t *testing.T) {
	tmp := t.TempDir()
	taxDir := filepath.Join(tmp, "data")
	dataDir := filepath.Join(tmp, DefaultDataRelDir)
	if err := os.MkdirAll(taxDir, 0o755); err != nil {
		t.Fatalf("mkdir data: %v", err)
	}
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatalf("mkdir MCP data: %v", err)
	}
	taxPath := filepath.Join(taxDir, "taxonomy.json")
	if err := os.WriteFile(taxPath, []byte(`{}`), 0o600); err != nil {
		t.Fatalf("write taxonomy: %v", err)
	}

	tests := []struct {
		name    string
		mutate  func(*Config)
		wantErr bool
	}{
		{
			name:    "valid config",
			mutate:  func(*Config) {},
			wantErr: false,
		},
		{
			name:    "port zero allowed for ephemeral bind",
			mutate:  func(c *Config) { c.Port = 0 },
			wantErr: false,
		},
		{
			name:    "negative port rejected",
			mutate:  func(c *Config) { c.Port = -1 },
			wantErr: true,
		},
		{
			name:    "port above 65535 rejected",
			mutate:  func(c *Config) { c.Port = 70000 },
			wantErr: true,
		},
		{
			name:    "empty host rejected",
			mutate:  func(c *Config) { c.Host = "   " },
			wantErr: true,
		},
		{
			name:    "missing taxonomy rejected",
			mutate:  func(c *Config) { c.TaxonomyPath = filepath.Join(tmp, "missing.json") },
			wantErr: true,
		},
		{
			name:    "missing data dir rejected",
			mutate:  func(c *Config) { c.DataDir = filepath.Join(tmp, "missing-dir") },
			wantErr: true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			cfg := Default().WithRootDir(tmp)
			tc.mutate(&cfg)
			err := cfg.Validate()
			if tc.wantErr && err == nil {
				t.Fatalf("expected error, got nil")
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}

func TestConfigAddr(t *testing.T) {
	cfg := Default()
	cfg.Host = "127.0.0.1"
	cfg.Port = 9000
	if got := cfg.Addr(); got != "127.0.0.1:9000" {
		t.Fatalf("Addr() = %q, want %q", got, "127.0.0.1:9000")
	}
}
