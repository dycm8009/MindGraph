import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

// ---------------------------------------------------------------------------
// Interfaces (SPEC.md §2.2 — Group Configuration Schema)
// ---------------------------------------------------------------------------

/** A single repository entry within a group configuration. */
export interface RepoConfig {
  id: string;
  path: string;
  layer?: string;
  subLayers?: string[];
  includePaths?: string[];
}

/** A cross-repo include mapping (`cross_repo_includes` entry). */
export interface CrossRepoInclude {
  from: string;
  to: string;
  mapping: Record<string, string>;
}

/** The full group configuration (mirrors `group_config.json`). */
export interface GroupConfig {
  name: string;
  repos: RepoConfig[];
  crossRepoIncludes?: CrossRepoInclude[];
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

/**
 * Load a group configuration from a JSON file on disk.
 * Accepts both the snake_case keys used in SPEC.md examples
 * (`include_paths`, `sub_layers`, `cross_repo_includes`) and camelCase.
 */
export function loadGroupConfig(configPath: string): GroupConfig {
  let raw: string;
  try {
    raw = readFileSync(configPath, 'utf-8');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to read group config at ${configPath}: ${msg}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in group config ${configPath}: ${msg}`);
  }

  return validateGroupConfig(parsed);
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value.filter((v): v is string => typeof v === 'string');
  return out.length > 0 ? out : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Validate an unknown parsed value and normalize it into a GroupConfig.
 * Throws a descriptive Error when the shape is invalid.
 */
export function validateGroupConfig(config: unknown): GroupConfig {
  if (!isRecord(config)) {
    throw new Error('Group config must be a JSON object');
  }

  if (typeof config.name !== 'string' || config.name.length === 0) {
    throw new Error('Group config requires a non-empty "name" string');
  }

  if (!Array.isArray(config.repos)) {
    throw new Error('Group config requires a "repos" array');
  }

  const repos: RepoConfig[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < config.repos.length; i++) {
    const entry = config.repos[i];
    if (!isRecord(entry)) {
      throw new Error(`repos[${i}] must be an object`);
    }

    const path = nonEmptyString(entry.path);
    if (path === undefined) {
      throw new Error(`repos[${i}] requires a non-empty "path" string`);
    }

    const id = nonEmptyString(entry.id) ?? deriveRepoId(path, i);
    if (seenIds.has(id)) {
      throw new Error(`Duplicate repo id "${id}" in group config`);
    }
    seenIds.add(id);

    const repo: RepoConfig = { id, path };

    if (typeof entry.layer === 'string') repo.layer = entry.layer;

    const subLayers = asStringArray(entry.subLayers ?? entry.sub_layers);
    if (subLayers) repo.subLayers = subLayers;

    const includePaths = asStringArray(entry.includePaths ?? entry.include_paths);
    if (includePaths) repo.includePaths = includePaths;

    repos.push(repo);
  }

  const result: GroupConfig = { name: config.name, repos };

  const rawIncludes = config.crossRepoIncludes ?? config.cross_repo_includes;
  if (Array.isArray(rawIncludes)) {
    const includes: CrossRepoInclude[] = [];
    for (let i = 0; i < rawIncludes.length; i++) {
      const entry = rawIncludes[i];
      if (!isRecord(entry)) {
        throw new Error(`cross_repo_includes[${i}] must be an object`);
      }
      const from = nonEmptyString(entry.from);
      const to = nonEmptyString(entry.to);
      if (!from || !to) {
        throw new Error(`cross_repo_includes[${i}] requires "from" and "to" strings`);
      }
      const mapping: Record<string, string> = {};
      if (isRecord(entry.mapping)) {
        for (const [k, v] of Object.entries(entry.mapping)) {
          if (typeof v === 'string') mapping[k] = v;
        }
      }
      includes.push({ from, to, mapping });
    }
    if (includes.length > 0) result.crossRepoIncludes = includes;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Defaults / helpers
// ---------------------------------------------------------------------------

function deriveRepoId(repoPath: string, index: number): string {
  const base = basename(repoPath.replace(/[\\/]+$/, '')) || `repo-${index + 1}`;
  const cleaned = base.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return cleaned.length > 0 ? cleaned : `repo-${index + 1}`;
}

/**
 * Build a minimal default GroupConfig from a list of repo paths.
 * Repo ids are derived from directory basenames (de-duplicated).
 */
export function createDefaultConfig(
  name: string,
  repos: { path: string; layer?: string }[],
): GroupConfig {
  const usedIds = new Set<string>();
  const repoConfigs: RepoConfig[] = repos.map((r, i) => {
    let id = deriveRepoId(r.path, i);
    while (usedIds.has(id)) {
      id = `${id}-${i + 1}`;
    }
    usedIds.add(id);
    const rc: RepoConfig = { id, path: r.path };
    if (r.layer) rc.layer = r.layer;
    return rc;
  });

  return { name, repos: repoConfigs };
}
