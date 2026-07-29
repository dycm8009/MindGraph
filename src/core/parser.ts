import type { ScannedFile } from './scanner.js';
import { extractCpp } from './extractors/cpp.js';
import { extractTypeScript } from './extractors/typescript.js';
import { extractPython } from './extractors/python.js';

// ---------------------------------------------------------------------------
// Shared types (used across the whole core module)
// ---------------------------------------------------------------------------

export interface ParsedSymbol {
  id: string;
  kind: string;
  name: string;
  qualifiedName: string;
  filePath: string;
  language: string;
  startLine: number;
  endLine: number;
  startCol: number;
  endCol: number;
  signature?: string;
  docstring?: string;
  visibility?: string;
  isExported: boolean;
  isVirtual: boolean;
  isAbstract: boolean;
  isStatic: boolean;
  isConst: boolean;
  templateParams?: string;
  returnType?: string;
  parentId?: string;
}

export interface ParsedEdge {
  sourceId: string;
  targetId: string;
  kind: string; // calls, includes, extends, implements, uses, instantiates, contains
  filePath: string;
  line: number;
  col: number;
}

export interface UnresolvedReference {
  fromNodeId: string;
  referenceName: string;
  referenceKind: string; // include, call, type_ref
  context: string;
}

export interface ParseResult {
  symbols: ParsedSymbol[];
  edges: ParsedEdge[];
  unresolvedRefs: UnresolvedReference[];
}

// ---------------------------------------------------------------------------
// Parser
// ---------------------------------------------------------------------------

/**
 * Orchestrates parsing of source files into symbols, edges, and unresolved
 * references.
 *
 * The current implementation uses **regex/heuristic extractors** that work
 * immediately without needing to compile or download tree-sitter WASM
 * grammars. A future version can swap in tree-sitter for higher fidelity
 * by loading WASM grammars in `initialize()` and using them in `parseFile()`.
 */
export class Parser {
  private initialized = false;

  /**
   * Prepare the parser. In a tree-sitter implementation this would load
   * WASM grammar files. With the regex fallback this is a no-op that
   * simply marks the parser as ready.
   */
  async initialize(): Promise<void> {
    // Future: load web-tree-sitter WASM grammars here.
    // For now the regex-based extractors need no async setup.
    this.initialized = true;
  }

  /**
   * Parse a single file and return extracted symbols, edges, and
   * unresolved references.
   */
  parseFile(file: ScannedFile, content: string): ParseResult {
    if (!this.initialized) {
      throw new Error('Parser not initialized. Call initialize() first.');
    }

    switch (file.language) {
      case 'c':
      case 'cpp':
        return extractCpp(file.path, content, file.language);

      case 'typescript':
      case 'javascript':
        return extractTypeScript(file.path, content, file.language);

      case 'python':
        return extractPython(file.path, content, file.language);

      default:
        // Unsupported language — return empty result
        return { symbols: [], edges: [], unresolvedRefs: [] };
    }
  }

  /**
   * Parse multiple files. Accepts a map of absolute-path → file-content
   * so callers can batch-read files however they like (parallel I/O, etc.).
   */
  parseFiles(files: ScannedFile[], contents: Map<string, string>): ParseResult[] {
    const results: ParseResult[] = [];

    for (const file of files) {
      const content = contents.get(file.path);
      if (content === undefined) {
        // No content available for this file; skip it.
        results.push({ symbols: [], edges: [], unresolvedRefs: [] });
        continue;
      }
      results.push(this.parseFile(file, content));
    }

    return results;
  }
}

// ---------------------------------------------------------------------------
// Convenience helpers
// ---------------------------------------------------------------------------

/**
 * Merge multiple ParseResults into a single combined result.
 * Useful when indexing an entire repo and you want one flat list.
 */
export function mergeParseResults(results: ParseResult[]): ParseResult {
  const symbols: ParsedSymbol[] = [];
  const edges: ParsedEdge[] = [];
  const unresolvedRefs: UnresolvedReference[] = [];

  for (const r of results) {
    symbols.push(...r.symbols);
    edges.push(...r.edges);
    unresolvedRefs.push(...r.unresolvedRefs);
  }

  return { symbols, edges, unresolvedRefs };
}
