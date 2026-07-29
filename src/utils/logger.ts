// ---------------------------------------------------------------------------
// Simple leveled logger with ANSI colors.
// ---------------------------------------------------------------------------

export enum LogLevel {
  DEBUG = 0,
  INFO = 1,
  WARN = 2,
  ERROR = 3,
}

const COLORS = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
} as const;

function colorEnabled(): boolean {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR) return true;
  return Boolean(process.stderr.isTTY);
}

function timestamp(): string {
  return new Date().toISOString();
}

export class Logger {
  private level: LogLevel;
  private useColor: boolean;

  constructor(level: LogLevel = LogLevel.INFO) {
    this.level = level;
    this.useColor = colorEnabled();
  }

  setLevel(level: LogLevel): void {
    this.level = level;
  }

  getLevel(): LogLevel {
    return this.level;
  }

  private paint(color: string, text: string): string {
    return this.useColor ? `${color}${text}${COLORS.reset}` : text;
  }

  debug(msg: string, ...args: unknown[]): void {
    if (this.level <= LogLevel.DEBUG) {
      const tag = this.paint(COLORS.dim, `[${timestamp()}] DEBUG`);
      // eslint-disable-next-line no-console
      console.error(tag, msg, ...args);
    }
  }

  info(msg: string, ...args: unknown[]): void {
    if (this.level <= LogLevel.INFO) {
      const tag = this.paint(COLORS.green, `[${timestamp()}] INFO `);
      // eslint-disable-next-line no-console
      console.error(tag, msg, ...args);
    }
  }

  warn(msg: string, ...args: unknown[]): void {
    if (this.level <= LogLevel.WARN) {
      const tag = this.paint(COLORS.yellow, `[${timestamp()}] WARN `);
      // eslint-disable-next-line no-console
      console.error(tag, msg, ...args);
    }
  }

  error(msg: string, ...args: unknown[]): void {
    if (this.level <= LogLevel.ERROR) {
      const tag = this.paint(COLORS.red, `[${timestamp()}] ERROR`);
      // eslint-disable-next-line no-console
      console.error(tag, msg, ...args);
    }
  }
}

/** Shared singleton logger instance. */
export const logger = new Logger(
  process.env.MINDGRAPH_LOG_LEVEL
    ? (LogLevel[String(process.env.MINDGRAPH_LOG_LEVEL).toUpperCase() as keyof typeof LogLevel] ??
      LogLevel.INFO)
    : LogLevel.INFO,
);
