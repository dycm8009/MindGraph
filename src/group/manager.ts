import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

import { GraphStore } from '../graph/store.js';
import type { NodeRecord, EdgeRecord, UnresolvedRef } from '../graph/store.js';
import { Parser, mergeParseResults } from '../core/parser.js';
import type { ParsedSymbol, UnresolvedReference, ParseResult } from '../core/parser.js';
import { scanFiles } from '../core/scanner.js';
import type { ScannedFile } from '../core/scanner.js';
import { resolveReferences } from '../core/resolver.js';
import { resolveCrossRepo } from '../core/cross-repo.js';
import type { RepoParseResult } from '../core/cross-repo.js';
import {
  loadGroupConfig,
  createDefaultConfig,
  type GroupConfig,
  type RepoConfig,
} from './config.js';
import { IncrementalSync } from './sync.js';
import { logger } from '../utils/logger.js';

// ---------------------------------------------------------------------------
// Public report / status types
// ---------------------------------------------------------------------------

export interface IndexReport {
  repoId: string;
  filesScanned: number;
  filesIndexed: number;
  nodesCreated: number;
  edgesCreated: number;
  unresolvedRefs: number;
  /** Elapsed time in milliseconds. */
  duration: number;
}

export interface GroupStatus {
  groupName?: string;
  repos: {
    id: string;
    name: string;
    path: string;
    layer?: string;
    fileCount: number;
    indexedAt?: string;
  }[];
  totalNodes: number;
  totalEdges: number;
  crossRepoEdges: number;
}

export interface SyncReport {
  reposProcessed: number;
  edgesCreated: number;
  edgesRemoved: number;
  errors: string[];
  durationMs: number;
}

// ---------------------------------------------------------------------------
// GroupManager
// ---------------------------------------------------------------------------

/**
 * Orchestrates multi-repo indexing and querying.
 *
 * Satisfies the `GroupManager` abstraction expected by the MCP layer
 * (see ../mcp/server.ts): `listGroups`, `syncGroup`, `addRepo`, `removeRepo`,
 * while also exposing the lower-level lifecycle / indexing helpers used by the
 * CLI (`loadGroup`, `indexRepo`, `syncCrossRepoEdges`, `getStatus`, ...).
 *
 * Group membership is persisted to `<dbDir>/groups.json` so that group
 * configuration survives across process restarts (e.g. MCP server relaunches).
 */
export class GroupManager {
  private store: GraphStore;
  private dbDir: string;
  private parser: Parser;
  private sync: IncrementalSync;

  /** In-memory group configs keyed by group name. */
  private groups = new Map<string, GroupConfig>();
  /** The "current" group selected via loadGroup (used by no-group helpers). */
  private currentGroup: string | undefined;

  constructor(store: GraphStore, dbDir: string) {
    this.store = store;
    this.dbDir = dbDir;
    this.parser = new Parser();
    this.sync = new IncrementalSync(store, this.parser);
    this.loadPersistedGroups();
  }

  // ─── Group lifecycle ───────────────────────────────────────────────────────

  /** Load a group from a group_config.json file and register its repos. */
  async loadGroup(configPath: string): Promise<void> {
    const config = loadGroupConfig(configPath);
    this.groups.set(config.name, config);
    this.currentGroup = config.name;

    // Resolve repo paths relative to the config file's directory.
    const configDir = dirname(resolve(configPath));

    // Register each repo record (without indexing yet).
    for (const repo of config.repos) {
      const resolvedPath = resolve(configDir, repo.path);
      const existing = this.store.getRepo(repo.id);
      if (!existing) {
        this.store.addRepo({
          id: repo.id,
          name: basename(repo.path),
          path: resolvedPath,
          layer: repo.layer ?? null,
          group_id: config.name,
          file_count: 0,
        });
      }
    }

    this.persistGroups();
    logger.info(`Loaded group "${config.name}" with ${config.repos.length} repo(s)`);
  }

