import type { ParsedSymbol, ParsedEdge, UnresolvedReference } from '../parser.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PythonExtractResult {
  symbols: ParsedSymbol[];
  edges: ParsedEdge[];
  unresolvedRefs: UnresolvedReference[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let idCounter = 0;
function nextId(prefix: string): string {
  return `py_${prefix}_${++idCounter}`;
}

export function resetIdCounter(): void {
  idCounter = 0;
}

function lineNumberAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i++) {
    if (content[i] === '\n') line++;
  }
  return line;
}

function colNumberAt(content: string, index: number): number {
  let col = 0;
  for (let i = index; i >= 0; i--) {
    if (content[i] === '\n' || i === 0) {
      col = index - i;
      break;
    }
  }
  return col;
}

/** Get the indentation level (number of leading spaces) of a line. */
function indentOf(line: string): number {
  const match = line.match(/^(\s*)/);
  return match ? match[1].length : 0;
}

/**
 * Find the end line of a Python block starting at `startLine` (1-based).
 * The block ends when a line with indentation <= the block's indentation is
 * encountered (or EOF).
 */
function findPythonBlockEnd(lines: string[], startLine: number): number {
  const blockIndent = indentOf(lines[startLine - 1] || '');
  let endLine = startLine;

  for (let i = startLine; i < lines.length; i++) {
    const line = lines[i];
    // Skip blank lines and comment-only lines
    if (line.trim() === '' || line.trim().startsWith('#')) {
      endLine = i + 1;
      continue;
    }
    const currentIndent = indentOf(line);
    if (currentIndent <= blockIndent) {
      break;
    }
    endLine = i + 1;
  }
  return endLine;
}

