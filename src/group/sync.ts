import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

import { GraphStore } from '../graph/store.js';
import type { NodeRecord, EdgeRecord, UnresolvedRef } from '../graph/store.js';
import { Parser, mergeParseResults } from '../core/parser.js';
import type { ParsedSymbol } from '../core/parser.js';
import { scanFiles } from '../core/scanner.js';
import type { ScannedFile } from '../core/scanner.js';
import { resolveReferences } from '../core/resolver.js';
import type { IndexReport } from './manager.js';
import { logger } from '../utils/logger.js';

// ---------------------------------------------------------------------------
// IncrementalSync
// ---------------------------------------------------------------------------

/**
 * Incremental synchronization: detects which files changed since the last
 * index (via content hashes stored in the `files` table) and re-indexes only
 * those files, leaving untouched files in place.
 */
export class IncrementalSync {
  private store: GraphStore;
  private parser: Parser;

  constructor(store: GraphStore, parser: Parser) {
    this.store = store;
    this.parser = parser;
  }

  /**
   * Compare the current on-disk state of a repo against the indexed state and
   * classify files as added, modified, or deleted.
   */
  getChangedFiles(
    repoId: string,
    repoPath: string,
  ): { added: string[]; modified: string[]; deleted: string[] } {
    const scanned = scanFiles({ rootPath: repoPath });

    const indexed = this.store.getFilesByRepo(repoId);
    const indexedByPath = new Map(indexed.map((f) => [f.path, f]));

    const added: string[] = [];
    const modified: string[] = [];
    const seen = new Set<string>();

    for (const file of scanned) {
      seen.add(file.path);
      const record = indexedByPath.get(file.path);
      if (!record) {
        added.push(file.path);
        continue;
      }
      let content: string;
      try {
        content = readFileSync(file.path, 'utf-8');
      } catch {
        continue;
      }
      if (record.content_hash !== hashContent(content)) {
        modified.push(file.path);
      }
    }

    const deleted: string[] = [];
    for (const record of indexed) {
      if (!seen.has(record.path)) {
        deleted.push(record.path);
      }
    }

    return { added, modified, deleted };
  }

