import * as LogService from "../../bindings/github.com/wailsapp/wails/v3/pkg/services/log/logservice";

export type LogLevelName = "debug" | "info" | "warn" | "error";

export const LOG_LEVEL_OPTIONS: ReadonlyArray<{ id: LogLevelName; label: string }> = [
  { id: "debug", label: "Debug (Verbose)" },
  { id: "info", label: "Info (Default)" },
  { id: "warn", label: "Warn" },
  { id: "error", label: "Error" },
];

export function normalizeLogLevel(raw: string | null | undefined): LogLevelName {
  switch ((raw ?? "").trim().toLowerCase()) {
    case "debug":
      return "debug";
    case "warn":
    case "warning":
      return "warn";
    case "error":
      return "error";
    default:
      return "info";
  }
}

function formatDetail(detail: unknown): string {
  if (detail === undefined || detail === null) return "";
  if (detail instanceof Error) {
    return detail.stack ? `${detail.message} | ${detail.stack}` : detail.message;
  }
  if (typeof detail === "string") return detail;
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

function buildArgs(scope: string, detail?: unknown): string[] {
  const args: string[] = ["scope", scope];
  const formatted = formatDetail(detail);
  if (formatted) {
    args.push("detail", formatted);
  }
  return args;
}

function forward(
  method: (message: string, ...args: unknown[]) => Promise<void>,
  scope: string,
  message: string,
  detail?: unknown,
) {
  try {
    void method(message, ...buildArgs(scope, detail)).catch(() => {
      // Ignore outside Wails runtime (e.g. Vite browser preview)
    });
  } catch {
    // Ignore outside Wails runtime
  }
}

export const logger = {
  debug(scope: string, message: string, detail?: unknown) {
    if (import.meta.env.DEV) {
      if (detail !== undefined) {
        console.debug(`[${scope}] ${message}`, detail);
      } else {
        console.debug(`[${scope}] ${message}`);
      }
    }
    forward(LogService.Debug, scope, message, detail);
  },

  info(scope: string, message: string, detail?: unknown) {
    if (import.meta.env.DEV) {
      if (detail !== undefined) {
        console.info(`[${scope}] ${message}`, detail);
      } else {
        console.info(`[${scope}] ${message}`);
      }
    }
    forward(LogService.Info, scope, message, detail);
  },

  warn(scope: string, message: string, detail?: unknown) {
    if (import.meta.env.DEV) {
      if (detail !== undefined) {
        console.warn(`[${scope}] ${message}`, detail);
      } else {
        console.warn(`[${scope}] ${message}`);
      }
    }
    forward(LogService.Warning, scope, message, detail);
  },

  error(scope: string, message: string, detail?: unknown) {
    if (import.meta.env.DEV) {
      if (detail !== undefined) {
        console.error(`[${scope}] ${message}`, detail);
      } else {
        console.error(`[${scope}] ${message}`);
      }
    }
    forward(LogService.Error, scope, message, detail);
  },
};

let globalHandlersInstalled = false;

/**
 * Registers global window error and unhandledrejection listeners once so uncaught
 * frontend exceptions are persisted to ~/.theia-reader/logs/theia.log.
 */
export function installGlobalErrorLogging() {
  if (globalHandlersInstalled || typeof window === "undefined") return;
  globalHandlersInstalled = true;

  window.addEventListener("error", (event: ErrorEvent) => {
    if (event.message?.startsWith("ResizeObserver loop")) return;
    const location = event.filename
      ? `${event.filename}:${event.lineno}:${event.colno}`
      : "unknown";
    logger.error("window.error", event.message || "Uncaught error", {
      location,
      error: formatDetail(event.error),
    });
  });

  window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
    logger.error("window.unhandledrejection", "Unhandled promise rejection", event.reason);
  });
}
