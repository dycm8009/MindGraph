# MindGraph — Product Specification

> Version: 1.0.0  
> Status: Draft  
> Date: 2026-07-28

## 1. Overview

MindGraph is a local-first, multi-repository code knowledge graph engine that exposes structural code intelligence to AI agents via the Model Context Protocol (MCP). It combines the core capabilities of CodeGraph (symbol graph + impact analysis), GitNexus (trace, route mapping, change detection, cross-repo groups), and Graphify (community detection, god nodes, shortest path, edge confidence) into a unified tool with first-class support for merging arbitrarily many repositories into a single queryable graph.

### 1.1 Design Goals

- **Multi-repo native**: Index and merge N repositories (N is unbounded) into one unified graph with cross-repo edge resolution.
- **MCP-first**: Every query capability is exposed as an MCP tool with well-defined schemas.
- **Local & private**: All computation and storage is local. No network calls for indexing or querying.
- **Language-aware**: Full C/C++ support (primary test target), plus TypeScript, Python, Rust, Go, Java.
- **Correct**: Every MCP tool must return verifiably correct results against real-world C++ project hierarchies.
- **Spec-driven**: Development proceeds by refining this spec, implementing against it, and verifying conformance.

### 1.2 Non-Goals (v1)

- Runtime dynamic dispatch resolution
- Reflection / metaprogramming tracing
- GUI / web visualization (CLI + MCP only)
- Cloud synchronization

---

## 2. Multi-Repository Merging

### 2.1 Requirements

