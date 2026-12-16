package main

import (
	"embed"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/linux"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
)

//go:embed all:frontend/dist
var assets embed.FS

// icon is the window icon on Linux; Windows and macOS take theirs from the build folder.
//
//go:embed build/appicon.png
var icon []byte

// version is set at release builds with -ldflags "-X main.version=v1.2.3".
var version = "dev"

func main() {
	tuneMemory()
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
		Windows: &windows.Options{
			// Without the GPU process, WebView2 uses less memory. Read before the window
			// exists, so changing it in Settings needs a restart.
			WebviewGpuIsDisabled: !startupSettings().HardwareAcceleration,
		},
		Linux: &linux.Options{
			Icon: icon,
			// Wayland compositors match the app ID to gophershell.desktop for the icon.
			ProgramName: "gophershell",
		},
	})

	if err != nil {
		println("Error:", err.Error())
	}
}
