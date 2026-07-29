import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { registerExploreTool } from './tools/explore.js';
import { registerSearchTool } from './tools/search.js';
import { registerNodeTool } from './tools/node.js';
import { registerCallersTool } from './tools/callers.js';
import { registerCalleesTool } from './tools/callees.js';
import { registerImpactTool } from './tools/impact.js';
import { registerFilesTool } from './tools/files.js';
import { registerStatusTool } from './tools/status.js';
import { registerTraceTool } from './tools/trace.js';
import { registerDetectChangesTool } from './tools/detect-changes.js';
import { registerRenameTool } from './tools/rename.js';
import { registerRouteMapTool } from './tools/route-map.js';
import { registerCypherTool } from './tools/cypher.js';
import { registerCommunitiesTool } from './tools/communities.js';
import { registerGodNodesTool } from './tools/god-nodes.js';
import { registerShortestPathTool } from './tools/shortest-path.js';
import { registerGraphStatsTool } from './tools/graph-stats.js';
import { registerNeighborsTool } from './tools/neighbors.js';
import { registerGroupListTool } from './tools/group-list.js';
import { registerGroupSyncTool } from './tools/group-sync.js';
import { registerRepoAddTool } from './tools/repo-add.js';
import { registerRepoRemoveTool } from './tools/repo-remove.js';

// ---------------------------------------------------------------------------
// Context interfaces — the MCP layer depends on these abstractions.
// Concrete implementations live in ../graph/store and ../group/manager.
// ---------------------------------------------------------------------------

/** A symbol node row from the `nodes` table. */
export interface NodeRecord {
  id: string;
  repoId: string;
  kind: string;
  name: string;
  qualifiedName: string | null;
  filePath: string;
  language: string;
  startLine: number | null;
  endLine: number | null;
  startCol: number | null;
  endCol: number | null;
  signature: string | null;
  docstring: string | null;
  visibility: string | null;
  isExported: boolean;
  isVirtual: boolean;
  isAbstract: boolean;
  isStatic: boolean;
  isConst: boolean;
  templateParams: string | null;
  returnType: string | null;
  parentId: string | null;
  subLayer: string | null;
}

/** An edge row from the `edges` table. */
export interface EdgeRecord {
  id: number;
  sourceId: string;
  targetId: string;
  kind: string;
  filePath: string | null;
  line: number | null;
  col: number | null;
  provenance: string;
  confidence: string;
  metadata: string | null;
}

/** A file row from the `files` table. */
export interface FileRecord {
  path: string;
  repoId: string;
  contentHash: string | null;
  language: string | null;
  size: number | null;
  nodeCount: number;
  indexedAt: string | null;
}

/** A repo row from the `repos` table. */
export interface RepoRecord {
  id: string;
  name: string;
  path: string;
  layer: string | null;
  groupId: string | null;
  indexedAt: string | null;
  fileCount: number;
}

/** Status information for a single repo. */
export interface RepoStatus {
  repo: RepoRecord;
  nodeCount: number;
  edgeCount: number;
  unresolvedCount: number;
  fileCount: number;
}

/** Result of a graph statistics query. */
export interface GraphStats {
  totalNodes: number;
  totalEdges: number;
  nodesByKind: Record<string, number>;
  edgesByKind: Record<string, number>;
  confidenceBreakdown: Record<string, number>;
  layerDistribution: Record<string, number>;
  crossRepoEdgeCount: number;
  repoCount: number;
}

/**
 * The GraphStore abstraction — implemented by ../graph/store.
 * Provides all read/write access to the SQLite database.
 */
export interface GraphStore {
  /** Full-text search over nodes. */
  searchNodes(query: string, kind?: string, limit?: number, repo?: string): NodeRecord[];

  /** Find nodes matching a name (exact or LIKE). */
  findNodesByName(name: string, repo?: string): NodeRecord[];

  /** Get a single node by id. */
  getNodeById(id: string): NodeRecord | null;

  /** Get node by symbol name, optionally disambiguated by file/line. */
  resolveSymbol(symbol: string, file?: string, line?: number): NodeRecord | null;

  /** Get all nodes in a file. */
  getNodesByFile(filePath: string, repo?: string): NodeRecord[];

