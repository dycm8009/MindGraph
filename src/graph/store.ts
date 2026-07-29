import { DatabaseSync, StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// ─── Interfaces ────────────────────────────────────────────────────────────────

export interface RepoRecord {
  id: string;
  name: string;
  path: string;
  layer?: string | null;
  group_id?: string | null;
  indexed_at?: string | null;
  file_count?: number;
}

export interface NodeRecord {
  id: string;
  repo_id: string;
  kind: string;
  name: string;
  qualified_name?: string | null;
  file_path: string;
  language: string;
  start_line?: number | null;
  end_line?: number | null;
  start_col?: number | null;
  end_col?: number | null;
  signature?: string | null;
  docstring?: string | null;
  visibility?: string | null;
  is_exported?: number;
  is_virtual?: number;
  is_abstract?: number;
  is_static?: number;
  is_const?: number;
  template_params?: string | null;
  return_type?: string | null;
  parent_id?: string | null;
  sub_layer?: string | null;
}

export interface EdgeRecord {
  id?: number;
  source_id: string;
  target_id: string;
  kind: string;
  file_path?: string | null;
  line?: number | null;
  col?: number | null;
  provenance?: string;
  confidence?: string;
  metadata?: string | null;
}

export interface FileRecord {
  path: string;
  repo_id: string;
  content_hash?: string | null;
  language?: string | null;
  size?: number | null;
  node_count?: number;
  indexed_at?: string | null;
}

export interface UnresolvedRef {
  id?: number;
  from_node_id?: string | null;
  repo_id: string;
  reference_name: string;
  reference_kind?: string | null;
  context?: string | null;
  status?: string;
  resolved_to?: string | null;
  candidates?: string | null;
}

export interface CommunityRecord {
  id: number;
  repo_id?: string | null;
  label: string;
  node_count: number;
  computed_at: string;
}

export interface GraphStats {
  repoCount: number;
  nodeCount: number;
  edgeCount: number;
  fileCount: number;
  unresolvedCount: number;
  communityCount: number;
  nodesByKind: Record<string, number>;
  edgesByKind: Record<string, number>;
  crossRepoEdgeCount: number;
}

// ─── Schema DDL ────────────────────────────────────────────────────────────────

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS repos (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  layer TEXT,
  group_id TEXT,
  indexed_at TEXT,
  file_count INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL REFERENCES repos(id),
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  qualified_name TEXT,
  file_path TEXT NOT NULL,
  language TEXT NOT NULL,
  start_line INTEGER,
  end_line INTEGER,
  start_col INTEGER,
  end_col INTEGER,
  signature TEXT,
  docstring TEXT,
  visibility TEXT,
  is_exported INTEGER DEFAULT 0,
  is_virtual INTEGER DEFAULT 0,
  is_abstract INTEGER DEFAULT 0,
  is_static INTEGER DEFAULT 0,
  is_const INTEGER DEFAULT 0,
  template_params TEXT,
  return_type TEXT,
  parent_id TEXT,
  sub_layer TEXT
);

CREATE TABLE IF NOT EXISTS edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL REFERENCES nodes(id),
  target_id TEXT NOT NULL REFERENCES nodes(id),
  kind TEXT NOT NULL,
  file_path TEXT,
  line INTEGER,
  col INTEGER,
  provenance TEXT DEFAULT 'static',
  confidence TEXT DEFAULT 'EXTRACTED',
  metadata TEXT
);

CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL REFERENCES repos(id),
  content_hash TEXT,
  language TEXT,
  size INTEGER,
  node_count INTEGER DEFAULT 0,
  indexed_at TEXT
);

CREATE TABLE IF NOT EXISTS unresolved_refs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_node_id TEXT REFERENCES nodes(id),
  repo_id TEXT NOT NULL,
  reference_name TEXT NOT NULL,
  reference_kind TEXT,
  context TEXT,
  status TEXT DEFAULT 'pending',
  resolved_to TEXT,
  candidates TEXT
);

CREATE TABLE IF NOT EXISTS communities (
  id INTEGER PRIMARY KEY,
  repo_id TEXT,
  label TEXT,
  node_count INTEGER,
  computed_at TEXT
);

