#!/usr/bin/env node
import { Command } from 'commander';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

import { GraphStore } from './graph/store.js';
import { GraphStoreAdapter } from './graph/adapter.js';
import { GroupManager } from './group/manager.js';
import type { IndexReport } from './group/manager.js';
import { createDefaultConfig, loadGroupConfig } from './group/config.js';
import { startServer } from './mcp/server.js';
import type { MindGraphContext } from './mcp/server.js';
import { startWebServer } from './web/server.js';
import { loadConfig, ensureDir } from './utils/config.js';
import { logger, LogLevel } from './utils/logger.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface Runtime {
  store: GraphStore;
  adapter: GraphStoreAdapter;
  manager: GroupManager;
  dbDir: string;
}

function buildRuntime(dbDirOverride?: string): Runtime {
  const config = loadConfig();
  const dbDir = dbDirOverride ? resolve(dbDirOverride) : config.dbDir;
  ensureDir(dbDir);

  const store = new GraphStore(join(dbDir, 'mindgraph.db'));
  store.initialize();

  const adapter = new GraphStoreAdapter(store);
  const manager = new GroupManager(store, dbDir);

  return { store, adapter, manager, dbDir };
}

function buildContext(rt: Runtime): MindGraphContext {
  return { store: rt.adapter, groupManager: rt.manager };
}