  /** Return the current group config (or a named one). */
  getGroupConfig(group?: string): GroupConfig | undefined {
    const name = group ?? this.currentGroup;
    return name ? this.groups.get(name) : undefined;
  }

  /**
   * List all configured groups with their repos and cross-repo includes.
   * Matches the shape expected by the MCP `mindgraph_group_list` tool.
   */
  listGroups(): Array<{
    name: string;
    repos: Array<{
      id: string;
      path: string;
      layer?: string;
      indexed: boolean;
      fileCount: number;
    }>;
    crossRepoIncludes: Array<{ from: string; to: string }>;
  }> {
    const result: Array<{
      name: string;
      repos: Array<{ id: string; path: string; layer?: string; indexed: boolean; fileCount: number }>;
      crossRepoIncludes: Array<{ from: string; to: string }>;
    }> = [];

    for (const [name, config] of this.groups) {
      const repos = config.repos.map((r) => {
        const record = this.store.getRepo(r.id);
        return {
          id: r.id,
          path: r.path,
          layer: r.layer,
          indexed: Boolean(record?.indexed_at),
          fileCount: record?.file_count ?? 0,
        };
      });

      const crossRepoIncludes = (config.crossRepoIncludes ?? []).map((c) => ({
        from: c.from,
        to: c.to,
      }));

      result.push({ name, repos, crossRepoIncludes });
    }

    return result;
  }

  // ─── Repo management ───────────────────────────────────────────────────────

  /**
   * Add a repository to a group and perform initial indexing.
   *
   * Primary signature matches the MCP `mindgraph_repo_add` tool:
   *   addRepo(group, path, layer?, id?)
   * A convenience overload omits the group (uses the current/default group):
   *   addRepo(path, layer?, id?)
   */
  async addRepo(
    group: string,
    path: string,
    layer?: string,
    id?: string,
  ): Promise<{ repoId: string; fileCount: number; nodeCount: number; edgeCount: number }>;
  async addRepo(
    path: string,
    layer?: string,
    id?: string,
  ): Promise<{ repoId: string; fileCount: number; nodeCount: number; edgeCount: number }>;
  async addRepo(
    groupOrPath: string,
    pathOrLayer?: string,
    layerOrId?: string,
    maybeId?: string,
  ): Promise<{ repoId: string; fileCount: number; nodeCount: number; edgeCount: number }> {
    let group: string;
    let repoPath: string;
    let layer: string | undefined;
    let id: string | undefined;

    // Disambiguate: if the second arg looks like a filesystem path, the first
    // arg is the group name.
    if (pathOrLayer && (pathOrLayer.includes('/') || pathOrLayer.includes('\\') || existsSync(pathOrLayer))) {
      group = groupOrPath;
      repoPath = pathOrLayer;
      layer = layerOrId;
      id = maybeId;
    } else {
      group = this.currentGroup ?? 'default';
      repoPath = groupOrPath;
      layer = pathOrLayer;
      id = layerOrId;
    }

    const absPath = resolve(repoPath);
    if (!existsSync(absPath)) {
      throw new Error(`Repository path does not exist: ${absPath}`);
    }

    const repoId = id ?? this.deriveRepoId(absPath);

    // Ensure the group exists in memory.
    if (!this.groups.has(group)) {
      this.groups.set(group, { name: group, repos: [] });
    }
    const config = this.groups.get(group)!;

    // Avoid duplicate registration.
    if (this.store.getRepo(repoId)) {
      throw new Error(`Repository "${repoId}" is already indexed`);
    }

    this.store.addRepo({
      id: repoId,
      name: basename(absPath),
      path: absPath,
      layer: layer ?? null,
      group_id: group,
      file_count: 0,
    });

    // Track in the group config.
    if (!config.repos.some((r) => r.id === repoId)) {
      const rc: RepoConfig = { id: repoId, path: absPath };
      if (layer) rc.layer = layer;
      config.repos.push(rc);
      this.persistGroups();
    }

    this.currentGroup = group;

    // Initial index.
    const report = await this.indexRepo(repoId);

    return {
      repoId,
      fileCount: report.filesIndexed,
      nodeCount: report.nodesCreated,
      edgeCount: report.edgesCreated,
    };
  }