CREATE TABLE IF NOT EXISTS community_members (
  community_id INTEGER REFERENCES communities(id),
  node_id TEXT REFERENCES nodes(id),
  PRIMARY KEY (community_id, node_id)
);

CREATE INDEX IF NOT EXISTS idx_nodes_repo ON nodes(repo_id);
CREATE INDEX IF NOT EXISTS idx_nodes_kind ON nodes(kind);
CREATE INDEX IF NOT EXISTS idx_nodes_name ON nodes(name);
CREATE INDEX IF NOT EXISTS idx_nodes_file ON nodes(file_path);
CREATE INDEX IF NOT EXISTS idx_nodes_parent ON nodes(parent_id);
CREATE INDEX IF NOT EXISTS idx_nodes_qualified ON nodes(qualified_name);
CREATE INDEX IF NOT EXISTS idx_edges_source ON edges(source_id);
CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(target_id);
CREATE INDEX IF NOT EXISTS idx_edges_kind ON edges(kind);
CREATE INDEX IF NOT EXISTS idx_edges_provenance ON edges(provenance);
CREATE INDEX IF NOT EXISTS idx_files_repo ON files(repo_id);
CREATE INDEX IF NOT EXISTS idx_unresolved_repo ON unresolved_refs(repo_id);
CREATE INDEX IF NOT EXISTS idx_unresolved_status ON unresolved_refs(status);
`;

const FTS_SCHEMA_SQL = `
CREATE VIRTUAL TABLE IF NOT EXISTS nodes_fts USING fts5(
  name, qualified_name, signature, docstring,
  content='nodes', content_rowid='rowid'
);

-- Triggers to keep FTS in sync with the nodes table
CREATE TRIGGER IF NOT EXISTS nodes_ai AFTER INSERT ON nodes BEGIN
  INSERT INTO nodes_fts(rowid, name, qualified_name, signature, docstring)
  VALUES (new.rowid, new.name, new.qualified_name, new.signature, new.docstring);
END;

CREATE TRIGGER IF NOT EXISTS nodes_ad AFTER DELETE ON nodes BEGIN
  INSERT INTO nodes_fts(nodes_fts, rowid, name, qualified_name, signature, docstring)
  VALUES ('delete', old.rowid, old.name, old.qualified_name, old.signature, old.docstring);
END;

CREATE TRIGGER IF NOT EXISTS nodes_au AFTER UPDATE ON nodes BEGIN
  INSERT INTO nodes_fts(nodes_fts, rowid, name, qualified_name, signature, docstring)
  VALUES ('delete', old.rowid, old.name, old.qualified_name, old.signature, old.docstring);
  INSERT INTO nodes_fts(rowid, name, qualified_name, signature, docstring)
  VALUES (new.rowid, new.name, new.qualified_name, new.signature, new.docstring);
