/**
 * Integration test: verifies MCP tool correctness against the 3-layer C++ fixture.
 * Run: npx tsx test/integration/mcp-tools.test.ts
 */
import { GraphStore } from '../../src/graph/store.js';
import { GraphStoreAdapter } from '../../src/graph/adapter.js';
import { GroupManager } from '../../src/group/manager.js';
import { resolve } from 'node:path';
import { mkdirSync, rmSync } from 'node:fs';

const DB_DIR = '/tmp/mindgraph-integration-test';
const FIXTURE = resolve(import.meta.dirname, '../fixtures/cpp-three-layer/group_config.json');

async function setup() {
  rmSync(DB_DIR, { recursive: true, force: true });
  mkdirSync(DB_DIR, { recursive: true });

  const store = new GraphStore(resolve(DB_DIR, 'mindgraph.db'));
  const adapter = new GraphStoreAdapter(store);
  const manager = new GroupManager(store, DB_DIR);

  await manager.loadGroup(FIXTURE);
  await manager.indexAllRepos();
  await manager.syncCrossRepoEdges();

  return { store, adapter, manager };
}

let passed = 0;
let failed = 0;

function assert(condition: boolean, msg: string) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${msg}`);
  }
}

async function main() {
  console.log('Setting up test database...');
  const { store, adapter, manager } = await setup();

  // ─── Test 1: Search ───────────────────────────────────────────────────────
  console.log('\n[Test] mindgraph_search');
  const rendererResults = adapter.searchNodes('Renderer');
  assert(rendererResults.length > 0, `search "Renderer" returns results (${rendererResults.length})`);
  assert(rendererResults.some(n => n.name === 'Renderer' && n.kind === 'class'), 'finds Renderer class');
  assert(rendererResults.some(n => n.repoId === 'engine'), 'Renderer found in engine repo');

  const vec3Results = adapter.searchNodes('Vec3');
  assert(vec3Results.length > 0, `search "Vec3" returns results (${vec3Results.length})`);
  assert(vec3Results.some(n => n.repoId === 'foundation'), 'Vec3 found in foundation repo');

  const editorResults = adapter.searchNodes('Editor');
  assert(editorResults.length > 0, `search "Editor" returns results (${editorResults.length})`);
  assert(editorResults.some(n => n.repoId === 'app'), 'Editor found in app repo');

  // ─── Test 2: Node resolution ──────────────────────────────────────────────
  console.log('\n[Test] mindgraph_node (resolveSymbol)');
  const rendererNode = adapter.resolveSymbol('Renderer');
  assert(rendererNode !== null, 'resolveSymbol("Renderer") finds a node');
  assert(rendererNode?.kind === 'class' || rendererNode?.kind === 'struct', `Renderer is a class/struct (got: ${rendererNode?.kind})`);

  const vec3Node = adapter.resolveSymbol('Vec3');
  assert(vec3Node !== null, 'resolveSymbol("Vec3") finds a node');
  assert(vec3Node?.repoId === 'foundation', `Vec3 is in foundation (got: ${vec3Node?.repoId})`);

  // ─── Test 3: Callers ──────────────────────────────────────────────────────
  console.log('\n[Test] mindgraph_callers');
  // computeViewProjection is called from app::Editor::render (cross-repo)
  const cvpMethod = adapter.resolveSymbol('computeViewProjection');
  if (cvpMethod) {
    const callers = adapter.getIncomingEdges(cvpMethod.id, ['calls']);
    assert(callers.length > 0, `computeViewProjection() has callers (${callers.length})`);
    const callerNodes = callers.map(e => adapter.getNodeById(e.sourceId)).filter(Boolean);
    const appCallers = callerNodes.filter(n => n!.repoId === 'app');
    assert(appCallers.length > 0, `computeViewProjection() has callers from app layer (${appCallers.length})`);
  } else {
    assert(false, 'resolveSymbol("computeViewProjection") should find a node');
    assert(false, 'computeViewProjection() has callers from app layer');
  }

  // ─── Test 4: Callees ──────────────────────────────────────────────────────
  console.log('\n[Test] mindgraph_callees');
  // app::Editor::render calls engine methods (cross-repo callees)
  const editorRender = adapter.resolveSymbol('render', 'editor.cpp');
  if (editorRender) {
    const callees = adapter.getOutgoingEdges(editorRender.id, ['calls']);
    assert(callees.length > 0, `Editor::render() has callees (${callees.length})`);
  } else {
    // Fallback: check any method in app repo has cross-repo callees
    const appNodes = adapter.getAllNodes('app').filter(n => n.kind === 'method');
    let foundCallees = false;
    for (const node of appNodes.slice(0, 5)) {
      const callees = adapter.getOutgoingEdges(node.id, ['calls']);
      if (callees.some(e => { const t = adapter.getNodeById(e.targetId); return t?.repoId === 'engine'; })) {
        foundCallees = true;
        break;
      }
    }
    assert(foundCallees, 'app methods have cross-repo callees in engine');
  }

  // ─── Test 5: Cross-repo edges ─────────────────────────────────────────────
  console.log('\n[Test] Cross-repo edges');
  const crossRepoEdges = store.getCrossRepoEdges();
  assert(crossRepoEdges.length > 0, `cross-repo edges exist (${crossRepoEdges.length})`);

  // Engine → Foundation edges
  const engineToFoundation = crossRepoEdges.filter(e => {
    const src = store.getNode(e.source_id);
    const tgt = store.getNode(e.target_id);
    return src?.repo_id === 'engine' && tgt?.repo_id === 'foundation';
  });
  assert(engineToFoundation.length > 0, `engine→foundation edges exist (${engineToFoundation.length})`);

  // App → Engine edges
  const appToEngine = crossRepoEdges.filter(e => {
    const src = store.getNode(e.source_id);
    const tgt = store.getNode(e.target_id);
    return src?.repo_id === 'app' && tgt?.repo_id === 'engine';
  });
  assert(appToEngine.length > 0, `app→engine edges exist (${appToEngine.length})`);

  // ─── Test 6: Impact analysis ──────────────────────────────────────────────
  console.log('\n[Test] mindgraph_impact');
  if (vec3Node) {
    // Vec3 change should impact engine (which uses it)
    const incomingToVec3 = adapter.getIncomingEdges(vec3Node.id);
    assert(incomingToVec3.length > 0, `Vec3 has incoming edges (impact targets) (${incomingToVec3.length})`);
    const impactedRepos = new Set(
      incomingToVec3.map(e => adapter.getNodeById(e.sourceId)?.repoId).filter(Boolean)
    );
    assert(impactedRepos.has('engine') || impactedRepos.has('app'),
      `Vec3 impact reaches engine/app layers (repos: ${[...impactedRepos].join(', ')})`);
  }

  // ─── Test 7: Graph stats ──────────────────────────────────────────────────
  console.log('\n[Test] mindgraph_graph_stats');
  const stats = adapter.getGraphStats();
  assert(stats.totalNodes > 100, `total nodes > 100 (got: ${stats.totalNodes})`);
  assert(stats.totalEdges > 200, `total edges > 200 (got: ${stats.totalEdges})`);
  assert(stats.crossRepoEdgeCount > 50, `cross-repo edges > 50 (got: ${stats.crossRepoEdgeCount})`);
  assert(stats.repoCount === 3, `repo count is 3 (got: ${stats.repoCount})`);
  assert(Object.keys(stats.layerDistribution).length >= 3, `layer distribution has 3+ layers`);

  // ─── Test 8: Files ────────────────────────────────────────────────────────
  console.log('\n[Test] mindgraph_files');
  const allFiles = adapter.getFiles();
  assert(allFiles.length === 17, `total files is 17 (got: ${allFiles.length})`);
  const engineFiles = adapter.getFiles({ repo: 'engine' });
  assert(engineFiles.length === 6, `engine has 6 files (got: ${engineFiles.length})`);

  // ─── Test 9: Status ───────────────────────────────────────────────────────
  console.log('\n[Test] mindgraph_status');
  const status = adapter.getStatus();
  assert(status.length === 3, `status reports 3 repos (got: ${status.length})`);
  const foundationStatus = status.find(s => s.repo.id === 'foundation');
  assert(foundationStatus !== undefined, 'foundation repo in status');
  assert(foundationStatus!.nodeCount > 30, `foundation has >30 nodes (got: ${foundationStatus!.nodeCount})`);

  // ─── Test 10: Group management ────────────────────────────────────────────
  console.log('\n[Test] mindgraph_group_list');
  const groups = manager.listGroups();
  assert(groups.length > 0, `at least 1 group configured (got: ${groups.length})`);
  assert(groups[0].name === 'cpp-three-layer', `group name is "cpp-three-layer" (got: ${groups[0].name})`);
  assert(groups[0].repos.length === 3, `group has 3 repos (got: ${groups[0].repos.length})`);

  // ─── Summary ──────────────────────────────────────────────────────────────
  console.log(`\n${'═'.repeat(60)}`);
  console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
  console.log(`${'═'.repeat(60)}`);

  store.close();
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => {
  console.error('Test crashed:', err);
  process.exit(1);
});
