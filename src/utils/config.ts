import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// ---------------------------------------------------------------------------
// App-level configuration
// ---------------------------------------------------------------------------

export interface MindGraphConfig {
  /** Where to store .mindgraph databases. */
  dbDir: string;
  /** Optional path to a group_config.json. */
  groupConfigPath?: string;
}

/**
 * Resolve the directory used for MindGraph data storage.
 *
 * Resolution order:
 *  1. `MINDGRAPH_DIR` environment variable
 *  2. `.mindgraph` in the current working directory (if it already exists)
 *  3. `~/.mindgraph`
 */
export function resolveConfigDir(): string {
  const fromEnv = process.env.MINDGRAPH_DIR;
  if (fromEnv && fromEnv.trim().length > 0) {
    return resolve(fromEnv);
  }

  const cwdDir = join(process.cwd(), '.mindgraph');
  if (existsSync(cwdDir)) {
    return cwdDir;
  }

  return join(homedir(), '.mindgraph');
}

/**
 * Load the application configuration. Reads `<configDir>/config.json` when
 * present and merges it over the defaults; missing keys fall back to sensible
 * defaults.
 */
export function loadConfig(): MindGraphConfig {
  const dbDir = resolveConfigDir();

  const config: MindGraphConfig = { dbDir };

  const configFile = join(dbDir, 'config.json');
  if (existsSync(configFile)) {
    try {
      const parsed = JSON.parse(readFileSync(configFile, 'utf-8')) as Record<string, unknown>;
      if (typeof parsed.dbDir === 'string' && parsed.dbDir.length > 0) {
        config.dbDir = resolve(parsed.dbDir);
      }
      if (typeof parsed.groupConfigPath === 'string' && parsed.groupConfigPath.length > 0) {
        config.groupConfigPath = resolve(parsed.groupConfigPath);
      }
    } catch {
      // Ignore malformed config file; use defaults.
    }
  }

  return config;
}

/** Recursively create a directory if it does not already exist. */
export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}
