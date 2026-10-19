
type LogLevel = "INFO" | "WARN" | "ERROR";

type LogContext = Record<string, unknown>;

const SENSITIVE_KEYS =
  /password|token|secret|authorization|cookie|phone|email|transcript|api.?key/i;

function sanitize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sanitize);
  }

  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};

    for (const [key, item] of Object.entries(value)) {
      result[key] = SENSITIVE_KEYS.test(key)
        ? "[REDACTED]"
        : sanitize(item);
    }

    return result;
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
    };
  }

  if (typeof value === "string") {
    return value
      .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
      .replace(
        /((?:api[_-]?key|token|secret|password)\s*[:=]\s*)\S+/gi,
        "$1[REDACTED]",
      );
  }

  return value;
}

function writeLog(level: LogLevel, message: string, context: LogContext = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    context: sanitize(context),
  };

  const output = JSON.stringify(entry);

  if (level === "ERROR") {
    console.error(output);
  } else if (level === "WARN") {
    console.warn(output);
  } else {
    console.info(output);
  }
}

export const logger = {
  info(message: string, context?: LogContext) {
    writeLog("INFO", message, context);
  },

  warn(message: string, context?: LogContext) {
    writeLog("WARN", message, context);
  },

  error(message: string, context?: LogContext) {
    writeLog("ERROR", message, context);
  },
};
