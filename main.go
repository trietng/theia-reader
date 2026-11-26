package main

import (
	"embed"
	"log"
	"theia/internal/service"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Wails uses Go's `embed` package to embed the frontend files into the binary.
// Any files in the frontend/dist folder will be embedded into the binary and
// made available to the frontend.
// See https://pkg.go.dev/embed for more information.

//go:embed all:frontend/dist
var assets embed.FS

// main function serves as the application's entry point. It initializes the application, creates a window,
// and starts a goroutine that emits a time-based event every second. It subsequently runs the application and
// logs any error that might occur.
func main() {
	// service init
	configService, err := service.NewConfigService()
	if (err != nil) {
		log.Fatal(err)
	}
	bookshelfService, err := service.NewBookshelfServiceWithConfig(configService)
	if err != nil {
		log.Fatal(err)
	}
	defer bookshelfService.Close()

	kvStore, err := service.NewDefaultKVStore()
	if err != nil {
		log.Fatal(err)
	}
	defer kvStore.Close()

	onlineSourcesService, err := service.NewOnlineSourcesServiceWithDeps(bookshelfService, kvStore, configService)
	if err != nil {
		log.Fatal(err)
	}

	translationService, err := service.NewTranslationServiceWithDeps(configService, bookshelfService, onlineSourcesService)
	if err != nil {
		log.Fatal(err)
	}
	defer translationService.Close()

	dictionaryService := service.NewDictionaryService(kvStore)

	// application init
	app := application.New(application.Options{
		Name:        "Theia Reader",
		Description: "EPUB and webnovel reader",
		Services: []application.Service{
			application.NewService(configService),
			application.NewService(bookshelfService),
			application.NewService(onlineSourcesService),
			application.NewService(translationService),
			application.NewService(dictionaryService),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	service.AttachTranslationEventEmitter(translationService, func(name string, data any) {
		app.Event.Emit(name, data)
	})

	// Create a new window with the necessary options.
	// 'Title' is the title of the window.
	// 'Mac' options tailor the window when running on macOS.
	// 'BackgroundColour' is the background colour of the window.
	// 'URL' is the URL that will be loaded into the webview.
	var backgroundColour application.RGBA
	if configService.GetConfigData().DarkMode {
		backgroundColour = application.NewRGB(26, 28, 30)
	} else {
		backgroundColour = application.NewRGB(248, 249, 253)
	}
	
	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title: "Theia Reader",
		// Window sized to the golden ratio (1000 / 618 ≈ 1.618).
		Width:  1000,
		Height: 618,
		Frameless: true,
		Mac: application.MacWindow{
			InvisibleTitleBarHeight: 50,
			Backdrop:                application.MacBackdropTranslucent,
			TitleBar:                application.MacTitleBarHiddenInset,
		},
		BackgroundColour: backgroundColour,
		URL:              "/",
	})

	// Run the application. This blocks until the application has been exited.
	err = app.Run()

	// If an error occurred while running the application, log it and exit.
	if err != nil {
		log.Fatal(err)
	}
}