  /**
   * Remove a repository from a group and clean up its indexed data.
   *
   * Primary signature matches the MCP `mindgraph_repo_remove` tool:
   *   removeRepo(group, repoId)
   * Convenience overload (uses current group): removeRepo(repoId)
   */
  async removeRepo(
    group: string,
    repoId: string,
  ): Promise<{ removedNodes: number; removedEdges: number; removedFiles: number }>;
  async removeRepo(
    repoId: string,
  ): Promise<{ removedNodes: number; removedEdges: number; removedFiles: number }>;
  async removeRepo(
    groupOrRepo: string,
    maybeRepo?: string,
  ): Promise<{ removedNodes: number; removedEdges: number; removedFiles: number }> {
    let group: string;
    let repoId: string;
    if (maybeRepo !== undefined) {
      group = groupOrRepo;
      repoId = maybeRepo;
    } else {
      group = this.currentGroup ?? 'default';
      repoId = groupOrRepo;
    }

    const record = this.store.getRepo(repoId);
    if (!record) {
      return { removedNodes: 0, removedEdges: 0, removedFiles: 0 };
    }

    const removedNodes = this.countNodes(repoId);
    const removedEdges = this.countEdges(repoId);
    const removedFiles = this.store.getFilesByRepo(repoId).length;

    // GraphStore.removeRepo deletes edges, nodes, files, refs and the repo row
    // inside a transaction.
    this.store.removeRepo(repoId);

    // Drop from the group config.
    const config = this.groups.get(group);
    if (config) {
      config.repos = config.repos.filter((r) => r.id !== repoId);
      if (config.crossRepoIncludes) {
        config.crossRepoIncludes = config.crossRepoIncludes.filter(
          (c) => c.from !== repoId && c.to !== repoId,
        );
      }
      this.persistGroups();
    }

    logger.info(
      `Removed repo "${repoId}" (${removedNodes} nodes, ${removedEdges} edges, ${removedFiles} files)`,
    );

    return { removedNodes, removedEdges, removedFiles };
  }

  // ─── Indexing ──────────────────────────────────────────────────────────────

  /**
   * Fully (re)index a single repository:
   *  1. Scan files
   *  2. Read contents
   *  3. Parse into symbols / edges / refs
   *  4. Persist nodes / edges / refs
   *  5. Resolve intra-repo references
   */
  async indexRepo(repoId: string): Promise<IndexReport> {
    const start = Date.now();
    const record = this.store.getRepo(repoId);
    if (!record) {
      throw new Error(`Repository "${repoId}" is not registered`);
    }

    const repoPath = record.path;
    const repoConfig = this.findRepoConfig(repoId);
    const includePaths = repoConfig?.includePaths;

    // Clear any previously indexed data for this repo so re-indexing is clean.
    this.store.deleteEdgesByRepo(repoId);
    this.store.deleteNodesByRepo(repoId);
    this.store.deleteFilesByRepo(repoId);
    this.store.deleteUnresolvedByRepo(repoId);

    await this.parser.initialize();

    // 1. Scan
    const scanned = scanFiles({ rootPath: repoPath, ignorePatterns: undefined });
    const files: ScannedFile[] = scanned;

    // 2. Read contents
    const contents = new Map<string, string>();
    for (const file of files) {
      try {
        contents.set(file.path, readFileSync(file.path, 'utf-8'));
      } catch {
        // Skip unreadable files.
      }
    }

    // 3. Parse
    const parseResults = this.parser.parseFiles(files, contents);
    const merged = mergeParseResults(parseResults);

    // 4a. Persist nodes
    const nodeRecords: NodeRecord[] = merged.symbols.map((s) => this.toNodeRecord(s, repoId));
    this.store.insertNodes(nodeRecords);
    const nodeIdSet = new Set(nodeRecords.map((n) => n.id));

    // 4b. Persist file records
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const symbolsInFile = parseResults[i]?.symbols.length ?? 0;
      this.store.upsertFile({
        path: file.path,
        repo_id: repoId,
        content_hash: hashContent(contents.get(file.path) ?? ''),
        language: file.language,
        size: file.size,
        node_count: symbolsInFile,
        indexed_at: new Date().toISOString(),
      });
    }