function formatReport(report: IndexReport): string {
  return [
    `  repo:        ${report.repoId}`,
    `  files:       ${report.filesIndexed}/${report.filesScanned} scanned`,
    `  nodes:       ${report.nodesCreated}`,
    `  edges:       ${report.edgesCreated}`,
    `  unresolved:  ${report.unresolvedRefs}`,
    `  duration:    ${report.duration}ms`,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const program = new Command();

program
  .name('mindgraph')
  .description('Multi-repository code knowledge graph engine with an MCP server')
  .version('0.1.0')
  .option('--db <dir>', 'database directory (overrides config / default)')
  .option('-v, --verbose', 'enable debug logging');

program.hook('preAction', (thisCommand) => {
  const opts = thisCommand.optsWithGlobals();
  if (opts.verbose) logger.setLevel(LogLevel.DEBUG);
});

// ─── index ───────────────────────────────────────────────────────────────────

program
  .command('index [path]')
  .description('Index a repository directory or a group_config.json')
  .option('--layer <layer>', 'layer tag when indexing a single repo')
  .option('--id <id>', 'repo id when indexing a single repo')
  .option('--group <name>', 'group name to register the repo under', 'default')
  .action(async (target: string | undefined, opts: { layer?: string; id?: string; group: string }) => {
    const rt = buildRuntime(program.opts().db);
    const targetPath = resolve(target ?? process.cwd());

    try {
      if (!existsSync(targetPath)) {
        logger.error(`Path does not exist: ${targetPath}`);
        process.exitCode = 1;
        return;
      }

      // Case 1: a group_config.json → index every repo in the group.
      if (statSync(targetPath).isFile() && basename(targetPath).endsWith('.json')) {
        logger.info(`Loading group config: ${targetPath}`);
        await rt.manager.loadGroup(targetPath);
        const groupConfig = loadGroupConfig(targetPath);
        logger.info(`Indexing group "${groupConfig.name}" (${groupConfig.repos.length} repos)`);

        const reports = await rt.manager.indexAllRepos();
        for (const report of reports) {
          logger.info(`Indexed ${report.repoId}:\n${formatReport(report)}`);
        }

        const sync = await rt.manager.syncCrossRepoEdges();
        logger.info(
          `Cross-repo edges: ${sync.edgesCreated}` +
            (sync.cyclesDetected.length > 0
              ? `, cycles detected: ${sync.cyclesDetected.join('; ')}`
              : ''),
        );

        const totals = reports.reduce(
          (acc, r) => ({
            nodes: acc.nodes + r.nodesCreated,
            edges: acc.edges + r.edgesCreated,
            files: acc.files + r.filesIndexed,
          }),
          { nodes: 0, edges: 0, files: 0 },
        );
        logger.info(
          `Done. ${totals.files} files, ${totals.nodes} nodes, ${totals.edges + sync.edgesCreated} edges total.`,
        );
        return;
      }

      // Case 2: a directory → index as a single repo.
      if (statSync(targetPath).isDirectory()) {
        logger.info(`Indexing repository: ${targetPath}`);
        const result = await rt.manager.addRepo(opts.group, targetPath, opts.layer, opts.id);
        logger.info(
          `Indexed "${result.repoId}": ${result.fileCount} files, ${result.nodeCount} nodes, ${result.edgeCount} edges.`,
        );
        return;
      }

      logger.error(`Unsupported target (expected a directory or group_config.json): ${targetPath}`);
      process.exitCode = 1;
    } finally {
      rt.store.close();
    }
  });

// ─── mcp ─────────────────────────────────────────────────────────────────────

program
  .command('mcp')
  .description('Start the MCP server over stdio')
  .option('--group-config <path>', 'group_config.json to load on startup')
  .action(async (opts: { groupConfig?: string }) => {
    const rt = buildRuntime(program.opts().db);

    // Load a group config if provided or discovered from app config.
    const appConfig = loadConfig();
    const groupConfigPath = opts.groupConfig ?? appConfig.groupConfigPath;
    if (groupConfigPath && existsSync(groupConfigPath)) {
      try {
        await rt.manager.loadGroup(groupConfigPath);
        logger.info(`Loaded group config: ${groupConfigPath}`);
      } catch (err) {
        logger.warn(
          `Failed to load group config ${groupConfigPath}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const ctx = buildContext(rt);
    logger.info('Starting MindGraph MCP server (stdio)…');
    await startServer(ctx);
    // The server runs until the transport closes; keep the process alive.
  });

// ─── serve ───────────────────────────────────────────────────────────────────

program
  .command('serve')
  .description('Start the web visualization server')
  .option('--port <port>', 'port to listen on', '4747')
  .option('--host <host>', 'host/interface to bind', '127.0.0.1')
  .option('--group-config <path>', 'group_config.json to load on startup')
  .action(async (opts: { port: string; host: string; groupConfig?: string }) => {
    const rt = buildRuntime(program.opts().db);

    // Load a group config if provided or discovered from app config.
    const appConfig = loadConfig();
    const groupConfigPath = opts.groupConfig ?? appConfig.groupConfigPath;
    if (groupConfigPath && existsSync(groupConfigPath)) {
      try {
        await rt.manager.loadGroup(groupConfigPath);
        logger.info(`Loaded group config: ${groupConfigPath}`);
      } catch (err) {
        logger.warn(
          `Failed to load group config ${groupConfigPath}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const port = Number.parseInt(opts.port, 10);
    if (!Number.isFinite(port) || port <= 0 || port > 65535) {
      logger.error(`Invalid port: ${opts.port}`);
      process.exitCode = 1;
      return;
    }

    await startWebServer({ port, dbDir: rt.dbDir, host: opts.host });
    // The server runs until interrupted; keep the process alive.
  });

// ─── status ──────────────────────────────────────────────────────────────────

program
  .command('status')
  .description('Show index status')
  .option('--repo <id>', 'show status for a single repo')
  .action((opts: { repo?: string }) => {
    const rt = buildRuntime(program.opts().db);
    try {
      const status = rt.manager.getStatus(opts.repo);
      const lines: string[] = [];
      if (status.groupName) lines.push(`Group: ${status.groupName}`);
      lines.push(`Repos: ${status.repos.length}`);
      lines.push(`Total nodes: ${status.totalNodes}`);
      lines.push(`Total edges: ${status.totalEdges}`);
      lines.push(`Cross-repo edges: ${status.crossRepoEdges}`);
      lines.push('');
      for (const repo of status.repos) {
        lines.push(
          `  ${repo.id} [${repo.layer ?? 'no-layer'}] — ${repo.fileCount} files` +
            (repo.indexedAt ? ` (indexed ${repo.indexedAt})` : ' (not indexed)'),
        );
        lines.push(`    path: ${repo.path}`);
      }
      // eslint-disable-next-line no-console
      console.log(lines.join('\n'));
    } finally {
      rt.store.close();
    }
  });

// ─── search ──────────────────────────────────────────────────────────────────

program
  .command('search <query>')
  .description('Quick CLI symbol search')
  .option('--kind <kind>', 'filter by symbol kind')
  .option('--limit <n>', 'maximum results', '10')
  .option('--repo <id>', 'filter to a repo')
  .action((query: string, opts: { kind?: string; limit: string; repo?: string }) => {
    const rt = buildRuntime(program.opts().db);
    try {
      const results = rt.adapter.searchNodes(query, opts.kind, Number(opts.limit), opts.repo);
      if (results.length === 0) {
        // eslint-disable-next-line no-console
        console.log(`No symbols found matching "${query}".`);
        return;
      }
      for (const node of results) {
        const loc = `${node.filePath}:${node.startLine ?? '?'}`;
        // eslint-disable-next-line no-console
        console.log(`${node.kind.padEnd(10)} ${node.qualifiedName ?? node.name}  (${loc}) [${node.repoId}]`);
      }
    } finally {
      rt.store.close();
    }
  });

// ─── group ───────────────────────────────────────────────────────────────────

const group = program.command('group').description('Manage repository groups');

group
  .command('init')
  .description('Create a group_config.json in the current directory')
  .option('--name <name>', 'group name')
  .option('--repo <paths...>', 'repo paths to include (repeatable)')
  .option('--out <file>', 'output file', 'group_config.json')
  .action((opts: { name?: string; repo?: string[]; out: string }) => {
    const outPath = resolve(opts.out);
    if (existsSync(outPath)) {
      logger.error(`Refusing to overwrite existing file: ${outPath}`);
      process.exitCode = 1;
      return;
    }

    const name = opts.name ?? basename(process.cwd());
    const repoPaths = (opts.repo ?? [process.cwd()]).map((p) => resolve(p));
    const config = createDefaultConfig(name, repoPaths.map((path) => ({ path })));

    writeFileSync(outPath, JSON.stringify(config, null, 2), 'utf-8');
    logger.info(`Wrote group config for "${name}" with ${config.repos.length} repo(s) to ${outPath}`);
  });

group
  .command('add <path>')
  .description('Add a repo to a group and index it')
  .option('--group <name>', 'group name', 'default')
  .option('--layer <layer>', 'layer tag')
  .option('--id <id>', 'repo id')
  .action(async (repoPath: string, opts: { group: string; layer?: string; id?: string }) => {
    const rt = buildRuntime(program.opts().db);
    try {
      const result = await rt.manager.addRepo(opts.group, resolve(repoPath), opts.layer, opts.id);
      logger.info(
        `Added "${result.repoId}" to group "${opts.group}": ${result.fileCount} files, ${result.nodeCount} nodes, ${result.edgeCount} edges.`,
      );
    } finally {
      rt.store.close();
    }
  });

group
  .command('sync')
  .description('Re-sync cross-repo edges for a group')
  .option('--group <name>', 'group name', 'default')
  .option('--full', 'perform a full re-index before syncing', false)
  .option('--group-config <path>', 'load a group_config.json first')
  .action(async (opts: { group: string; full: boolean; groupConfig?: string }) => {
    const rt = buildRuntime(program.opts().db);
    try {
      if (opts.groupConfig && existsSync(opts.groupConfig)) {
        await rt.manager.loadGroup(opts.groupConfig);
      }

      const groups = rt.manager.listGroups();
      if (!groups.some((g) => g.name === opts.group)) {
        logger.error(
          `Group "${opts.group}" not found. Known groups: ${groups.map((g) => g.name).join(', ') || '(none)'}`,
        );
        process.exitCode = 1;
        return;
      }

      const report = await rt.manager.syncGroup(opts.group, opts.full);
      logger.info(
        `Synced "${opts.group}": ${report.reposProcessed} repos, +${report.edgesCreated}/-${report.edgesRemoved} cross-repo edges in ${report.durationMs}ms.`,
      );
      if (report.errors.length > 0) {
        for (const err of report.errors) logger.warn(err);
      }
    } finally {
      rt.store.close();
    }
  });

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

program.parseAsync(process.argv).catch((err) => {
  logger.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
