package main

import (
	"embed"
	"log"
	"log/slog"
	"os"
	"theia/internal/logging"
	"theia/internal/service"

	"github.com/wailsapp/wails/v3/pkg/application"
	wailslog "github.com/wailsapp/wails/v3/pkg/services/log"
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
	if err != nil {
		log.Fatal(err)
	}

	cfg := configService.GetConfigData()
	logManager, err := logging.Setup(configService.GetLogsDir(), cfg.LogLevel, true)
	if err != nil {
		log.Printf("warning: could not initialize file logging: %v", err)
	} else {
		defer logManager.Close()
		slog.SetDefault(logManager.Logger())
	}

	appLogger := slog.Default().With("component", "app")
	wailsLogger := slog.Default().With("component", "wails")
	frontendLogger := slog.Default().With("component", "frontend")

	fatal := func(msg string, err error) {
		appLogger.Error(msg, "err", err)
		if logManager != nil {
			_ = logManager.Close()
		}
		os.Exit(1)
	}

	appLogger.Info("starting Theia Reader",
		"version", cfg.Version,
		"logLevel", cfg.LogLevel,
		"logsDir", configService.GetLogsDir(),
	)
	if migReport := service.ConfigMigrationReport(configService); migReport.Migrated {
		stepNames := make([]string, 0, len(migReport.Applied))
		for _, s := range migReport.Applied {
			stepNames = append(stepNames, s.Version+":"+s.Name)
		}
		appLogger.Info("migrated config.json",
			"from", migReport.FromVersion,
			"to", migReport.ToVersion,
			"steps", stepNames,
			"backupPath", migReport.BackupPath,
		)
	}

	bookshelfService, err := service.NewBookshelfServiceWithConfig(configService)
	if err != nil {
		fatal("failed to initialize bookshelf service", err)
	}
	defer bookshelfService.Close()

	kvStore, err := service.NewDefaultKVStore()
	if err != nil {
		fatal("failed to initialize kv store", err)
	}
	defer kvStore.Close()

	onlineSourcesService, err := service.NewOnlineSourcesServiceWithDeps(bookshelfService, kvStore, configService)
	if err != nil {
		fatal("failed to initialize online sources service", err)
	}
	defer onlineSourcesService.Close()

	llmRuntimeService, err := service.NewLLMRuntimeServiceWithConfig(configService)
	if err != nil {
		fatal("failed to initialize llm runtime service", err)
	}
	defer llmRuntimeService.Close()

	translationService, err := service.NewTranslationServiceWithDeps(llmRuntimeService, configService, bookshelfService, onlineSourcesService)
	if err != nil {
		fatal("failed to initialize translation service", err)
	}
	defer translationService.Close()

	ttsService, err := service.NewTTSServiceWithDeps(llmRuntimeService, configService)
	if err != nil {
		fatal("failed to initialize tts service", err)
	}
	defer ttsService.Close()

	dictionaryService := service.NewDictionaryService(kvStore)

	fontService, err := service.NewFontServiceWithConfig(configService)
	if err != nil {
		fatal("failed to initialize font service", err)
	}

	initialLevel := logging.ParseLevel(cfg.LogLevel)
	logService := wailslog.NewWithConfig(&wailslog.Config{
		Logger:   frontendLogger,
		LogLevel: initialLevel,
	})

	service.AttachLogLevelListener(configService, func(level string) {
		var nextLevel slog.Level
		if logManager != nil {
			nextLevel = logManager.SetLevel(level)
		} else {
			nextLevel = logging.ParseLevel(level)
		}
		logService.SetLogLevel(int(nextLevel))
		appLogger.Info("log level updated", "level", level)
	})

	// application init
	app := application.New(application.Options{
		Name:        "Theia Reader",
		Description: "EPUB and webnovel reader",
		Logger:      wailsLogger,
		LogLevel:    initialLevel,
		WarningHandler: func(msg string) {
			wailsLogger.Warn(msg)
		},
		ErrorHandler: func(err error) {
			wailsLogger.Error("wails runtime error", "err", err)
		},
		PanicHandler: func(details *application.PanicDetails) {
			if details != nil {
				wailsLogger.Error("unhandled panic", "err", details.Error, "stack", details.StackTrace)
			}
		},
		Services: []application.Service{
			application.NewService(configService),
			application.NewService(bookshelfService),
			application.NewService(onlineSourcesService),
			application.NewService(llmRuntimeService),
			application.NewService(translationService),
			application.NewService(ttsService),
			application.NewService(dictionaryService),
			application.NewService(fontService),
			application.NewService(logService),
		},
		Assets: application.AssetOptions{
			Handler:    application.AssetFileServerFS(assets),
			Middleware: service.CustomFontsMiddleware(fontService),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	service.AttachLLMEventEmitter(llmRuntimeService, func(name string, data any) {
		app.Event.Emit(name, data)
	})
	service.AttachTranslationEventEmitter(translationService, func(name string, data any) {
		app.Event.Emit(name, data)
	})
	service.AttachFontEventEmitter(fontService, func(name string, data any) {
		app.Event.Emit(name, data)
	})
	service.AttachOnlineSourcesEventEmitter(onlineSourcesService, func(name string, data any) {
		app.Event.Emit(name, data)
	})

	var backgroundColour application.RGBA
	if cfg.DarkMode {
		backgroundColour = application.NewRGB(26, 28, 30)
	} else {
		backgroundColour = application.NewRGB(248, 249, 253)
	}

	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title: "Theia Reader",
		// Window sized to the golden ratio (1000 / 618 ≈ 1.618).
		Width:     1000,
		Height:    618,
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
	if err != nil {
		fatal("application exited with error", err)
	}
	appLogger.Info("Theia Reader stopped cleanly")
}