  /** Get edges where the given node is the target (incoming edges = callers). */
  getIncomingEdges(nodeId: string, kinds?: string[]): EdgeRecord[];

  /** Get edges where the given node is the source (outgoing edges = callees). */
  getOutgoingEdges(nodeId: string, kinds?: string[]): EdgeRecord[];

  /** Get all edges, optionally filtered. */
  getEdges(filter?: { sourceId?: string; targetId?: string; kind?: string; repo?: string }): EdgeRecord[];

  /** Get all nodes, optionally filtered by repo. */
  getAllNodes(repo?: string): NodeRecord[];

  /** List files, optionally filtered. */
  getFiles(filter?: { path?: string; pattern?: string; repo?: string }): FileRecord[];

  /** Get status info for repos. */
  getStatus(repo?: string): RepoStatus[];

  /** Get aggregate graph statistics. */
  getGraphStats(repo?: string): GraphStats;

  /** Run a raw SQL query (for cypher tool). */
  rawQuery(sql: string, params?: unknown[]): Record<string, unknown>[];

  /** Get the underlying db instance (for advanced queries). */
  getDb(): import('node:sqlite').DatabaseSync;

  /** Get repo record by id. */
  getRepo(id: string): RepoRecord | null;

  /** Get all repos. */
  getAllRepos(): RepoRecord[];

  /** Get unresolved references for a repo. */
  getUnresolvedRefs(repo?: string): Array<{
    id: number;
    fromNodeId: string | null;
    repoId: string;
    referenceName: string;
    referenceKind: string | null;
    context: string | null;
    status: string;
  }>;

  /** Search file contents for a pattern (for rename). */
  searchTextInFiles(pattern: string, repo?: string): Array<{
    filePath: string;
    line: number;
    text: string;
    repoId: string;
  }>;
}

/**
 * The GroupManager abstraction — implemented by ../group/manager.
 * Manages multi-repo group configuration and sync operations.
 */
export interface GroupManager {
  /** List all configured groups with their repos. */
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
  }>;

  /** Sync (re-index + re-resolve cross-repo edges) a group. */
  syncGroup(group: string, full?: boolean): Promise<{
    reposProcessed: number;
    edgesCreated: number;
    edgesRemoved: number;
    errors: string[];
    durationMs: number;
  }>;

  /** Add a repo to a group. */
  addRepo(group: string, path: string, layer?: string, id?: string): Promise<{
    repoId: string;
    fileCount: number;
    nodeCount: number;
    edgeCount: number;
  }>;

  /** Remove a repo from a group. */
  removeRepo(group: string, repoId: string): Promise<{
    removedNodes: number;
    removedEdges: number;
    removedFiles: number;
  }>;
}

/** The context passed to all MCP tool handlers. */
export interface MindGraphContext {
  store: GraphStore;
  groupManager: GroupManager;
}

// ---------------------------------------------------------------------------
// Server creation
// ---------------------------------------------------------------------------

export function createServer(ctx: MindGraphContext): McpServer {
  const server = new McpServer({
    name: 'mindgraph',
    version: '0.1.0',
  });

  // Core tools (CodeGraph)
  registerExploreTool(server, ctx);
  registerSearchTool(server, ctx);
  registerNodeTool(server, ctx);
  registerCallersTool(server, ctx);
  registerCalleesTool(server, ctx);
  registerImpactTool(server, ctx);
  registerFilesTool(server, ctx);
  registerStatusTool(server, ctx);

  // Advanced tools (GitNexus)
  registerTraceTool(server, ctx);
  registerDetectChangesTool(server, ctx);
  registerRenameTool(server, ctx);
  registerRouteMapTool(server, ctx);
  registerCypherTool(server, ctx);

  // Graph intelligence tools (Graphify)
  registerCommunitiesTool(server, ctx);
  registerGodNodesTool(server, ctx);
  registerShortestPathTool(server, ctx);
  registerGraphStatsTool(server, ctx);
  registerNeighborsTool(server, ctx);

  // Multi-repo management tools
  registerGroupListTool(server, ctx);
  registerGroupSyncTool(server, ctx);
  registerRepoAddTool(server, ctx);
  registerRepoRemoveTool(server, ctx);

  return server;
}

export async function startServer(ctx: MindGraphContext): Promise<void> {
  const server = createServer(ctx);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