  /**
   * Re-index only the files that changed since the last index. If the repo has
   * never been indexed, this falls back to a full index of all scanned files.
   */
  async syncRepo(repoId: string, repoPath: string): Promise<IndexReport> {
    const start = Date.now();
    const record = this.store.getRepo(repoId);
    if (!record) {
      throw new Error(`Repository "${repoId}" is not registered`);
    }

    await this.parser.initialize();

    const previouslyIndexed = this.store.getFilesByRepo(repoId);
    const changed = this.getChangedFiles(repoId, repoPath);

    // Files to (re)parse: added + modified. On a fresh repo, parse everything.
    const isFresh = previouslyIndexed.length === 0;
    const scanned = scanFiles({ rootPath: repoPath });
    const toIndex: ScannedFile[] = isFresh
      ? scanned
      : scanned.filter(
          (f) => changed.added.includes(f.path) || changed.modified.includes(f.path),
        );

    // Remove data for files we are about to re-index or that were deleted.
    const pathsToClear = new Set<string>([
      ...changed.modified,
      ...changed.deleted,
      ...(isFresh ? [] : changed.added),
    ]);
    if (isFresh) {
      this.store.deleteEdgesByRepo(repoId);
      this.store.deleteNodesByRepo(repoId);
      this.store.deleteFilesByRepo(repoId);
      this.store.deleteUnresolvedByRepo(repoId);
    } else {
      this.clearFiles(repoId, [...pathsToClear]);
    }

    // Read + parse the files to index.
    const contents = new Map<string, string>();
    for (const file of toIndex) {
      try {
        contents.set(file.path, readFileSync(file.path, 'utf-8'));
      } catch {
        // Skip unreadable files.
      }
    }

    const parseResults = this.parser.parseFiles(toIndex, contents);
    const merged = mergeParseResults(parseResults);

    // Insert nodes.
    const nodeRecords: NodeRecord[] = merged.symbols.map((s) => this.toNodeRecord(s, repoId));
    this.store.insertNodes(nodeRecords);

    // For edge resolution we need the full set of node ids in the repo (not
    // just the freshly indexed ones) so cross-file refs within the repo work.
    const allNodeIds = new Set(
      (this.store.raw.prepare('SELECT id FROM nodes WHERE repo_id = ?').all(repoId) as { id: string }[]).map(
        (r) => r.id,
      ),
    );

    // Resolve intra-repo references against the whole repo file set.
    const resolved = resolveReferences(merged, {
      rootPath: repoPath,
      allFiles: scanned.map((f) => f.path),
    });

    const edgeRecords: EdgeRecord[] = [];
    for (const e of resolved.resolvedEdges) {
      if (!allNodeIds.has(e.sourceId) || !allNodeIds.has(e.targetId)) continue;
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

    const unresolvedRecords: UnresolvedRef[] = resolved.stillUnresolved.map((r) => ({
      from_node_id: r.fromNodeId,
      repo_id: repoId,
      reference_name: r.referenceName,
      reference_kind: r.referenceKind,
      context: r.context,
      status: 'pending',
    }));
    this.store.insertUnresolvedRefs(unresolvedRecords);

    // Upsert file records for indexed files.
    for (let i = 0; i < toIndex.length; i++) {
      const file = toIndex[i];
      this.store.upsertFile({
        path: file.path,
        repo_id: repoId,
        content_hash: hashContent(contents.get(file.path) ?? ''),
        language: file.language,
        size: file.size,
        node_count: parseResults[i]?.symbols.length ?? 0,
        indexed_at: new Date().toISOString(),
      });
    }

    const totalFiles = this.store.getFilesByRepo(repoId).length;
    this.store.updateRepoStats(repoId, totalFiles);

    logger.debug(
      `syncRepo ${repoId}: +${changed.added.length} ~${changed.modified.length} -${changed.deleted.length}`,
    );

    return {
      repoId,
      filesScanned: scanned.length,
      filesIndexed: toIndex.length,
      nodesCreated: nodeRecords.length,
      edgesCreated: edgeRecords.length,
      unresolvedRefs: unresolvedRecords.length,
      duration: Date.now() - start,
    };
  }

  // ─── Private helpers ───────────────────────────────────────────────────────

  /** Delete nodes, edges, file rows and refs associated with specific files. */
  private clearFiles(repoId: string, filePaths: string[]): void {
    if (filePaths.length === 0) return;

    this.store.transaction(() => {
      const placeholders = filePaths.map(() => '?').join(',');

      // Delete edges whose source node lives in one of these files.
      this.store.raw
        .prepare(
          `DELETE FROM edges WHERE source_id IN (
             SELECT id FROM nodes WHERE repo_id = ? AND file_path IN (${placeholders})
           )`,
        )
        .run(repoId, ...filePaths);

      // Delete edges targeting nodes in these files (e.g. cross-repo incoming).
      this.store.raw
        .prepare(
          `DELETE FROM edges WHERE target_id IN (
             SELECT id FROM nodes WHERE repo_id = ? AND file_path IN (${placeholders})
           )`,
        )
        .run(repoId, ...filePaths);

      // Delete unresolved refs originating from nodes in these files.
      this.store.raw
        .prepare(
          `DELETE FROM unresolved_refs WHERE from_node_id IN (
             SELECT id FROM nodes WHERE repo_id = ? AND file_path IN (${placeholders})
           )`,
        )
        .run(repoId, ...filePaths);

      // Delete the nodes themselves.
      this.store.raw
        .prepare(`DELETE FROM nodes WHERE repo_id = ? AND file_path IN (${placeholders})`)
        .run(repoId, ...filePaths);

      // Delete file rows.
      this.store.raw
        .prepare(`DELETE FROM files WHERE repo_id = ? AND path IN (${placeholders})`)
        .run(repoId, ...filePaths);
    });
  }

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
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function hashContent(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}