END;
`;

// ─── GraphStore ────────────────────────────────────────────────────────────────

export class GraphStore {
  private db: DatabaseSync;
  private stmts: PreparedStatements;

  constructor(dbPath: string) {
    // Ensure parent directory exists
    mkdirSync(dirname(dbPath), { recursive: true });

    this.db = new DatabaseSync(dbPath);

    // Performance pragmas
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA cache_size = -64000'); // 64MB cache

    // Create schema before preparing statements
    this.db.exec(SCHEMA_SQL);
    this.db.exec(FTS_SCHEMA_SQL);

    this.stmts = this.prepareStatements();
  }

  // ─── Schema ────────────────────────────────────────────────────────────────

  initialize(): void {
    this.db.exec(SCHEMA_SQL);
    this.db.exec(FTS_SCHEMA_SQL);
  }

  // ─── Repos ─────────────────────────────────────────────────────────────────

  addRepo(repo: RepoRecord): void {
    this.stmts.insertRepo.run(
      repo.id,
      repo.name,
      repo.path,
      repo.layer ?? null,
      repo.group_id ?? null,
      repo.indexed_at ?? null,
      repo.file_count ?? 0,
    );
  }

  getRepo(id: string): RepoRecord | undefined {
    return this.stmts.getRepo.get(id) as RepoRecord | undefined;
  }

  listRepos(groupId?: string): RepoRecord[] {
    if (groupId) {
      return this.stmts.listReposByGroup.all(groupId) as unknown as RepoRecord[];
    }
    return this.stmts.listRepos.all() as unknown as RepoRecord[];
  }

  removeRepo(id: string): void {
    this.transaction(() => {
      this.stmts.deleteEdgesByRepo.run(id);
      this.stmts.deleteNodesByRepo.run(id);
      this.stmts.deleteFilesByRepo.run(id);
      this.stmts.deleteUnresolvedByRepo.run(id);
      this.stmts.deleteRepo.run(id);
    });
  }

  updateRepoStats(id: string, fileCount: number): void {
    this.stmts.updateRepoStats.run(fileCount, new Date().toISOString(), id);
  }

  // ─── Nodes ─────────────────────────────────────────────────────────────────

  insertNodes(nodes: NodeRecord[]): void {
    if (nodes.length === 0) return;

    this.transaction(() => {
      for (const node of nodes) {
        this.stmts.insertNode.run(
          node.id,
          node.repo_id,
          node.kind,
          node.name,
          node.qualified_name ?? null,
          node.file_path,
          node.language,
          node.start_line ?? null,
          node.end_line ?? null,
          node.start_col ?? null,
          node.end_col ?? null,
          node.signature ?? null,
          node.docstring ?? null,
          node.visibility ?? null,
          node.is_exported ?? 0,
          node.is_virtual ?? 0,
          node.is_abstract ?? 0,
          node.is_static ?? 0,
          node.is_const ?? 0,
          node.template_params ?? null,
          node.return_type ?? null,
          node.parent_id ?? null,
          node.sub_layer ?? null,
        );
      }
    });
  }

  getNode(id: string): NodeRecord | undefined {
    return this.stmts.getNode.get(id) as NodeRecord | undefined;
  }

  getNodeByName(name: string, repoId?: string): NodeRecord[] {
    if (repoId) {
      return this.stmts.getNodeByNameAndRepo.all(name, repoId) as unknown as NodeRecord[];
    }
    return this.stmts.getNodeByName.all(name) as unknown as NodeRecord[];
  }

  getNodeByQualifiedName(qname: string): NodeRecord | undefined {
    return this.stmts.getNodeByQualifiedName.get(qname) as NodeRecord | undefined;
  }

  getNodesByFile(filePath: string): NodeRecord[] {
    return this.stmts.getNodesByFile.all(filePath) as unknown as NodeRecord[];
  }

  searchNodes(query: string, kind?: string, limit: number = 10, repoId?: string): NodeRecord[] {
    // Sanitize query for FTS5: escape special characters and add prefix matching
    const sanitized = query.replace(/['"*()^~{}[\]:]/g, ' ').trim();
    if (!sanitized) return [];

    const ftsQuery = sanitized.split(/\s+/).map(term => `"${term}"*`).join(' ');

    try {
      // Try FTS5 search first
      let results: NodeRecord[];

      if (kind && repoId) {
        results = this.stmts.searchFtsKindRepo.all(ftsQuery, kind, repoId, limit) as unknown as NodeRecord[];
      } else if (kind) {
        results = this.stmts.searchFtsKind.all(ftsQuery, kind, limit) as unknown as NodeRecord[];
      } else if (repoId) {
        results = this.stmts.searchFtsRepo.all(ftsQuery, repoId, limit) as unknown as NodeRecord[];
      } else {
        results = this.stmts.searchFts.all(ftsQuery, limit) as unknown as NodeRecord[];
      }

      if (results.length > 0) return results;
    } catch {
      // FTS5 can throw on malformed queries; fall through to LIKE
    }

    // LIKE fallback — pattern must be passed once per LIKE ? clause
    const likePattern = `%${sanitized}%`;

    if (kind && repoId) {
      return this.stmts.searchLikeKindRepo.all(likePattern, likePattern, likePattern, kind, repoId, limit) as unknown as NodeRecord[];
    } else if (kind) {
      return this.stmts.searchLikeKind.all(likePattern, likePattern, likePattern, kind, limit) as unknown as NodeRecord[];
    } else if (repoId) {
      return this.stmts.searchLikeRepo.all(likePattern, likePattern, likePattern, repoId, limit) as unknown as NodeRecord[];
    }
    return this.stmts.searchLike.all(likePattern, likePattern, likePattern, limit) as unknown as NodeRecord[];
  }

  deleteNodesByRepo(repoId: string): void {
    this.stmts.deleteNodesByRepo.run(repoId);
  }

  // ─── Edges ─────────────────────────────────────────────────────────────────

  insertEdges(edges: EdgeRecord[]): void {
    if (edges.length === 0) return;

    this.transaction(() => {
      for (const edge of edges) {
        this.stmts.insertEdge.run(
          edge.source_id,
          edge.target_id,
          edge.kind,
          edge.file_path ?? null,
          edge.line ?? null,
          edge.col ?? null,
          edge.provenance ?? 'static',
          edge.confidence ?? 'EXTRACTED',
          edge.metadata ?? null,
        );
      }
    });
  }

  getEdgesFrom(nodeId: string, kind?: string): EdgeRecord[] {
    if (kind) {
      return this.stmts.getEdgesFromKind.all(nodeId, kind) as unknown as EdgeRecord[];
    }
    return this.stmts.getEdgesFrom.all(nodeId) as unknown as EdgeRecord[];
  }

  getEdgesTo(nodeId: string, kind?: string): EdgeRecord[] {
    if (kind) {
      return this.stmts.getEdgesToKind.all(nodeId, kind) as unknown as EdgeRecord[];
    }
    return this.stmts.getEdgesTo.all(nodeId) as unknown as EdgeRecord[];
  }

  getCrossRepoEdges(repoId?: string): EdgeRecord[] {
    if (repoId) {
      return this.stmts.getCrossRepoEdgesByRepo.all(repoId) as unknown as EdgeRecord[];
    }
    return this.stmts.getCrossRepoEdges.all() as unknown as EdgeRecord[];
  }

  deleteEdgesByRepo(repoId: string): void {
    this.stmts.deleteEdgesByRepo.run(repoId);
  }

  countEdges(kind?: string): number {
    if (kind) {
      const row = this.stmts.countEdgesByKind.get(kind) as { cnt: number };
      return row?.cnt ?? 0;
    }
    const row = this.stmts.countEdges.get() as { cnt: number };
    return row?.cnt ?? 0;
  }

  // ─── Files ─────────────────────────────────────────────────────────────────

  upsertFile(file: FileRecord): void {
    this.stmts.upsertFile.run(
      file.path,
      file.repo_id,
      file.content_hash ?? null,
      file.language ?? null,
      file.size ?? null,
      file.node_count ?? 0,
      file.indexed_at ?? new Date().toISOString(),
    );
  }

  getFile(path: string): FileRecord | undefined {
    return this.stmts.getFile.get(path) as FileRecord | undefined;
  }

  getFilesByRepo(repoId: string): FileRecord[] {
    return this.stmts.getFilesByRepo.all(repoId) as unknown as FileRecord[];
  }

  deleteFilesByRepo(repoId: string): void {
    this.stmts.deleteFilesByRepo.run(repoId);
  }

  // ─── Unresolved Refs ───────────────────────────────────────────────────────

  insertUnresolvedRefs(refs: UnresolvedRef[]): void {
    if (refs.length === 0) return;

    this.transaction(() => {
      for (const ref of refs) {
        this.stmts.insertUnresolvedRef.run(
          ref.from_node_id ?? null,
          ref.repo_id,
          ref.reference_name,
          ref.reference_kind ?? null,
          ref.context ?? null,
          ref.status ?? 'pending',
          ref.resolved_to ?? null,
          ref.candidates ?? null,
        );
      }
    });
  }

  getPendingRefs(repoId?: string): UnresolvedRef[] {
    if (repoId) {
      return this.stmts.getPendingRefsByRepo.all(repoId) as unknown as UnresolvedRef[];
    }
    return this.stmts.getPendingRefs.all() as unknown as UnresolvedRef[];
  }

  markRefResolved(id: number, resolvedTo: string): void {
    this.stmts.markRefResolved.run(resolvedTo, id);
  }

  markRefFailed(id: number): void {
    this.stmts.markRefFailed.run(id);
  }

  deleteUnresolvedByRepo(repoId: string): void {
    this.stmts.deleteUnresolvedByRepo.run(repoId);
  }

  // ─── Communities ───────────────────────────────────────────────────────────

  saveCommunities(
    communities: { id: number; label: string; nodeIds: string[]; repoId?: string }[],
  ): void {
    this.transaction(() => {
      // Clear existing communities for affected repos
      const repoIds = new Set(communities.map(c => c.repoId).filter((x): x is string => Boolean(x)));
      if (repoIds.size > 0) {
        for (const rid of repoIds) {
          this.stmts.deleteCommunityMembersByRepo.run(rid);
          this.stmts.deleteCommunitiesByRepo.run(rid);
        }
      } else {
        // Global communities: clear all
        this.db.exec('DELETE FROM community_members');
        this.db.exec('DELETE FROM communities');
      }

      const now = new Date().toISOString();
      for (const community of communities) {
        this.stmts.insertCommunity.run(
          community.id,
          community.repoId ?? null,
          community.label,
          community.nodeIds.length,
          now,
        );
        for (const nodeId of community.nodeIds) {
          this.stmts.insertCommunityMember.run(community.id, nodeId);
        }
      }
    });
  }

  getCommunities(repoId?: string): CommunityRecord[] {
    if (repoId) {
      return this.stmts.getCommunitiesByRepo.all(repoId) as unknown as CommunityRecord[];
    }
    return this.stmts.getCommunities.all() as unknown as CommunityRecord[];
  }

  getCommunityMembers(communityId: number): string[] {
    const rows = this.stmts.getCommunityMembers.all(communityId) as { node_id: string }[];
    return rows.map(r => r.node_id);
  }

  // ─── Stats ─────────────────────────────────────────────────────────────────

  getStats(repoId?: string): GraphStats {
    const filter = repoId ? 'WHERE repo_id = ?' : '';
    const params = repoId ? [repoId] : [];

    const repoCount = repoId
      ? 1
      : (this.db.prepare('SELECT COUNT(*) as cnt FROM repos').get() as { cnt: number }).cnt;

    const nodeCount = (
      this.db.prepare(`SELECT COUNT(*) as cnt FROM nodes ${filter}`).get(...params) as { cnt: number }
    ).cnt;

    const fileCount = (
      this.db.prepare(`SELECT COUNT(*) as cnt FROM files ${filter}`).get(...params) as { cnt: number }
    ).cnt;

    const unresolvedWhere = repoId
      ? "WHERE repo_id = ? AND status = 'pending'"
      : "WHERE status = 'pending'";
    const unresolvedCount = (
      this.db
        .prepare(`SELECT COUNT(*) as cnt FROM unresolved_refs ${unresolvedWhere}`)
        .get(...params) as { cnt: number }
    ).cnt;

    // Edge count needs a join to filter by repo
    let edgeCount: number;
    if (repoId) {
      edgeCount = (
        this.db
          .prepare(
            `SELECT COUNT(*) as cnt FROM edges e
             JOIN nodes n ON e.source_id = n.id
             WHERE n.repo_id = ?`,
          )
          .get(repoId) as { cnt: number }
      ).cnt;
    } else {
      edgeCount = (this.db.prepare('SELECT COUNT(*) as cnt FROM edges').get() as { cnt: number }).cnt;
    }

    // Nodes by kind
    const nodesByKindRows = this.db
      .prepare(`SELECT kind, COUNT(*) as cnt FROM nodes ${filter} GROUP BY kind`)
      .all(...params) as { kind: string; cnt: number }[];
    const nodesByKind: Record<string, number> = {};
    for (const row of nodesByKindRows) {
      nodesByKind[row.kind] = row.cnt;
    }

    // Edges by kind
    let edgesByKindRows: { kind: string; cnt: number }[];
    if (repoId) {
      edgesByKindRows = this.db
        .prepare(
          `SELECT e.kind, COUNT(*) as cnt FROM edges e
           JOIN nodes n ON e.source_id = n.id
           WHERE n.repo_id = ?
           GROUP BY e.kind`,
        )
        .all(repoId) as { kind: string; cnt: number }[];
    } else {
      edgesByKindRows = this.db
        .prepare('SELECT kind, COUNT(*) as cnt FROM edges GROUP BY kind')
        .all() as { kind: string; cnt: number }[];
    }
    const edgesByKind: Record<string, number> = {};
    for (const row of edgesByKindRows) {
      edgesByKind[row.kind] = row.cnt;
    }

    // Cross-repo edges
    let crossRepoEdgeCount: number;
    if (repoId) {
      crossRepoEdgeCount = (
        this.db
          .prepare(
            `SELECT COUNT(*) as cnt FROM edges
             WHERE provenance = 'cross-repo'
             AND (source_id IN (SELECT id FROM nodes WHERE repo_id = ?)
                  OR target_id IN (SELECT id FROM nodes WHERE repo_id = ?))`,
          )
          .get(repoId, repoId) as { cnt: number }
      ).cnt;
    } else {
      crossRepoEdgeCount = (
        this.db
          .prepare("SELECT COUNT(*) as cnt FROM edges WHERE provenance = 'cross-repo'")
          .get() as { cnt: number }
      ).cnt;
    }

    // Community count
    const communityFilter = repoId ? 'WHERE repo_id = ?' : '';
    const communityParams = repoId ? [repoId] : [];
    const communityCount = (
      this.db
        .prepare(`SELECT COUNT(*) as cnt FROM communities ${communityFilter}`)
        .get(...communityParams) as { cnt: number }
    ).cnt;

    return {
      repoCount,
      nodeCount,
      edgeCount,
      fileCount,
      unresolvedCount,
      communityCount,
      nodesByKind,
      edgesByKind,
      crossRepoEdgeCount,
    };
  }

  // ─── Utility ───────────────────────────────────────────────────────────────

  close(): void {
    this.db.close();
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** Expose the underlying database for advanced queries (e.g., cypher tool). */
  get raw(): DatabaseSync {
    return this.db;
  }

  // ─── Prepared Statements ───────────────────────────────────────────────────

  private prepareStatements(): PreparedStatements {
    const db = this.db;

    return {
      // Repos
      insertRepo: db.prepare(`
        INSERT OR REPLACE INTO repos (id, name, path, layer, group_id, indexed_at, file_count)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `),
      getRepo: db.prepare('SELECT * FROM repos WHERE id = ?'),
      listRepos: db.prepare('SELECT * FROM repos ORDER BY name'),
      listReposByGroup: db.prepare('SELECT * FROM repos WHERE group_id = ? ORDER BY name'),
      deleteRepo: db.prepare('DELETE FROM repos WHERE id = ?'),
      updateRepoStats: db.prepare('UPDATE repos SET file_count = ?, indexed_at = ? WHERE id = ?'),

      // Nodes
      insertNode: db.prepare(`
        INSERT OR REPLACE INTO nodes (
          id, repo_id, kind, name, qualified_name, file_path, language,
          start_line, end_line, start_col, end_col,
          signature, docstring, visibility,
          is_exported, is_virtual, is_abstract, is_static, is_const,
          template_params, return_type, parent_id, sub_layer
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      getNode: db.prepare('SELECT * FROM nodes WHERE id = ?'),
      getNodeByName: db.prepare('SELECT * FROM nodes WHERE name = ?'),
      getNodeByNameAndRepo: db.prepare('SELECT * FROM nodes WHERE name = ? AND repo_id = ?'),
      getNodeByQualifiedName: db.prepare('SELECT * FROM nodes WHERE qualified_name = ? LIMIT 1'),
      getNodesByFile: db.prepare('SELECT * FROM nodes WHERE file_path = ? ORDER BY start_line'),
      deleteNodesByRepo: db.prepare('DELETE FROM nodes WHERE repo_id = ?'),

      // FTS search
      searchFts: db.prepare(`
        SELECT n.* FROM nodes_fts fts
        JOIN nodes n ON n.rowid = fts.rowid
        WHERE nodes_fts MATCH ?
        ORDER BY rank
        LIMIT ?
      `),
      searchFtsKind: db.prepare(`
        SELECT n.* FROM nodes_fts fts
        JOIN nodes n ON n.rowid = fts.rowid
        WHERE nodes_fts MATCH ? AND n.kind = ?
        ORDER BY rank
        LIMIT ?
      `),
      searchFtsRepo: db.prepare(`
        SELECT n.* FROM nodes_fts fts
        JOIN nodes n ON n.rowid = fts.rowid
        WHERE nodes_fts MATCH ? AND n.repo_id = ?
        ORDER BY rank
        LIMIT ?
      `),
      searchFtsKindRepo: db.prepare(`
        SELECT n.* FROM nodes_fts fts
        JOIN nodes n ON n.rowid = fts.rowid
        WHERE nodes_fts MATCH ? AND n.kind = ? AND n.repo_id = ?
        ORDER BY rank
        LIMIT ?
      `),

      // LIKE fallback
      searchLike: db.prepare(`
        SELECT * FROM nodes
        WHERE name LIKE ? OR qualified_name LIKE ? OR signature LIKE ?
        LIMIT ?
      `),
      searchLikeKind: db.prepare(`
        SELECT * FROM nodes
        WHERE (name LIKE ? OR qualified_name LIKE ? OR signature LIKE ?) AND kind = ?
        LIMIT ?
      `),
      searchLikeRepo: db.prepare(`
        SELECT * FROM nodes
        WHERE (name LIKE ? OR qualified_name LIKE ? OR signature LIKE ?) AND repo_id = ?
        LIMIT ?
      `),
      searchLikeKindRepo: db.prepare(`
        SELECT * FROM nodes
        WHERE (name LIKE ? OR qualified_name LIKE ? OR signature LIKE ?) AND kind = ? AND repo_id = ?
        LIMIT ?
      `),

      // Edges
      insertEdge: db.prepare(`
        INSERT INTO edges (source_id, target_id, kind, file_path, line, col, provenance, confidence, metadata)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `),
      getEdgesFrom: db.prepare('SELECT * FROM edges WHERE source_id = ?'),
      getEdgesFromKind: db.prepare('SELECT * FROM edges WHERE source_id = ? AND kind = ?'),
      getEdgesTo: db.prepare('SELECT * FROM edges WHERE target_id = ?'),
      getEdgesToKind: db.prepare('SELECT * FROM edges WHERE target_id = ? AND kind = ?'),
      getCrossRepoEdges: db.prepare("SELECT * FROM edges WHERE provenance = 'cross-repo'"),
      getCrossRepoEdgesByRepo: db.prepare(`
        SELECT e.* FROM edges e
        JOIN nodes n ON e.source_id = n.id
        WHERE e.provenance = 'cross-repo' AND n.repo_id = ?
      `),
      deleteEdgesByRepo: db.prepare(`
        DELETE FROM edges WHERE source_id IN (SELECT id FROM nodes WHERE repo_id = ?)
      `),
      countEdges: db.prepare('SELECT COUNT(*) as cnt FROM edges'),
      countEdgesByKind: db.prepare('SELECT COUNT(*) as cnt FROM edges WHERE kind = ?'),

      // Files
      upsertFile: db.prepare(`
        INSERT INTO files (path, repo_id, content_hash, language, size, node_count, indexed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(path) DO UPDATE SET
          repo_id = excluded.repo_id,
          content_hash = excluded.content_hash,
          language = excluded.language,
          size = excluded.size,
          node_count = excluded.node_count,
          indexed_at = excluded.indexed_at
      `),
      getFile: db.prepare('SELECT * FROM files WHERE path = ?'),
      getFilesByRepo: db.prepare('SELECT * FROM files WHERE repo_id = ? ORDER BY path'),
      deleteFilesByRepo: db.prepare('DELETE FROM files WHERE repo_id = ?'),

      // Unresolved refs
      insertUnresolvedRef: db.prepare(`
        INSERT INTO unresolved_refs (from_node_id, repo_id, reference_name, reference_kind, context, status, resolved_to, candidates)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `),
      getPendingRefs: db.prepare("SELECT * FROM unresolved_refs WHERE status = 'pending'"),
      getPendingRefsByRepo: db.prepare(
        "SELECT * FROM unresolved_refs WHERE status = 'pending' AND repo_id = ?",
      ),
      markRefResolved: db.prepare(
        "UPDATE unresolved_refs SET status = 'resolved', resolved_to = ? WHERE id = ?",
      ),
      markRefFailed: db.prepare("UPDATE unresolved_refs SET status = 'failed' WHERE id = ?"),
      deleteUnresolvedByRepo: db.prepare('DELETE FROM unresolved_refs WHERE repo_id = ?'),

      // Communities
      insertCommunity: db.prepare(`
        INSERT OR REPLACE INTO communities (id, repo_id, label, node_count, computed_at)
        VALUES (?, ?, ?, ?, ?)
      `),
      insertCommunityMember: db.prepare(`
        INSERT OR IGNORE INTO community_members (community_id, node_id) VALUES (?, ?)
      `),
      getCommunities: db.prepare('SELECT * FROM communities ORDER BY id'),
      getCommunitiesByRepo: db.prepare('SELECT * FROM communities WHERE repo_id = ? ORDER BY id'),
      getCommunityMembers: db.prepare('SELECT node_id FROM community_members WHERE community_id = ?'),
      deleteCommunitiesByRepo: db.prepare('DELETE FROM communities WHERE repo_id = ?'),
      deleteCommunityMembersByRepo: db.prepare(`
        DELETE FROM community_members
        WHERE community_id IN (SELECT id FROM communities WHERE repo_id = ?)
      `),
    };
  }
}

