import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import picomatch from 'picomatch';
import type { DatabaseSync } from 'node:sqlite';

import { GraphStore } from './store.js';
import type {
  NodeRecord as DbNode,
  EdgeRecord as DbEdge,
  FileRecord as DbFile,
  RepoRecord as DbRepo,
} from './store.js';
import type {
  GraphStore as McpGraphStore,
  NodeRecord as McpNode,
  EdgeRecord as McpEdge,
  FileRecord as McpFile,
  RepoRecord as McpRepo,
  RepoStatus,
  GraphStats as McpGraphStats,
} from '../mcp/server.js';

// ---------------------------------------------------------------------------
// Row → camelCase mappers
// ---------------------------------------------------------------------------

function mapNode(n: DbNode): McpNode {
  return {
    id: n.id,
    repoId: n.repo_id,
    kind: n.kind,
    name: n.name,
    qualifiedName: n.qualified_name ?? null,
    filePath: n.file_path,
    language: n.language,
    startLine: n.start_line ?? null,
    endLine: n.end_line ?? null,
    startCol: n.start_col ?? null,
    endCol: n.end_col ?? null,
    signature: n.signature ?? null,
    docstring: n.docstring ?? null,
    visibility: n.visibility ?? null,
    isExported: Boolean(n.is_exported),
    isVirtual: Boolean(n.is_virtual),
    isAbstract: Boolean(n.is_abstract),
    isStatic: Boolean(n.is_static),
    isConst: Boolean(n.is_const),
    templateParams: n.template_params ?? null,
    returnType: n.return_type ?? null,
    parentId: n.parent_id ?? null,
    subLayer: n.sub_layer ?? null,
  };
}

function mapEdge(e: DbEdge): McpEdge {
  return {
    id: e.id ?? 0,
    sourceId: e.source_id,
    targetId: e.target_id,
    kind: e.kind,
    filePath: e.file_path ?? null,
    line: e.line ?? null,
    col: e.col ?? null,
    provenance: e.provenance ?? 'static',
    confidence: e.confidence ?? 'EXTRACTED',
    metadata: e.metadata ?? null,
  };
}

function mapFile(f: DbFile): McpFile {
  return {
    path: f.path,
    repoId: f.repo_id,
    contentHash: f.content_hash ?? null,
    language: f.language ?? null,
    size: f.size ?? null,
    nodeCount: f.node_count ?? 0,
    indexedAt: f.indexed_at ?? null,
  };
}

