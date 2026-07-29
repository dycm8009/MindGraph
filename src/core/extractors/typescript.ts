import type { ParsedSymbol, ParsedEdge, UnresolvedReference } from '../parser.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TypeScriptExtractResult {
  symbols: ParsedSymbol[];
  edges: ParsedEdge[];
  unresolvedRefs: UnresolvedReference[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let idCounter = 0;
function nextId(prefix: string): string {
  return `ts_${prefix}_${++idCounter}`;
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

function findBlockEnd(content: string, openBraceIdx: number): number {
  let depth = 0;
  for (let i = openBraceIdx; i < content.length; i++) {
    if (content[i] === '{') depth++;
    else if (content[i] === '}') {
      depth--;
      if (depth === 0) return lineNumberAt(content, i);
    }
  }
  return lineNumberAt(content, content.length - 1);
}

function stripComments(source: string): string {
  let result = source.replace(/\/\*[\s\S]*?\*\//g, (match) =>
    match.replace(/[^\n]/g, ' '),
  );
  result = result.replace(/(?<!:)\/\/[^\n]*/g, '');
  return result;
}

function extractDocstring(content: string, beforeIndex: number): string | undefined {
  const preceding = content.slice(Math.max(0, beforeIndex - 2000), beforeIndex);
  const blockMatch = preceding.match(/\/\*\*([\s\S]*?)\*\/\s*$/);
  if (blockMatch) {
    return blockMatch[1]
      .split('\n')
      .map((l) => l.replace(/^\s*\*\s?/, '').trim())
      .filter(Boolean)
      .join('\n');
  }
  const lines = preceding.split('\n');
  const commentLines: string[] = [];
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (trimmed.startsWith('//')) {
      commentLines.unshift(trimmed.replace(/^\/\/\s?/, ''));
    } else if (trimmed === '') {
      continue;
    } else {
      break;
    }
  }
  if (commentLines.length > 0) return commentLines.join('\n');
  return undefined;
}

// ---------------------------------------------------------------------------
// Regex patterns
// ---------------------------------------------------------------------------

// import ... from '...'  /  import '...'  /  require('...')
const RE_IMPORT =
  /(?:import\s+(?:[\s\S]*?)\s+from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"]|(?:const|let|var)\s+\w+\s*=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\))/g;

// export (default)? (async)? function name(params)
const RE_FUNCTION =
  /(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+(\w+)\s*(?:<[^>]*>)?\s*\(([^)]*)\)/g;

// export (default)? class Name extends Base implements IFace {
const RE_CLASS =
  /(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+(\w+)(?:\s+extends\s+([\w.<>]+))?(?:\s+implements\s+([\w.<>,\s]+))?\s*\{/g;

// interface Name extends Base {
const RE_INTERFACE =
  /(?:export\s+)?interface\s+(\w+)(?:\s+extends\s+([\w.<>,\s]+))?\s*\{/g;

// type Name = ...
const RE_TYPE_ALIAS = /(?:export\s+)?type\s+(\w+)(?:\s*<[^>]*>)?\s*=\s*/g;

// enum Name {
const RE_ENUM = /(?:export\s+)?(?:const\s+)?enum\s+(\w+)\s*\{/g;

// Method inside a class: name(params) { or get/set name() {
const RE_METHOD =
  /(?:(?:public|private|protected|static|async|abstract|readonly|override)\s+)*(?:get\s+|set\s+)?(\w+)\s*(?:<[^>]*>)?\s*\(([^)]*)\)\s*(?::\s*[\w.<>\[\]|&\s]+)?\s*\{/g;

// Function calls: identifier(
const RE_CALL = /\b([a-zA-Z_$][\w$]*(?:\.[a-zA-Z_$][\w$]*)*)\s*\(/g;

// ---------------------------------------------------------------------------
// Main extraction
// ---------------------------------------------------------------------------

export function extractTypeScript(
  filePath: string,
  content: string,
  language: string = 'typescript',
): TypeScriptExtractResult {
  const symbols: ParsedSymbol[] = [];
  const edges: ParsedEdge[] = [];
  const unresolvedRefs: UnresolvedReference[] = [];

  const stripped = stripComments(content);

  // Track class scopes for method parent assignment
  const classScopes: { id: string; name: string; startLine: number; endLine: number }[] = [];

  // -----------------------------------------------------------------------
  // 1. Parse imports
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_IMPORT.lastIndex = 0;
    while ((m = RE_IMPORT.exec(content)) !== null) {
      const importPath = m[1] || m[2] || m[3];
      if (!importPath) continue;
      const line = lineNumberAt(content, m.index);
      const col = colNumberAt(content, m.index);

      unresolvedRefs.push({
        fromNodeId: `file:${filePath}`,
        referenceName: importPath,
        referenceKind: 'include',
        context: 'import',
      });

      edges.push({
        sourceId: `file:${filePath}`,
        targetId: `import:${importPath}`,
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
    while ((m = RE_CLASS.exec(stripped)) !== null) {
      const name = m[1];
      const extendsClause = m[2];
      const implementsClause = m[3];
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);
      const braceIdx = stripped.indexOf('{', m.index + m[0].length - 1);
      const endLine = braceIdx >= 0 ? findBlockEnd(stripped, braceIdx) : line;
      const docstring = extractDocstring(content, m.index);

      const isExported = /export\s+/.test(
        content.slice(Math.max(0, m.index - 20), m.index + m[0].length),
      );
      const isAbstract = /abstract\s+class/.test(
        stripped.slice(Math.max(0, m.index - 20), m.index + m[0].length),
      );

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
        signature: m[0].replace(/\{$/, '').trim(),
        docstring,
        visibility: 'public',
        isExported,
        isVirtual: false,
        isAbstract,
        isStatic: false,
        isConst: false,
      };
      symbols.push(sym);
      classScopes.push({ id: sym.id, name, startLine: line, endLine });

      // Inheritance edge
      if (extendsClause) {
        const baseName = extendsClause.replace(/<.*>/, '').trim();
        edges.push({
          sourceId: sym.id,
          targetId: `type:${baseName}`,
          kind: 'extends',
          filePath,
          line,
          col,
        });
        unresolvedRefs.push({
          fromNodeId: sym.id,
          referenceName: baseName,
          referenceKind: 'type_ref',
          context: `extends ${extendsClause}`,
        });
      }

      // Implements edges
      if (implementsClause) {
        const ifaces = implementsClause.split(',').map((s) => s.replace(/<.*>/, '').trim());
        for (const iface of ifaces) {
          edges.push({
            sourceId: sym.id,
            targetId: `type:${iface}`,
            kind: 'implements',
            filePath,
            line,
            col,
          });
          unresolvedRefs.push({
            fromNodeId: sym.id,
            referenceName: iface,
            referenceKind: 'type_ref',
            context: `implements ${iface}`,
          });
        }
      }
    }
  }

  // -----------------------------------------------------------------------
  // 3. Parse interface definitions
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_INTERFACE.lastIndex = 0;
    while ((m = RE_INTERFACE.exec(stripped)) !== null) {
      const name = m[1];
      const extendsClause = m[2];
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);
      const braceIdx = stripped.indexOf('{', m.index + m[0].length - 1);
      const endLine = braceIdx >= 0 ? findBlockEnd(stripped, braceIdx) : line;
      const docstring = extractDocstring(content, m.index);
      const isExported = /export\s+/.test(
        content.slice(Math.max(0, m.index - 20), m.index + m[0].length),
      );

      const sym: ParsedSymbol = {
        id: nextId('iface'),
        kind: 'interface',
        name,
        qualifiedName: name,
        filePath,
        language,
        startLine: line,
        endLine,
        startCol: col,
        endCol: 0,
        signature: m[0].replace(/\{$/, '').trim(),
        docstring,
        visibility: 'public',
        isExported,
        isVirtual: false,
        isAbstract: true,
        isStatic: false,
        isConst: false,
      };
      symbols.push(sym);

      if (extendsClause) {
        const bases = extendsClause.split(',').map((s) => s.replace(/<.*>/, '').trim());
        for (const base of bases) {
          edges.push({
            sourceId: sym.id,
            targetId: `type:${base}`,
            kind: 'extends',
            filePath,
            line,
            col,
          });
        }
      }
    }
  }

  // -----------------------------------------------------------------------
  // 4. Parse type aliases
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_TYPE_ALIAS.lastIndex = 0;
    while ((m = RE_TYPE_ALIAS.exec(stripped)) !== null) {
      const name = m[1];
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);
      const isExported = /export\s+/.test(
        content.slice(Math.max(0, m.index - 20), m.index + m[0].length),
      );

      const sym: ParsedSymbol = {
        id: nextId('type'),
        kind: 'type',
        name,
        qualifiedName: name,
        filePath,
        language,
        startLine: line,
        endLine: line,
        startCol: col,
        endCol: col + m[0].length,
        signature: m[0].trim(),
        isExported,
        isVirtual: false,
        isAbstract: false,
        isStatic: false,
        isConst: false,
      };
      symbols.push(sym);
    }
  }

  // -----------------------------------------------------------------------
  // 5. Parse enum definitions
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_ENUM.lastIndex = 0;
    while ((m = RE_ENUM.exec(stripped)) !== null) {
      const name = m[1];
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);
      const braceIdx = stripped.indexOf('{', m.index + m[0].length - 1);
      const endLine = braceIdx >= 0 ? findBlockEnd(stripped, braceIdx) : line;
      const isExported = /export\s+/.test(
        content.slice(Math.max(0, m.index - 20), m.index + m[0].length),
      );

      const sym: ParsedSymbol = {
        id: nextId('enum'),
        kind: 'enum',
        name,
        qualifiedName: name,
        filePath,
        language,
        startLine: line,
        endLine,
        startCol: col,
        endCol: 0,
        signature: m[0].replace(/\{$/, '').trim(),
        isExported,
        isVirtual: false,
        isAbstract: false,
        isStatic: false,
        isConst: false,
      };
      symbols.push(sym);
    }
  }

  // -----------------------------------------------------------------------
  // 6. Parse standalone functions
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_FUNCTION.lastIndex = 0;
    while ((m = RE_FUNCTION.exec(stripped)) !== null) {
      const name = m[1];
      const params = m[2] || '';
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);
      const docstring = extractDocstring(content, m.index);
      const isExported = /export\s+/.test(
        content.slice(Math.max(0, m.index - 20), m.index + m[0].length),
      );

      // Find the opening brace to determine end line
      const braceSearchStart = m.index + m[0].length;
      const braceIdx = stripped.indexOf('{', braceSearchStart);
      const endLine = braceIdx >= 0 ? findBlockEnd(stripped, braceIdx) : line;

      const sym: ParsedSymbol = {
        id: nextId('func'),
        kind: 'function',
        name,
        qualifiedName: name,
        filePath,
        language,
        startLine: line,
        endLine,
        startCol: col,
        endCol: 0,
        signature: `function ${name}(${params})`,
        docstring,
        visibility: 'public',
        isExported,
        isVirtual: false,
        isAbstract: false,
        isStatic: false,
        isConst: false,
      };
      symbols.push(sym);
    }
  }

  // -----------------------------------------------------------------------
  // 7. Parse methods inside classes
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_METHOD.lastIndex = 0;
    while ((m = RE_METHOD.exec(stripped)) !== null) {
      const name = m[1];
      const params = m[2] || '';
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);

      // Skip constructor-like false positives and keywords
      if (['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'class', 'new'].includes(name)) {
        continue;
      }

      // Find enclosing class
      let parentId: string | undefined;
      let parentName: string | undefined;
      for (const cs of classScopes) {
        if (line >= cs.startLine && line <= cs.endLine) {
          parentId = cs.id;
          parentName = cs.name;
        }
      }

      // Only treat as method if inside a class
      if (!parentId) continue;

      const prefix = stripped.slice(Math.max(0, m.index - 60), m.index);
      const isStatic = /\bstatic\s+$/.test(prefix) || /\bstatic\s+/.test(prefix);
      const isAbstract = /\babstract\s+/.test(prefix);
      const visibilityMatch = prefix.match(/\b(public|private|protected)\s+/);
      const visibility = visibilityMatch ? visibilityMatch[1] : 'public';

      const braceIdx = stripped.indexOf('{', m.index + m[0].length - 1);
      const endLine = braceIdx >= 0 ? findBlockEnd(stripped, braceIdx) : line;
      const docstring = extractDocstring(content, m.index);

      const sym: ParsedSymbol = {
        id: nextId('method'),
        kind: 'method',
        name,
        qualifiedName: `${parentName}.${name}`,
        filePath,
        language,
        startLine: line,
        endLine,
        startCol: col,
        endCol: 0,
        signature: `${name}(${params})`,
        docstring,
        visibility,
        isExported: true,
        isVirtual: false,
        isAbstract,
        isStatic,
        isConst: false,
        parentId,
      };
      symbols.push(sym);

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

  // -----------------------------------------------------------------------
  // 8. Detect function calls
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_CALL.lastIndex = 0;
    const knownNames = new Set(symbols.map((s) => s.name));

    while ((m = RE_CALL.exec(stripped)) !== null) {
      const callName = m[1];
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);

      // Skip keywords and built-ins
      if (
        ['if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'new', 'delete', 'throw', 'import', 'require', 'console', 'Promise', 'Array', 'Object', 'String', 'Number', 'Boolean', 'Symbol', 'Math', 'JSON', 'Date', 'RegExp', 'Error', 'Map', 'Set', 'WeakMap', 'WeakSet'].includes(callName)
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
