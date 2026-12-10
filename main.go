package main

import (
	"embed"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
)

//go:embed all:frontend/dist
var assets embed.FS

// version is set at release builds with -ldflags "-X main.version=v1.2.3".
var version = "dev"

func main() {
	app := NewApp()

	err := wails.Run(&options.App{
		Title:     "Gophershell",
		Width:     1200,
		Height:    780,
		MinWidth:  640,
		MinHeight: 400,
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		BackgroundColour: &options.RGBA{R: 30, G: 31, B: 34, A: 1},
		OnStartup:        app.startup,
		OnShutdown:       app.shutdown,
		// Files dropped on the files panel are uploaded (see OnFileDrop in main.js).
		// DisableWebViewDrop must stay false: on Linux it calls gtk_drag_dest_unset on
		// the webview, so GTK never delivers the drop to Wails. The Wails runtime
		// already cancels the browser's own handling of dropped files.
		DragAndDrop: &options.DragAndDrop{
			EnableFileDrop: true,
		},
		Bind: []interface{}{
			app,
		},
	})

	if err != nil {
		println("Error:", err.Error())
	}
}
