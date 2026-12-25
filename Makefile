BINARY := tiku.exe
PKG    := ./...

.PHONY: build run test race vet fmt validate qa ui-audit sync-tax stats clean

build:
	go build -trimpath -ldflags="-s -w" -o $(BINARY) ./cmd/tiku

run:
	go run ./cmd/tiku serve -port 8788 -open

test:
	go test -v $(PKG)

race:
	go test -race -cover $(PKG)

vet:
	go vet $(PKG)

fmt:
	gofmt -s -w .

validate:
	go run ./cmd/tiku validate

qa:
	node scripts/qa_check.js --strict

ui-audit:
	node scripts/ui_smoke_test.js --audit-all

sync-tax:
	node scripts/lib/taxonomy_sync.js

stats:
	go run ./cmd/tiku stats

clean:
	rm -f $(BINARY) coverage.out