/** Extract a docstring (triple-quoted string) starting at a given line. */
function extractPythonDocstring(lines: string[], startLine: number): string | undefined {
  // Look at the first non-empty line after startLine
  for (let i = startLine; i < Math.min(startLine + 3, lines.length); i++) {
    const trimmed = lines[i].trim();
    if (trimmed === '') continue;

    // Check for triple-quoted string
    const tripleMatch = trimmed.match(/^(?:"""|''')([\s\S]*)/);
    if (tripleMatch) {
      const quote = trimmed.slice(0, 3);
      // Check if it closes on the same line
      const closeIdx = trimmed.indexOf(quote, 3);
      if (closeIdx >= 0) {
        return trimmed.slice(3, closeIdx).trim();
      }
      // Multi-line docstring
      const docLines: string[] = [trimmed.slice(3)];
      for (let j = i + 1; j < lines.length; j++) {
        const closePos = lines[j].indexOf(quote);
        if (closePos >= 0) {
          docLines.push(lines[j].slice(0, closePos));
          break;
        }
        docLines.push(lines[j]);
      }
      return docLines.join('\n').trim();
    }
    break; // First non-empty line is not a docstring
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Regex patterns
// ---------------------------------------------------------------------------

// import foo / from foo import bar
const RE_IMPORT = /^(?:import\s+([\w.]+)|from\s+([\w.]+)\s+import\s+(.+))/gm;

// class Name(Base1, Base2):
const RE_CLASS = /^(\s*)class\s+(\w+)\s*(?:\(([^)]*)\))?\s*:/gm;

// def name(params):  (including async def)
const RE_FUNCTION = /^(\s*)(?:async\s+)?def\s+(\w+)\s*\(([^)]*)\)/gm;

// Decorators: @decorator
const RE_DECORATOR = /^(\s*)@(\w+(?:\.\w+)*(?:\([^)]*\))?)/gm;

// Function calls: identifier(
const RE_CALL = /\b([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)*)\s*\(/g;

// Type annotations in variable assignments: x: SomeType = ...
const RE_TYPE_ANNOTATION = /\b([A-Z]\w*(?:\.\w+)*)\b/g;

// ---------------------------------------------------------------------------
// Main extraction
// ---------------------------------------------------------------------------

export function extractPython(
  filePath: string,
  content: string,
  language: string = 'python',
): PythonExtractResult {
  const symbols: ParsedSymbol[] = [];
  const edges: ParsedEdge[] = [];
  const unresolvedRefs: UnresolvedReference[] = [];

  const lines = content.split('\n');

  // Track class scopes for method parent assignment
  const classScopes: { id: string; name: string; startLine: number; endLine: number; indent: number }[] = [];

  // -----------------------------------------------------------------------
  // 1. Parse imports
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_IMPORT.lastIndex = 0;
    while ((m = RE_IMPORT.exec(content)) !== null) {
      const moduleName = m[1] || m[2];
      if (!moduleName) continue;
      const line = lineNumberAt(content, m.index);
      const col = colNumberAt(content, m.index);

      unresolvedRefs.push({
        fromNodeId: `file:${filePath}`,
        referenceName: moduleName,
        referenceKind: 'include',
        context: m[0].trim(),
      });

      edges.push({
        sourceId: `file:${filePath}`,
        targetId: `import:${moduleName}`,
        kind: 'includes',
        filePath,
        line,
        col,
      });
    }
  }

  // -----------------------------------------------------------------------
  // 2. Parse class definitions
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_CLASS.lastIndex = 0;
    while ((m = RE_CLASS.exec(content)) !== null) {
      const indent = m[1].length;
      const name = m[2];
      const basesStr = m[3];
      const line = lineNumberAt(content, m.index);
      const col = colNumberAt(content, m.index);
      const endLine = findPythonBlockEnd(lines, line);
      const docstring = extractPythonDocstring(lines, line);

      // Collect decorators above this class
      const decorators: string[] = [];
      for (let i = line - 2; i >= 0; i--) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith('@')) {
          decorators.unshift(trimmed);
        } else if (trimmed === '') {
          continue;
        } else {
          break;
        }
      }

      const sym: ParsedSymbol = {
        id: nextId('cls'),
        kind: 'class',
        name,
        qualifiedName: name,
        filePath,
        language,
        startLine: line,
        endLine,
        startCol: col,
        endCol: 0,
        signature: m[0].trim(),
        docstring,
        visibility: 'public',
        isExported: true,
        isVirtual: false,
        isAbstract: decorators.some((d) => d.includes('abstractmethod') || d.includes('ABC')),
        isStatic: false,
        isConst: false,
      };
      symbols.push(sym);
      classScopes.push({ id: sym.id, name, startLine: line, endLine, indent });

      // Inheritance edges
      if (basesStr) {
        const bases = basesStr.split(',').map((b) => b.trim()).filter(Boolean);
        for (const base of bases) {
          // Skip common non-class bases
          if (['object', 'Protocol', 'ABC', 'Enum', 'NamedTuple', 'TypedDict'].includes(base)) {
            continue;
          }
          edges.push({
            sourceId: sym.id,
            targetId: `type:${base}`,
            kind: 'extends',
            filePath,
            line,
            col,
          });
          unresolvedRefs.push({
            fromNodeId: sym.id,
            referenceName: base,
            referenceKind: 'type_ref',
            context: `class ${name}(${base})`,
          });
        }
      }
    }
  }

  // -----------------------------------------------------------------------
  // 3. Parse function / method definitions
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_FUNCTION.lastIndex = 0;
    while ((m = RE_FUNCTION.exec(content)) !== null) {
      const indent = m[1].length;
      const name = m[2];
      const params = m[3] || '';
      const line = lineNumberAt(content, m.index);
      const col = colNumberAt(content, m.index);
      const endLine = findPythonBlockEnd(lines, line);
      const docstring = extractPythonDocstring(lines, line);

      // Collect decorators
      const decorators: string[] = [];
      for (let i = line - 2; i >= 0; i--) {
        const trimmed = lines[i].trim();
        if (trimmed.startsWith('@')) {
          decorators.unshift(trimmed);
        } else if (trimmed === '') {
          continue;
        } else {
          break;
        }
      }

      // Determine if this is a method (inside a class)
      let parentId: string | undefined;
      let parentName: string | undefined;
      for (const cs of classScopes) {
        if (line > cs.startLine && line <= cs.endLine && indent > cs.indent) {
          parentId = cs.id;
          parentName = cs.name;
        }
      }

      const isMethod = !!parentId;
      const isStatic = decorators.some((d) => d.includes('staticmethod'));
      const isClassMethod = decorators.some((d) => d.includes('classmethod'));
      const isAbstract = decorators.some((d) => d.includes('abstractmethod'));
      const isProperty = decorators.some((d) => d.includes('property'));

      // Determine visibility from name convention
      let visibility = 'public';
      if (name.startsWith('__') && !name.endsWith('__')) visibility = 'private';
      else if (name.startsWith('_')) visibility = 'protected';

      const qName = isMethod ? `${parentName}.${name}` : name;

      const sym: ParsedSymbol = {
        id: nextId(isMethod ? 'method' : 'func'),
        kind: isMethod ? 'method' : 'function',
        name,
        qualifiedName: qName,
        filePath,
        language,
        startLine: line,
        endLine,
        startCol: col,
        endCol: 0,
        signature: `def ${name}(${params})`,
        docstring,
        visibility,
        isExported: !name.startsWith('_'),
        isVirtual: isMethod && !isStatic,
        isAbstract,
        isStatic: isStatic || isClassMethod,
        isConst: isProperty,
        parentId,
      };
      symbols.push(sym);

      if (parentId) {
        edges.push({
          sourceId: parentId,
          targetId: sym.id,
          kind: 'contains',
          filePath,
          line,
          col,
        });
      }
    }
  }

  // -----------------------------------------------------------------------
  // 4. Detect function calls
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_CALL.lastIndex = 0;
    const knownNames = new Set(symbols.map((s) => s.name));

    while ((m = RE_CALL.exec(content)) !== null) {
      const callName = m[1];
      const line = lineNumberAt(content, m.index);
      const col = colNumberAt(content, m.index);

      // Skip keywords and built-ins
      if (
        ['if', 'for', 'while', 'with', 'return', 'print', 'len', 'range', 'type', 'isinstance', 'issubclass', 'super', 'getattr', 'setattr', 'hasattr', 'delattr', 'callable', 'iter', 'next', 'open', 'input', 'format', 'repr', 'str', 'int', 'float', 'bool', 'list', 'dict', 'set', 'tuple', 'enumerate', 'zip', 'map', 'filter', 'sorted', 'reversed', 'any', 'all', 'min', 'max', 'sum', 'abs', 'round', 'hash', 'id', 'vars', 'dir', 'globals', 'locals', 'exec', 'eval', 'compile', 'assert', 'raise', 'yield', 'lambda', 'class', 'def', 'import', 'from', 'as', 'in', 'not', 'and', 'or', 'is', 'None', 'True', 'False'].includes(callName)
      ) {
        continue;
      }

      // Find enclosing function/method
      let callerSymbol: ParsedSymbol | undefined;
      for (const sym of symbols) {
        if (
          (sym.kind === 'function' || sym.kind === 'method') &&
          line >= sym.startLine &&
          line <= sym.endLine
        ) {
          callerSymbol = sym;
        }
      }

      const callerId = callerSymbol ? callerSymbol.id : `file:${filePath}`;
      const baseName = callName.split('.').pop()!;

      if (knownNames.has(baseName)) {
        const target = symbols.find((s) => s.name === baseName);
        if (target && target.id !== callerId) {
          edges.push({
            sourceId: callerId,
            targetId: target.id,
            kind: 'calls',
            filePath,
            line,
            col,
          });
        }
      } else {
        unresolvedRefs.push({
          fromNodeId: callerId,
          referenceName: callName,
          referenceKind: 'call',
          context: `call at line ${line}`,
        });
      }
    }
  }

  return { symbols, edges, unresolvedRefs };
}