// ─── Prepared Statement Types ──────────────────────────────────────────────────

interface PreparedStatements {
  // Repos
  insertRepo: StatementSync;
  getRepo: StatementSync;
  listRepos: StatementSync;
  listReposByGroup: StatementSync;
  deleteRepo: StatementSync;
  updateRepoStats: StatementSync;

  // Nodes
  insertNode: StatementSync;
  getNode: StatementSync;
  getNodeByName: StatementSync;
  getNodeByNameAndRepo: StatementSync;
  getNodeByQualifiedName: StatementSync;
  getNodesByFile: StatementSync;
  deleteNodesByRepo: StatementSync;

  // FTS search
  searchFts: StatementSync;
  searchFtsKind: StatementSync;
  searchFtsRepo: StatementSync;
  searchFtsKindRepo: StatementSync;

  // LIKE fallback
  searchLike: StatementSync;
  searchLikeKind: StatementSync;
  searchLikeRepo: StatementSync;
  searchLikeKindRepo: StatementSync;

  // Edges
  insertEdge: StatementSync;
  getEdgesFrom: StatementSync;
  getEdgesFromKind: StatementSync;
  getEdgesTo: StatementSync;
  getEdgesToKind: StatementSync;
  getCrossRepoEdges: StatementSync;
  getCrossRepoEdgesByRepo: StatementSync;
  deleteEdgesByRepo: StatementSync;
  countEdges: StatementSync;
  countEdgesByKind: StatementSync;

  // Files
  upsertFile: StatementSync;
  getFile: StatementSync;
  getFilesByRepo: StatementSync;
  deleteFilesByRepo: StatementSync;

  // Unresolved refs
  insertUnresolvedRef: StatementSync;
  getPendingRefs: StatementSync;
  getPendingRefsByRepo: StatementSync;
  markRefResolved: StatementSync;
  markRefFailed: StatementSync;
  deleteUnresolvedByRepo: StatementSync;

  // Communities
  insertCommunity: StatementSync;
  insertCommunityMember: StatementSync;
  getCommunities: StatementSync;
  getCommunitiesByRepo: StatementSync;
  getCommunityMembers: StatementSync;
  deleteCommunitiesByRepo: StatementSync;
  deleteCommunityMembersByRepo: StatementSync;
}