| ID | Requirement |
|----|-------------|
| MR-1 | Support indexing N repositories (N ≥ 1, unbounded) into a single unified graph |
| MR-2 | Each repo retains its identity (repo_id, repo_name, root_path) |
| MR-3 | Cross-repo dependency resolution: if repo A `#include`s a header from repo B, create a cross-repo `imports` edge |
| MR-4 | Support layered architecture annotation: repos can be tagged with a `layer` (e.g., "ui", "business", "engine", "sdk") |
| MR-5 | Support intra-repo sub-layer annotation for monorepo-style directories |
| MR-6 | Provide a `group_config.json` for declaring repo groups, layers, and include-path mappings |
| MR-7 | Incremental re-index: changing one repo only re-indexes that repo + re-resolves cross-repo edges |
| MR-8 | Handle circular dependencies between repos gracefully (detect + report, don't infinite loop) |

### 2.2 Group Configuration Schema

```json
{
  "name": "av-editor",
  "repos": [
    {
      "id": "ui-layer",
      "path": "/path/to/ui-repo",
      "layer": "ui",
      "include_paths": ["src/", "include/"]
    },
    {
      "id": "engine-core",
      "path": "/path/to/engine-core",
      "layer": "engine",
      "sub_layers": ["logic", "render", "service", "base", "gpu"],
      "include_paths": ["include/", "src/"]
    }
  ],
  "cross_repo_includes": [
    {
      "from": "ui-layer",
      "to": "engine-core",
      "mapping": { "engine/": "/path/to/engine-core/include/" }
    }
  ]
}
```

### 2.3 Cross-Repo Resolution Algorithm

1. Build per-repo symbol tables (nodes + intra-repo edges).
2. Collect all unresolved references (includes, calls to external symbols).
3. For each unresolved ref, consult `cross_repo_includes` mappings to locate target repo.
4. Match by qualified name, header path, or namespace.
5. Create cross-repo edge with `provenance: "cross-repo"` and `confidence: EXTRACTED | INFERRED`.
6. Detect cycles via DFS on repo-level dependency graph; report but continue.

---

## 3. MCP Tool Specification

All tools are read-only, idempotent, and non-destructive.

### 3.1 Core Tools (from CodeGraph)

#### `mindgraph_explore`
Primary semantic exploration tool.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| query | string | yes | — | Natural language or symbol query |
| maxFiles | number | no | 12 | Max files in response |
| repo | string | no | all | Filter to specific repo |
| layer | string | no | all | Filter to specific layer |

**Returns**: Structured markdown with relevant symbols, call paths, code excerpts, cross-repo relationships.

#### `mindgraph_search`
Quick symbol search.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| query | string | yes | — | Symbol name or pattern |
| kind | enum | no | all | function/method/class/interface/type/variable/namespace/enum |
| limit | number | no | 10 | Max results |
| repo | string | no | all | Filter to repo |

**Returns**: Array of `{name, kind, qualified_name, file, line, repo, layer, signature}`.

#### `mindgraph_node`
Get detailed symbol info.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| symbol | string | conditional | — | Symbol name |
| file | string | conditional | — | File path (with line) |
| line | number | no | — | Line number |
| includeCode | boolean | no | false | Include source code |

**Returns**: Full node details including docstring, signature, visibility, decorators, callers/callees count.

#### `mindgraph_callers`
Who calls this symbol?

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| symbol | string | yes | — | Target symbol |
| file | string | no | — | Disambiguate by file |
| limit | number | no | 20 | Max results |
| depth | number | no | 1 | Call chain depth |
| repo | string | no | all | Filter |

**Returns**: Array of caller symbols with call sites (file, line) and repo/layer info.

#### `mindgraph_callees`
What does this symbol call?

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| symbol | string | yes | — | Target symbol |
| file | string | no | — | Disambiguate |
| limit | number | no | 20 | Max results |
| depth | number | no | 1 | Depth |

**Returns**: Array of callee symbols with call sites.

#### `mindgraph_impact`
Blast radius analysis.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| symbol | string | yes | — | Symbol to change |
| depth | number | no | 2 | Propagation depth |
| file | string | no | — | Disambiguate |
| includeCrossRepo | boolean | no | true | Include cross-repo impacts |

**Returns**: Grouped impact tree with depth levels, confidence scores, affected repos/layers.

#### `mindgraph_files`
Indexed file tree.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| path | string | no | / | Subtree root |
| pattern | string | no | * | Glob filter |
| format | enum | no | tree | tree/flat/grouped |
| repo | string | no | all | Filter |

**Returns**: File listing with language, symbol counts, layer annotations.

#### `mindgraph_status`
Index health check.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| repo | string | no | all | Specific repo |

**Returns**: Per-repo and aggregate stats (files, nodes, edges, unresolved refs, last sync time).

### 3.2 Advanced Tools (from GitNexus)

#### `mindgraph_trace`
Shortest directed path between two symbols.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| source | string | yes | — | Start symbol |
| target | string | yes | — | End symbol |
| maxDepth | number | no | 10 | Max hops |
| edgeTypes | string[] | no | [calls, imports, extends] | Edge kinds to traverse |

**Returns**: Ordered path of symbols with edge types, or "no path found".

#### `mindgraph_detect_changes`
Git-diff impact analysis.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| repo | string | yes | — | Which repo |
| base | string | no | HEAD~1 | Git ref for diff base |
| head | string | no | HEAD | Git ref for diff head |

**Returns**: Changed files → affected symbols → downstream impact (grouped by layer).

#### `mindgraph_rename`
Coordinated multi-file rename (dry-run by default).

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| symbol | string | yes | — | Symbol to rename |
| newName | string | yes | — | New name |
| dryRun | boolean | no | true | Preview only |

**Returns**: List of file edits required (file, line, old text, new text), cross-repo aware.

#### `mindgraph_route_map`
API/framework route mapping.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| repo | string | no | all | Filter |
| pattern | string | no | * | Route pattern filter |

**Returns**: Route definitions with handler symbols, middleware chains, repo/layer.

#### `mindgraph_cypher`
Raw graph query (Cypher-like syntax over SQLite).

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| query | string | yes | — | Cypher-style query |
| limit | number | no | 50 | Max rows |

**Returns**: Tabular result set.

### 3.3 Graph Intelligence Tools (from Graphify)

#### `mindgraph_communities`
Leiden community detection.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| repo | string | no | all | Filter |
| resolution | number | no | 1.0 | Granularity |

**Returns**: Communities with member symbols, cross-community bridges, layer distribution.

#### `mindgraph_god_nodes`
Most-connected core abstractions.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| topN | number | no | 10 | How many |
| metric | enum | no | degree | degree/betweenness/pagerank |

**Returns**: Ranked symbols with connection counts, repos, layers, and why they're central.

#### `mindgraph_shortest_path`
Conceptual shortest path (undirected).

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| source | string | yes | — | Start concept |
| target | string | yes | — | End concept |
| maxHops | number | no | 8 | Limit |

**Returns**: Path with edge types and confidence annotations.

#### `mindgraph_graph_stats`
Global graph statistics.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| repo | string | no | all | Filter |

**Returns**: Node/edge counts by kind, community count, confidence breakdown, layer distribution, cross-repo edge count.

#### `mindgraph_neighbors`
Direct neighbors of a symbol.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| symbol | string | yes | — | Target |
| relation | string | no | all | Filter edge type |
| limit | number | no | 30 | Max |

**Returns**: Neighbors grouped by relation type with edge metadata.

### 3.4 Multi-Repo Management Tools

#### `mindgraph_group_list`
List configured repo groups.

**Returns**: Groups with repos, layers, index status.

#### `mindgraph_group_sync`
Rebuild cross-repo links for a group.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| group | string | yes | — | Group name |
| full | boolean | no | false | Full re-index vs incremental |

**Returns**: Sync report (repos processed, edges created, errors).

#### `mindgraph_repo_add`
Add a repository to a group.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| group | string | yes | — | Group name |
| path | string | yes | — | Repo path |
| layer | string | no | — | Layer tag |
| id | string | no | auto | Repo identifier |

**Returns**: Confirmation + initial index stats.

#### `mindgraph_repo_remove`
Remove a repository from a group.

| Param | Type | Required | Default | Description |
|-------|------|----------|---------|-------------|
| group | string | yes | — | Group name |
| repo | string | yes | — | Repo id |

**Returns**: Confirmation + cleanup report.

---

## 4. Architecture

### 4.1 Tech Stack

| Layer | Technology | Rationale |
|-------|-----------|-----------|
| Runtime | Node.js ≥ 20 (TypeScript) | MCP SDK ecosystem, async I/O |
| Parser | web-tree-sitter + WASM grammars | Portable, no native build needed |
| Storage | better-sqlite3 + FTS5 | Embedded, fast, full-text search |
| Graph algorithms | graphology + custom | Community detection, centrality, BFS/DFS |
| MCP Server | @modelcontextprotocol/sdk | Standard MCP stdio transport |
| CLI | commander + @clack/prompts | User-friendly CLI |
| Testing | vitest | Fast, TS-native |

### 4.2 Module Structure

```
mindgraph/
├── SPEC.md
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── src/
│   ├── index.ts              # CLI entry
│   ├── mcp/
│   │   ├── server.ts         # MCP server setup
│   │   ├── tools/            # One file per tool
│   │   │   ├── explore.ts
│   │   │   ├── search.ts
│   │   │   ├── node.ts
│   │   │   ├── callers.ts
│   │   │   ├── callees.ts
│   │   │   ├── impact.ts
│   │   │   ├── files.ts
│   │   │   ├── status.ts
│   │   │   ├── trace.ts
│   │   │   ├── detect-changes.ts
│   │   │   ├── rename.ts
│   │   │   ├── route-map.ts
│   │   │   ├── cypher.ts
│   │   │   ├── communities.ts
│   │   │   ├── god-nodes.ts
│   │   │   ├── shortest-path.ts
│   │   │   ├── graph-stats.ts
│   │   │   ├── neighbors.ts
│   │   │   ├── group-list.ts
│   │   │   ├── group-sync.ts
│   │   │   ├── repo-add.ts
│   │   │   └── repo-remove.ts
│   │   └── resources.ts      # MCP resources
│   ├── core/
│   │   ├── scanner.ts        # File discovery + filtering
│   │   ├── parser.ts         # Tree-sitter orchestration
│   │   ├── extractors/       # Language-specific extractors
│   │   │   ├── cpp.ts
│   │   │   ├── c.ts
│   │   │   ├── typescript.ts
│   │   │   ├── python.ts
│   │   │   ├── rust.ts
│   │   │   ├── go.ts
│   │   │   └── java.ts
│   │   ├── resolver.ts       # Reference resolution
│   │   ├── cross-repo.ts     # Cross-repo edge resolution
│   │   └── synthesizer.ts    # Framework-specific edge synthesis
│   ├── graph/
│   │   ├── store.ts          # SQLite schema + operations
│   │   ├── query.ts          # Graph traversal algorithms
│   │   ├── community.ts      # Leiden / label propagation
│   │   ├── centrality.ts     # Degree, betweenness, PageRank
│   │   └── path.ts           # Shortest path, BFS, DFS
│   ├── group/
│   │   ├── config.ts         # Group config loading/validation
│   │   ├── manager.ts        # Multi-repo orchestration
│   │   └── sync.ts           # Incremental sync logic
│   └── utils/
│       ├── logger.ts
│       ├── config.ts
│       └── fs.ts
├── test/
│   ├── fixtures/             # Small test repos
│   ├── unit/
│   ├── integration/
│   └── e2e/
│       └── cpp-multi-repo.test.ts
└── docs/
    └── usage.md
```

### 4.3 Data Model (SQLite)

```sql
-- Repositories
CREATE TABLE repos (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  layer TEXT,
  group_id TEXT,
  indexed_at TEXT,
  file_count INTEGER DEFAULT 0
);

-- Symbol nodes
CREATE TABLE nodes (
  id TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL REFERENCES repos(id),
  kind TEXT NOT NULL,          -- function, method, class, struct, enum, namespace, typedef, variable, macro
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
  visibility TEXT,             -- public, private, protected, static
  is_exported INTEGER DEFAULT 0,
  is_virtual INTEGER DEFAULT 0,
  is_abstract INTEGER DEFAULT 0,
  is_static INTEGER DEFAULT 0,
  is_const INTEGER DEFAULT 0,
  template_params TEXT,
  return_type TEXT,
  parent_id TEXT,              -- enclosing class/namespace
  sub_layer TEXT
);

-- Edges (relationships)
CREATE TABLE edges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL REFERENCES nodes(id),
  target_id TEXT NOT NULL REFERENCES nodes(id),
  kind TEXT NOT NULL,          -- calls, imports, includes, extends, implements, instantiates, typedef, uses, overrides
  file_path TEXT,
  line INTEGER,
  col INTEGER,
  provenance TEXT DEFAULT 'static',  -- static, inferred, cross-repo, synthesized
  confidence TEXT DEFAULT 'EXTRACTED', -- EXTRACTED, INFERRED, AMBIGUOUS
  metadata TEXT                -- JSON
);

-- Files
CREATE TABLE files (
  path TEXT PRIMARY KEY,
  repo_id TEXT NOT NULL REFERENCES repos(id),
  content_hash TEXT,
  language TEXT,
  size INTEGER,
  node_count INTEGER DEFAULT 0,
  indexed_at TEXT
);

-- Unresolved references
CREATE TABLE unresolved_refs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_node_id TEXT REFERENCES nodes(id),
  repo_id TEXT NOT NULL,
  reference_name TEXT NOT NULL,
  reference_kind TEXT,         -- include, call, type_ref
  context TEXT,                -- surrounding code context
  status TEXT DEFAULT 'pending', -- pending, resolved, failed
  resolved_to TEXT,
  candidates TEXT              -- JSON array of candidate node ids
);

-- FTS5 for full-text search
CREATE VIRTUAL TABLE nodes_fts USING fts5(
  name, qualified_name, signature, docstring,
  content='nodes', content_rowid='rowid'
);

-- Communities (cached)
CREATE TABLE communities (
  id INTEGER PRIMARY KEY,
  repo_id TEXT,
  label TEXT,
  node_count INTEGER,
  computed_at TEXT
);

CREATE TABLE community_members (
  community_id INTEGER REFERENCES communities(id),
  node_id TEXT REFERENCES nodes(id),
  PRIMARY KEY (community_id, node_id)
);

-- Indexes
CREATE INDEX idx_nodes_repo ON nodes(repo_id);
CREATE INDEX idx_nodes_kind ON nodes(kind);
CREATE INDEX idx_nodes_name ON nodes(name);
CREATE INDEX idx_nodes_file ON nodes(file_path);
CREATE INDEX idx_nodes_parent ON nodes(parent_id);
CREATE INDEX idx_edges_source ON edges(source_id);
CREATE INDEX idx_edges_target ON edges(target_id);
CREATE INDEX idx_edges_kind ON edges(kind);
CREATE INDEX idx_files_repo ON files(repo_id);
CREATE INDEX idx_unresolved_repo ON unresolved_refs(repo_id);
CREATE INDEX idx_unresolved_status ON unresolved_refs(status);
```

---

## 5. C++ Test Projects

### 5.1 Selection Criteria

For end-to-end testing, we need real C++ projects on GitHub that exhibit a three-layer dependency structure (application → library → foundation). Candidate project families:

| Family | App Layer | Middle Layer | Foundation Layer | Relationship |
|--------|-----------|--------------|------------------|--------------|
| **FFmpeg ecosystem** | ffmpeg/ffmpeg (CLI app) | FFmpeg libavformat/libavcodec | FFmpeg libavutil/libswscale | Internal layers, single repo |
| **OBS + deps** | obsproject/obs-studio | obs-websocket, obs-plugins | FFmpeg, x264, libvpx | Multi-repo, clear 3 layers |
| **Chromium subset** | chrome/browser | content/renderer | base/, v8/ | Too large |
| **Godot** | godotengine/godot (editor+app) | modules/ | core/, servers/ | Single repo, internal layers |
| **LLVM + Clang + MLIR** | llvm/llvm-project (clang) | mlir/ | llvm/ core | Monorepo with clear layers |
| **OpenCV + apps** | opencv/opencv | opencv_contrib | 3rdparty (ipp, tbb) | Multi-repo |

**Selected for testing**: A curated subset focusing on multi-repo C++ projects:
1. **Primary**: OBS Studio ecosystem (obs-studio → obs-websocket → FFmpeg headers)
2. **Secondary**: LLVM/Clang/MLIR (three distinct layers in one project)
3. **Validation**: A small synthetic 3-repo C++ project for deterministic unit tests

### 5.2 Test Scenarios

| Scenario | Repos | Expected Behavior |
|----------|-------|-------------------|
| Single repo index | obs-studio | All symbols extracted, callers/callees correct |
| Two-repo merge | obs-studio + obs-websocket | Cross-repo includes resolved |
| Three-layer merge | app + middleware + foundation | Full transitive dependency chain queryable |
| N-repo stress | 5+ repos | Performance < 30s for 100K LOC total |
| Circular dep | Synthetic A↔B | Detected, reported, no crash |
| Impact cross-repo | Change in foundation | Impact propagates to app layer |

---

## 6. Implementation Milestones

| Phase | Deliverable | Exit Criteria |
|-------|-------------|---------------|
| P0 | Project scaffold + CLI skeleton | `mindgraph --help` works |
| P1 | C/C++ parser + single-repo indexing | Index obs-studio, query symbols |
| P2 | SQLite storage + FTS | Search returns correct results |
| P3 | Core MCP tools (search, node, callers, callees, impact, files, status, explore) | All 8 tools pass integration tests |
| P4 | Multi-repo engine (group config, cross-repo resolution) | 3-repo merge produces correct cross-repo edges |
| P5 | Advanced tools (trace, detect_changes, rename, route_map, cypher) | GitNexus-equivalent queries work |
| P6 | Graph intelligence (communities, god_nodes, shortest_path, graph_stats, neighbors) | Graphify-equivalent queries work |
| P7 | Group management tools (group_list, group_sync, repo_add, repo_remove) | Full lifecycle test passes |
| P8 | E2E validation on real C++ projects | All tools return correct results on OBS/LLVM |
| P9 | Documentation + packaging | README, usage guide, npm publishable |

---

## 7. Quality Gates

- Every MCP tool has at least 3 unit tests (happy path, edge case, error).
- Integration tests run against a synthetic 3-repo C++ fixture.
- E2E tests run against real GitHub C++ repos (cloned in CI).
- Cross-repo edge precision ≥ 90% on test fixtures.
- No tool call takes > 5s for repos < 500K LOC.
- All edge confidence annotations are accurate (EXTRACTED = from source, INFERRED = heuristic).

---

## 8. Iteration Protocol

This project follows spec-driven development:

1. **Refine**: Update this SPEC.md before implementing any new capability.
2. **Implement**: Write code conforming to the spec.
3. **Verify**: Run tests that assert spec conformance.
4. **Report**: Document pass/fail status per milestone.
5. **Iterate**: If verification fails, diagnose root cause, update spec if needed, re-implement.

Each phase is not considered complete until its exit criteria are met and verified.