    // 5. Resolve intra-repo references
    const resolved = resolveReferences(merged, {
      rootPath: repoPath,
      allFiles: files.map((f) => f.path),
      includePaths,
    });

    // 4c. Persist resolved edges (only those whose endpoints both exist).
    const edgeRecords: EdgeRecord[] = [];
    for (const e of resolved.resolvedEdges) {
      if (!nodeIdSet.has(e.sourceId) || !nodeIdSet.has(e.targetId)) continue;
      edgeRecords.push({
        source_id: e.sourceId,
        target_id: e.targetId,
        kind: e.kind,
        file_path: e.filePath,
        line: e.line,
        col: e.col,
        provenance: e.provenance,
        confidence: e.confidence,
      });
    }
    this.store.insertEdges(edgeRecords);

    // 4d. Persist still-unresolved references (only those with valid node refs)
    const unresolvedRecords: UnresolvedRef[] = resolved.stillUnresolved
      .filter((r) => r.fromNodeId == null || nodeIdSet.has(r.fromNodeId))
      .map((r) => ({
        from_node_id: r.fromNodeId,
        repo_id: repoId,
        reference_name: r.referenceName,
        reference_kind: r.referenceKind,
        context: r.context,
        status: 'pending',
      }));
    this.store.insertUnresolvedRefs(unresolvedRecords);

    this.store.updateRepoStats(repoId, files.length);

