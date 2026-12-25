// Command tiku runs the WeiXue MCP Question Bank HTTP server and data validation CLI.
package main

import (
	"context"
	"os"

	"weixue.com/tiku/internal/app"
)

func main() {
	os.Exit(app.Run(context.Background(), os.Args[1:], os.Stdout, os.Stderr))
}