function mapRepo(r: DbRepo): McpRepo {
  return {
    id: r.id,
    name: r.name,
    path: r.path,
    layer: r.layer ?? null,
    groupId: r.group_id ?? null,
    indexedAt: r.indexed_at ?? null,
    fileCount: r.file_count ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

/**
 * Adapts the concrete snake_case {@link GraphStore} (graph/store.ts) to the
 * camelCase `GraphStore` abstraction expected by the MCP tool layer
 * (mcp/server.ts). This is the bridge used to build a `MindGraphContext`.
 */
export class GraphStoreAdapter implements McpGraphStore {
  private store: GraphStore;

  constructor(store: GraphStore) {
    this.store = store;
  }

  /** Access the underlying concrete store (used by GroupManager / CLI). */
  get concrete(): GraphStore {
    return this.store;
  }

  // ─── Search / lookup ───────────────────────────────────────────────────────

  searchNodes(query: string, kind?: string, limit?: number, repo?: string): McpNode[] {
    return this.store.searchNodes(query, kind, limit ?? 10, repo).map(mapNode);
  }

  findNodesByName(name: string, repo?: string): McpNode[] {
    return this.store.getNodeByName(name, repo).map(mapNode);
  }

  getNodeById(id: string): McpNode | null {
    const node = this.store.getNode(id);
    return node ? mapNode(node) : null;
  }

  resolveSymbol(symbol: string, file?: string, line?: number): McpNode | null {
    // 1. Exact qualified-name match.
    const byQualified = this.store.getNodeByQualifiedName(symbol);
    if (byQualified) return mapNode(byQualified);

    // 2. Match by (base) name.
    const baseName = symbol.split('::').pop()!.split('.').pop()!;
    let candidates = this.store.getNodeByName(symbol);
    if (candidates.length === 0 && baseName !== symbol) {
      candidates = this.store.getNodeByName(baseName);
    }
    if (candidates.length === 0) {
      // Fall back to a prefix search.
      candidates = this.store.searchNodes(baseName, undefined, 20);
    }
    if (candidates.length === 0) return null;

    // 3. Disambiguate by file path (suffix or exact match).
    if (file) {
      const normFile = file.replace(/\\/g, '/');
      const inFile = candidates.filter((c) => {
        const fp = c.file_path.replace(/\\/g, '/');
        return fp === normFile || fp.endsWith(normFile) || normFile.endsWith(fp);
      });
      if (inFile.length > 0) candidates = inFile;
    }

    // 4. Disambiguate by line (enclosing range).
    if (line != null) {
      const atLine = candidates.filter(
        (c) =>
          c.start_line != null &&
          c.end_line != null &&
          line >= c.start_line &&
          line <= c.end_line,
      );
      if (atLine.length > 0) candidates = atLine;
    }

    // Prefer definitions (functions/methods/classes) over other kinds.
    const preferredKinds = new Set(['function', 'method', 'class', 'struct', 'interface', 'type']);
    const preferred = candidates.filter((c) => preferredKinds.has(c.kind));
    const chosen = (preferred.length > 0 ? preferred : candidates)[0];
    return chosen ? mapNode(chosen) : null;
  }

  getNodesByFile(filePath: string, repo?: string): McpNode[] {
    let nodes = this.store.getNodesByFile(filePath);
    if (repo) {
      nodes = nodes.filter((n) => n.repo_id === repo);
    }
    return nodes.map(mapNode);
  }

  // ─── Edges ─────────────────────────────────────────────────────────────────

  getIncomingEdges(nodeId: string, kinds?: string[]): McpEdge[] {
    const edges = this.store.getEdgesTo(nodeId);
    const filtered = kinds && kinds.length > 0 ? edges.filter((e) => kinds.includes(e.kind)) : edges;
    return filtered.map(mapEdge);
  }

  getOutgoingEdges(nodeId: string, kinds?: string[]): McpEdge[] {
    const edges = this.store.getEdgesFrom(nodeId);
    const filtered = kinds && kinds.length > 0 ? edges.filter((e) => kinds.includes(e.kind)) : edges;
    return filtered.map(mapEdge);
  }

  getEdges(filter?: { sourceId?: string; targetId?: string; kind?: string; repo?: string }): McpEdge[] {
    const db = this.store.raw;
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filter?.sourceId) {
      clauses.push('e.source_id = ?');
      params.push(filter.sourceId);
    }
    if (filter?.targetId) {
      clauses.push('e.target_id = ?');
      params.push(filter.targetId);
    }
    if (filter?.kind) {
      clauses.push('e.kind = ?');
      params.push(filter.kind);
    }
    if (filter?.repo) {
      clauses.push(
        '(e.source_id IN (SELECT id FROM nodes WHERE repo_id = ?) OR e.target_id IN (SELECT id FROM nodes WHERE repo_id = ?))',
      );
      params.push(filter.repo, filter.repo);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const sqlParams = params as (string | number | bigint | null | Uint8Array)[];
    const rows = db.prepare(`SELECT e.* FROM edges e ${where}`).all(...sqlParams) as unknown as DbEdge[];
    return rows.map(mapEdge);
  }

  // ─── Nodes (bulk) ──────────────────────────────────────────────────────────

  getAllNodes(repo?: string): McpNode[] {
    const db = this.store.raw;
    const rows = repo
      ? (db.prepare('SELECT * FROM nodes WHERE repo_id = ?').all(repo) as unknown as DbNode[])
      : (db.prepare('SELECT * FROM nodes').all() as unknown as DbNode[]);
    return rows.map(mapNode);
  }

  // ─── Files ─────────────────────────────────────────────────────────────────

  getFiles(filter?: { path?: string; pattern?: string; repo?: string }): McpFile[] {
    let files = filter?.repo
      ? this.store.getFilesByRepo(filter.repo)
      : (this.store.raw.prepare('SELECT * FROM files ORDER BY path').all() as unknown as DbFile[]);

    if (filter?.path && filter.path !== '/') {
      const prefix = filter.path.replace(/\\/g, '/');
      files = files.filter((f) => {
        const fp = f.path.replace(/\\/g, '/');
        return fp.startsWith(prefix) || fp.includes(prefix);
      });
    }

    if (filter?.pattern && filter.pattern !== '*') {
      const isMatch = picomatch(filter.pattern, { matchBase: true });
      files = files.filter((f) => isMatch(f.path));
    }

    return files.map(mapFile);
  }

  // ─── Status / stats ────────────────────────────────────────────────────────

  getStatus(repo?: string): RepoStatus[] {
    const repos = repo ? this.store.listRepos().filter((r) => r.id === repo) : this.store.listRepos();

    return repos.map((r) => {
      const stats = this.store.getStats(r.id);
      return {
        repo: mapRepo(r),
        nodeCount: stats.nodeCount,
        edgeCount: stats.edgeCount,
        unresolvedCount: stats.unresolvedCount,
        fileCount: stats.fileCount,
      };
    });
  }

  getGraphStats(repo?: string): McpGraphStats {
    const db = this.store.raw;
    const base = this.store.getStats(repo);

    // Confidence breakdown.
    const confidenceRows = repo
      ? (db
          .prepare(
            `SELECT e.confidence AS confidence, COUNT(*) AS cnt FROM edges e
             JOIN nodes n ON e.source_id = n.id
             WHERE n.repo_id = ?
             GROUP BY e.confidence`,
          )
          .all(repo) as { confidence: string; cnt: number }[])
      : (db
          .prepare('SELECT confidence, COUNT(*) AS cnt FROM edges GROUP BY confidence')
          .all() as { confidence: string; cnt: number }[]);
    const confidenceBreakdown: Record<string, number> = {};
    for (const row of confidenceRows) {
      confidenceBreakdown[row.confidence ?? 'UNKNOWN'] = row.cnt;
    }

    // Layer distribution (nodes per repo layer).
    const layerRows = repo
      ? (db
          .prepare(
            `SELECT COALESCE(r.layer, 'unknown') AS layer, COUNT(n.id) AS cnt
             FROM nodes n JOIN repos r ON n.repo_id = r.id
             WHERE n.repo_id = ?
             GROUP BY r.layer`,
          )
          .all(repo) as { layer: string; cnt: number }[])
      : (db
          .prepare(
            `SELECT COALESCE(r.layer, 'unknown') AS layer, COUNT(n.id) AS cnt
             FROM nodes n JOIN repos r ON n.repo_id = r.id
             GROUP BY r.layer`,
          )
          .all() as { layer: string; cnt: number }[]);
    const layerDistribution: Record<string, number> = {};
    for (const row of layerRows) {
      layerDistribution[row.layer] = row.cnt;
    }

    return {
      totalNodes: base.nodeCount,
      totalEdges: base.edgeCount,
      nodesByKind: base.nodesByKind,
      edgesByKind: base.edgesByKind,
      confidenceBreakdown,
      layerDistribution,
      crossRepoEdgeCount: base.crossRepoEdgeCount,
      repoCount: base.repoCount,
    };
  }

  // ─── Raw / repos / refs ────────────────────────────────────────────────────

  rawQuery(sql: string, params?: unknown[]): Record<string, unknown>[] {
    const trimmed = sql.trim().toLowerCase();
    const sqlParams = (params ?? []) as (string | number | bigint | null | Uint8Array)[];
    if (trimmed.startsWith('select') || trimmed.startsWith('with') || trimmed.startsWith('pragma')) {
      return this.store.raw.prepare(sql).all(...sqlParams) as Record<string, unknown>[];
    }
    const info = this.store.raw.prepare(sql).run(...sqlParams);
    return [{ changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid) }];
  }

  getDb(): DatabaseSync {
    return this.store.raw;
  }

  getRepo(id: string): McpRepo | null {
    const repo = this.store.getRepo(id);
    return repo ? mapRepo(repo) : null;
  }

  getAllRepos(): McpRepo[] {
    return this.store.listRepos().map(mapRepo);
  }

  getUnresolvedRefs(repo?: string): Array<{
    id: number;
    fromNodeId: string | null;
    repoId: string;
    referenceName: string;
    referenceKind: string | null;
    context: string | null;
    status: string;
  }> {
    return this.store.getPendingRefs(repo).map((r) => ({
      id: r.id ?? 0,
      fromNodeId: r.from_node_id ?? null,
      repoId: r.repo_id,
      referenceName: r.reference_name,
      referenceKind: r.reference_kind ?? null,
      context: r.context ?? null,
      status: r.status ?? 'pending',
    }));
  }

  searchTextInFiles(pattern: string, repo?: string): Array<{
    filePath: string;
    line: number;
    text: string;
    repoId: string;
  }> {
    const files = this.getFiles(repo ? { repo } : undefined);
    const results: Array<{ filePath: string; line: number; text: string; repoId: string }> = [];

    // Escape the pattern for literal matching.
    const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped);

    for (const file of files) {
      const repoRecord = this.getRepo(file.repoId);
      const fullPath = isAbsolute(file.path)
        ? file.path
        : join(repoRecord?.path ?? '', file.path);

      let content: string;
      try {
        content = readFileSync(fullPath, 'utf-8');
      } catch {
        continue;
      }

      const lines = content.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          results.push({
            filePath: file.path,
            line: i + 1,
            text: lines[i].trim(),
            repoId: file.repoId,
          });
        }
      }
    }

    return results;
  }
}