    return {
      repoId,
      filesScanned: files.length,
      filesIndexed: files.length,
      nodesCreated: nodeRecords.length,
      edgesCreated: edgeRecords.length,
      unresolvedRefs: unresolvedRecords.length,
      duration: Date.now() - start,
    };
  }

  /** Index every repo in the current (or named) group. */
  async indexAllRepos(group?: string): Promise<IndexReport[]> {
    const config = this.getGroupConfig(group);
    if (!config) {
      throw new Error('No group loaded. Call loadGroup() or addRepo() first.');
    }

    const reports: IndexReport[] = [];
    for (const repo of config.repos) {
      if (!this.store.getRepo(repo.id)) {
        // Register lazily if missing.
        this.store.addRepo({
          id: repo.id,
          name: basename(repo.path),
          path: resolve(repo.path),
          layer: repo.layer ?? null,
          group_id: config.name,
          file_count: 0,
        });
      }
      reports.push(await this.indexRepo(repo.id));
    }
    return reports;
  }

  /**
   * Resolve cross-repo references and create cross-repo edges for the current
   * (or named) group. Detects and reports repo-level dependency cycles.
   */
  async syncCrossRepoEdges(
    group?: string,
  ): Promise<{ edgesCreated: number; cyclesDetected: string[] }> {
    const config = this.getGroupConfig(group);
    if (!config) {
      throw new Error('No group loaded. Call loadGroup() or addRepo() first.');
    }

    // Remove existing cross-repo edges for this group's repos so we recompute
    // them from scratch (avoids duplicates on repeated syncs).
    this.deleteCrossRepoEdges(config);

    // Build per-repo parse results from stored data.
    const repoResults: RepoParseResult[] = [];
    for (const repo of config.repos) {
      const record = this.store.getRepo(repo.id);
      if (!record) continue;

      const symbols = this.store
        .raw.prepare('SELECT * FROM nodes WHERE repo_id = ?')
        .all(repo.id)
        .map((row) => this.rowToSymbol(row as unknown as NodeRecord));

      const pending = this.store.getPendingRefs(repo.id);
      const unresolvedRefs: UnresolvedReference[] = pending.map((p) => ({
        fromNodeId: p.from_node_id ?? '',
        referenceName: p.reference_name,
        referenceKind: p.reference_kind ?? 'call',
        context: p.context ?? '',
      }));

      repoResults.push({
        repoId: repo.id,
        repoConfig: { ...repo, path: record.path },
        parseResult: { symbols, edges: [], unresolvedRefs } as ParseResult,
      });
    }

    const crossResult = resolveCrossRepo(repoResults, {
      name: config.name,
      repos: config.repos,
      crossRepoIncludes: config.crossRepoIncludes,
    });

    // Insert cross-repo edges whose endpoints both exist as nodes.
    const edgeRecords: EdgeRecord[] = [];
    const resolvedRefKeys = new Set<string>();
    for (const e of crossResult.edges) {
      const source = this.store.getNode(e.sourceId);
      const target = this.store.getNode(e.targetId);
      if (!source || !target) continue; // skip file:/repo: pseudo-nodes

      edgeRecords.push({
        source_id: e.sourceId,
        target_id: e.targetId,
        kind: e.kind,
        file_path: e.filePath,
        line: e.line,
        col: e.col,
        provenance: 'cross-repo',
        confidence: e.confidence,
        metadata: JSON.stringify({ fromRepo: e.fromRepo, toRepo: e.toRepo }),
      });

      // Record keys so we can mark the originating unresolved refs resolved.
      if (target.qualified_name) resolvedRefKeys.add(`${e.sourceId}::${target.qualified_name}`);
      resolvedRefKeys.add(`${e.sourceId}::${target.name}`);
    }
    this.store.insertEdges(edgeRecords);

    // Mark matching unresolved refs as resolved.
    for (const repo of config.repos) {
      for (const ref of this.store.getPendingRefs(repo.id)) {
        if (ref.id == null || !ref.from_node_id) continue;
        if (resolvedRefKeys.has(`${ref.from_node_id}::${ref.reference_name}`)) {
          this.store.markRefResolved(ref.id, ref.reference_name);
        }
      }
    }

    const cyclesDetected = crossResult.cycles.map((cycle) => cycle.join(' -> '));
    if (cyclesDetected.length > 0) {
      logger.warn(`Detected ${cyclesDetected.length} cross-repo cycle(s): ${cyclesDetected.join('; ')}`);
    }

    return { edgesCreated: edgeRecords.length, cyclesDetected };
  }

  /**
   * Sync a group: re-index repos (full or incremental) then rebuild cross-repo
   * edges. Matches the MCP `mindgraph_group_sync` tool.
   */
  async syncGroup(group: string, full = false): Promise<SyncReport> {
    const start = Date.now();
    const config = this.groups.get(group);
    if (!config) {
      throw new Error(`Group "${group}" is not configured`);
    }
    this.currentGroup = group;

    const errors: string[] = [];
    let reposProcessed = 0;

    for (const repo of config.repos) {
      try {
        const record = this.store.getRepo(repo.id);
        if (!record) {
          this.store.addRepo({
            id: repo.id,
            name: basename(repo.path),
            path: resolve(repo.path),
            layer: repo.layer ?? null,
            group_id: group,
            file_count: 0,
          });
        }

        if (full) {
          await this.indexRepo(repo.id);
        } else {
          await this.sync.syncRepo(repo.id, resolve(repo.path));
        }
        reposProcessed++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`repo ${repo.id}: ${msg}`);
        logger.error(`Failed to sync repo ${repo.id}: ${msg}`);
      }
    }

    // Rebuild cross-repo edges.
    let edgesCreated = 0;
    let edgesRemoved = 0;
    try {
      edgesRemoved = this.countCrossRepoEdges(config);
      const result = await this.syncCrossRepoEdges(group);
      edgesCreated = result.edgesCreated;
      for (const cycle of result.cyclesDetected) {
        errors.push(`cycle: ${cycle}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`cross-repo sync: ${msg}`);
    }

    return {
      reposProcessed,
      edgesCreated,
      edgesRemoved,
      errors,
      durationMs: Date.now() - start,
    };
  }

  // ─── Status ────────────────────────────────────────────────────────────────

  /** Aggregate status for the current (or named) group, or a single repo. */
  getStatus(repoId?: string): GroupStatus {
    if (repoId) {
      const record = this.store.getRepo(repoId);
      const stats = this.store.getStats(repoId);
      return {
        groupName: record?.group_id ?? undefined,
        repos: record
          ? [
              {
                id: record.id,
                name: record.name,
                path: record.path,
                layer: record.layer ?? undefined,
                fileCount: record.file_count ?? 0,
                indexedAt: record.indexed_at ?? undefined,
              },
            ]
          : [],
        totalNodes: stats.nodeCount,
        totalEdges: stats.edgeCount,
        crossRepoEdges: stats.crossRepoEdgeCount,
      };
    }

    const config = this.currentGroup ? this.groups.get(this.currentGroup) : undefined;
    const repos = config
      ? config.repos
      : this.store.listRepos().map((r) => ({ id: r.id, path: r.path, layer: r.layer ?? undefined }));

    const repoStatuses = repos.map((r) => {
      const record = this.store.getRepo(r.id);
      return {
        id: r.id,
        name: record?.name ?? basename(r.path),
        path: r.path,
        layer: (r as RepoConfig).layer ?? record?.layer ?? undefined,
        fileCount: record?.file_count ?? 0,
        indexedAt: record?.indexed_at ?? undefined,
      };
    });

    const stats = this.store.getStats();
    return {
      groupName: config?.name,
      repos: repoStatuses,
      totalNodes: stats.nodeCount,
      totalEdges: stats.edgeCount,
      crossRepoEdges: stats.crossRepoEdgeCount,
    };
  }

  // ─── Private helpers ───────────────────────────────────────────────────────

  private toNodeRecord(s: ParsedSymbol, repoId: string): NodeRecord {
    return {
      id: s.id,
      repo_id: repoId,
      kind: s.kind,
      name: s.name,
      qualified_name: s.qualifiedName,
      file_path: s.filePath,
      language: s.language,
      start_line: s.startLine,
      end_line: s.endLine,
      start_col: s.startCol,
      end_col: s.endCol,
      signature: s.signature ?? null,
      docstring: s.docstring ?? null,
      visibility: s.visibility ?? null,
      is_exported: s.isExported ? 1 : 0,
      is_virtual: s.isVirtual ? 1 : 0,
      is_abstract: s.isAbstract ? 1 : 0,
      is_static: s.isStatic ? 1 : 0,
      is_const: s.isConst ? 1 : 0,
      template_params: s.templateParams ?? null,
      return_type: s.returnType ?? null,
      parent_id: s.parentId ?? null,
      sub_layer: null,
    };
  }

  private rowToSymbol(row: NodeRecord): ParsedSymbol {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      qualifiedName: row.qualified_name ?? row.name,
      filePath: row.file_path,
      language: row.language,
      startLine: row.start_line ?? 0,
      endLine: row.end_line ?? 0,
      startCol: row.start_col ?? 0,
      endCol: row.end_col ?? 0,
      signature: row.signature ?? undefined,
      docstring: row.docstring ?? undefined,
      visibility: row.visibility ?? undefined,
      isExported: Boolean(row.is_exported),
      isVirtual: Boolean(row.is_virtual),
      isAbstract: Boolean(row.is_abstract),
      isStatic: Boolean(row.is_static),
      isConst: Boolean(row.is_const),
      templateParams: row.template_params ?? undefined,
      returnType: row.return_type ?? undefined,
      parentId: row.parent_id ?? undefined,
    };
  }

  private findRepoConfig(repoId: string): RepoConfig | undefined {
    for (const config of this.groups.values()) {
      const found = config.repos.find((r) => r.id === repoId);
      if (found) return found;
    }
    return undefined;
  }

  private deriveRepoId(absPath: string): string {
    const base = basename(absPath.replace(/[\\/]+$/, '')) || 'repo';
    const cleaned = base.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
    let id = cleaned.length > 0 ? cleaned : 'repo';
    // Ensure uniqueness.
    let suffix = 1;
    let candidate = id;
    while (this.store.getRepo(candidate)) {
      candidate = `${id}-${suffix++}`;
    }
    return candidate;
  }

  private countNodes(repoId: string): number {
    const row = this.store.raw
      .prepare('SELECT COUNT(*) AS cnt FROM nodes WHERE repo_id = ?')
      .get(repoId) as { cnt: number };
    return row?.cnt ?? 0;
  }

  private countEdges(repoId: string): number {
    const row = this.store.raw
      .prepare(
        `SELECT COUNT(*) AS cnt FROM edges
         WHERE source_id IN (SELECT id FROM nodes WHERE repo_id = ?)`,
      )
      .get(repoId) as { cnt: number };
    return row?.cnt ?? 0;
  }

  private countCrossRepoEdges(config: GroupConfig): number {
    const repoIds = config.repos.map((r) => r.id);
    if (repoIds.length === 0) return 0;
    const placeholders = repoIds.map(() => '?').join(',');
    const row = this.store.raw
      .prepare(
        `SELECT COUNT(*) AS cnt FROM edges
         WHERE provenance = 'cross-repo'
           AND (source_id IN (SELECT id FROM nodes WHERE repo_id IN (${placeholders}))
                OR target_id IN (SELECT id FROM nodes WHERE repo_id IN (${placeholders})))`,
      )
      .get(...repoIds, ...repoIds) as { cnt: number };
    return row?.cnt ?? 0;
  }

  private deleteCrossRepoEdges(config: GroupConfig): void {
    const repoIds = config.repos.map((r) => r.id);
    if (repoIds.length === 0) return;
    const placeholders = repoIds.map(() => '?').join(',');
    this.store.raw
      .prepare(
        `DELETE FROM edges
         WHERE provenance = 'cross-repo'
           AND (source_id IN (SELECT id FROM nodes WHERE repo_id IN (${placeholders}))
                OR target_id IN (SELECT id FROM nodes WHERE repo_id IN (${placeholders})))`,
      )
      .run(...repoIds, ...repoIds);
  }

  private get groupsFilePath(): string {
    return join(this.dbDir, 'groups.json');
  }

  private persistGroups(): void {
    try {
      mkdirSync(this.dbDir, { recursive: true });
      const serialized: Record<string, GroupConfig> = {};
      for (const [name, config] of this.groups) {
        serialized[name] = config;
      }
      writeFileSync(this.groupsFilePath, JSON.stringify(serialized, null, 2), 'utf-8');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`Failed to persist groups: ${msg}`);
    }
  }

  private loadPersistedGroups(): void {
    try {
      if (!existsSync(this.groupsFilePath)) return;
      const parsed = JSON.parse(readFileSync(this.groupsFilePath, 'utf-8')) as Record<
        string,
        GroupConfig
      >;
      for (const [name, config] of Object.entries(parsed)) {
        if (config && Array.isArray(config.repos)) {
          this.groups.set(name, { ...config, name });
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`Failed to load persisted groups: ${msg}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hashContent(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}
