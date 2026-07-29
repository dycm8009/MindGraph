import type { ParsedSymbol, ParsedEdge, UnresolvedReference } from '../parser.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface CppExtractResult {
  symbols: ParsedSymbol[];
  edges: ParsedEdge[];
  unresolvedRefs: UnresolvedReference[];
}

interface NamespaceScope {
  name: string;
  startLine: number;
  endLine: number;
}

interface ClassScope {
  id: string;
  name: string;
  qualifiedName: string;
  startLine: number;
  endLine: number;
  visibility: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let idCounter = 0;
function nextId(prefix: string): string {
  return `${prefix}_${++idCounter}`;
}

/** Reset the ID counter (useful for tests). */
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

/** Find the end line of a brace-delimited block starting at `openBraceIdx`. */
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

/** Strip single-line and multi-line comments from source. */
function stripComments(source: string): string {
  // Remove multi-line comments
  let result = source.replace(/\/\*[\s\S]*?\*\//g, (match) => {
    // Preserve newlines so line numbers stay correct
    return match.replace(/[^\n]/g, ' ');
  });
  // Remove single-line comments (but not URLs like http://)
  result = result.replace(/(?<!:)\/\/[^\n]*/g, '');
  return result;
}

/** Extract docstring / comment block immediately preceding a position. */
function extractDocstring(content: string, beforeIndex: number): string | undefined {
  // Look backwards for a /** ... */ or // comment block
  const preceding = content.slice(Math.max(0, beforeIndex - 2000), beforeIndex);

  // Try /** ... */ first
  const blockMatch = preceding.match(/\/\*\*([\s\S]*?)\*\/\s*$/);
  if (blockMatch) {
    return blockMatch[1]
      .split('\n')
      .map((l) => l.replace(/^\s*\*\s?/, '').trim())
      .filter(Boolean)
      .join('\n');
  }

  // Try consecutive // lines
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

/** Build a qualified name from namespace stack + name. */
function qualifiedName(namespaces: string[], name: string): string {
  return [...namespaces, name].join('::');
}

// ---------------------------------------------------------------------------
// Regex patterns
// ---------------------------------------------------------------------------

// Preprocessor: #include "..." or #include <...>
const RE_INCLUDE = /^[ \t]*#\s*include\s+([<"])([^>"]+)[>"]/gm;

// #define MACRO_NAME or #define MACRO_NAME(args)
const RE_MACRO = /^[ \t]*#\s*define\s+(\w+)(\([^)]*\))?/gm;

// namespace foo { ... }  (also nested: namespace foo::bar)
const RE_NAMESPACE = /\bnamespace\s+([\w:]+)\s*\{/g;

// Forward declarations: class Foo; struct Bar;
const RE_FORWARD_DECL = /\b(class|struct)\s+(\w+)\s*;/g;

// class/struct definition with optional inheritance and template prefix
const RE_CLASS =
  /(?:template\s*<[^>]*>\s*)?(?:__attribute__\s*\(\([^)]*\)\)\s*)?(class|struct)\s+(?:__attribute__\s*\(\([^)]*\)\)\s*)?(\w+)(?:\s*(?:final|sealed))?\s*(?::\s*([^{;]+))?\s*\{/g;

// enum / enum class
const RE_ENUM = /\b(enum)\s+(class\s+)?(\w+)\s*(?::\s*\w+)?\s*\{/g;

// typedef and using declarations
const RE_TYPEDEF = /\btypedef\s+(.+?)\s+(\w+)\s*;/g;
const RE_USING = /\busing\s+(\w+)\s*=\s*(.+?)\s*;/g;

// Function / method definition (heuristic)
// Matches: [template<...>] [qualifiers] return_type [qualifiers] name(params) [qualifiers] {
const RE_FUNCTION = new RegExp(
  [
    // optional template prefix
    '(?:template\\s*<[^>]*>\\s*)?',
    // start of line or after } or ; or access specifier
    '(?:^|[;{}]|public:|private:|protected:)',
    // optional leading whitespace / newline
    '\\s*',
    // capture group 1: everything before the function name (return type + qualifiers)
    '(',
    // qualifiers that may appear before return type
    '(?:(?:virtual|static|inline|explicit|constexpr|extern|friend|const|volatile|mutable)\\s+)*',
    // return type (can be multi-word, templated, pointer/ref)
    '(?:[\\w:]+(?:\\s*<[^>]*>)?(?:\\s*[*&])?\\s+)?',
    ')',
    // capture group 2: function name (possibly qualified like Foo::bar)
    '([~]?[\\w]+(?:::[\\w~]+)*)',
    // capture group 3: parameter list
    '\\s*\\(([^)]*)\\)',
    // optional trailing qualifiers
    '\\s*((?:const\\s*)?(?:override\\s*)?(?:noexcept\\s*)?(?:final\\s*)?)',
    // opening brace (definition, not declaration)
    '\\s*\\{',
  ].join(''),
  'gm',
);

// Function calls: identifier(  — simple heuristic
const RE_CALL = /\b([a-zA-Z_]\w*(?:::[a-zA-Z_]\w*)*)\s*\(/g;

// Type references in variable declarations, parameters, etc.
const RE_TYPE_REF = /\b([A-Z][a-zA-Z0-9_]*(?:::[A-Z][a-zA-Z0-9_]*)*)\b/g;

// ---------------------------------------------------------------------------
// Main extraction
// ---------------------------------------------------------------------------

export function extractCpp(
  filePath: string,
  content: string,
  language: string = 'cpp',
): CppExtractResult {
  const symbols: ParsedSymbol[] = [];
  const edges: ParsedEdge[] = [];
  const unresolvedRefs: UnresolvedReference[] = [];

  const stripped = stripComments(content);
  const lines = content.split('\n');

  // Track namespace scopes for qualified names
  const namespaceStack: NamespaceScope[] = [];
  const activeNamespaces: string[] = [];

  // Track class scopes
  const classStack: ClassScope[] = [];

  // -----------------------------------------------------------------------
  // 1. Parse namespaces to build scope information
  // -----------------------------------------------------------------------
  const namespaceRanges: { name: string; startLine: number; endLine: number }[] = [];
  {
    let m: RegExpExecArray | null;
    RE_NAMESPACE.lastIndex = 0;
    while ((m = RE_NAMESPACE.exec(stripped)) !== null) {
      const name = m[1];
      const startLine = lineNumberAt(stripped, m.index);
      const braceIdx = stripped.indexOf('{', m.index + m[0].length - 1);
      const endLine = braceIdx >= 0 ? findBlockEnd(stripped, braceIdx) : startLine;
      namespaceRanges.push({ name, startLine, endLine });

      // Handle nested namespace syntax: namespace foo::bar
      const parts = name.split('::');
      const sym: ParsedSymbol = {
        id: nextId('ns'),
        kind: 'namespace',
        name: parts[parts.length - 1],
        qualifiedName: name,
        filePath,
        language,
        startLine,
        endLine,
        startCol: colNumberAt(stripped, m.index),
        endCol: 0,
        isExported: true,
        isVirtual: false,
        isAbstract: false,
        isStatic: false,
        isConst: false,
      };
      symbols.push(sym);
    }
  }

  /** Get the active namespace qualifiers for a given line. */
  function namespacesAtLine(line: number): string[] {
    const result: string[] = [];
    for (const ns of namespaceRanges) {
      if (line >= ns.startLine && line <= ns.endLine) {
        result.push(...ns.name.split('::'));
      }
    }
    return result;
  }

  // -----------------------------------------------------------------------
  // 2. Parse #include directives
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_INCLUDE.lastIndex = 0;
    while ((m = RE_INCLUDE.exec(content)) !== null) {
      const isSystem = m[1] === '<';
      const includePath = m[2];
      const line = lineNumberAt(content, m.index);
      const col = colNumberAt(content, m.index);

      // Create an unresolved reference for the include
      unresolvedRefs.push({
        fromNodeId: `file:${filePath}`,
        referenceName: includePath,
        referenceKind: 'include',
        context: isSystem ? 'system' : 'local',
      });

      // Also record as an edge placeholder (will be resolved later)
      edges.push({
        sourceId: `file:${filePath}`,
        targetId: `include:${includePath}`,
        kind: 'includes',
        filePath,
        line,
        col,
      });
    }
  }

  // -----------------------------------------------------------------------
  // 3. Parse #define macros
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_MACRO.lastIndex = 0;
    while ((m = RE_MACRO.exec(stripped)) !== null) {
      const name = m[1];
      const params = m[2]; // e.g. "(x, y)" or undefined
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);
      const nsParts = namespacesAtLine(line);

      const sym: ParsedSymbol = {
        id: nextId('macro'),
        kind: 'macro',
        name,
        qualifiedName: qualifiedName(nsParts, name),
        filePath,
        language,
        startLine: line,
        endLine: line,
        startCol: col,
        endCol: col + m[0].length,
        signature: params ? `${name}${params}` : name,
        isExported: true,
        isVirtual: false,
        isAbstract: false,
        isStatic: false,
        isConst: false,
      };
      symbols.push(sym);
    }
  }

  // -----------------------------------------------------------------------
  // 4. Parse class / struct definitions
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_CLASS.lastIndex = 0;
    while ((m = RE_CLASS.exec(stripped)) !== null) {
      const kind = m[1]; // 'class' or 'struct'
      const name = m[2];
      const inheritanceStr = m[3]; // e.g. "public Base, protected IFace"
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);
      const nsParts = namespacesAtLine(line);
      const qName = qualifiedName(nsParts, name);

      const braceIdx = stripped.indexOf('{', m.index + m[0].length - 1);
      const endLine = braceIdx >= 0 ? findBlockEnd(stripped, braceIdx) : line;

      const docstring = extractDocstring(content, m.index);

      // Detect template params
      const preceding = stripped.slice(Math.max(0, m.index - 200), m.index);
      const templateMatch = preceding.match(/template\s*<([^>]*)>\s*$/);
      const templateParams = templateMatch ? templateMatch[1].trim() : undefined;

      const defaultVisibility = kind === 'class' ? 'private' : 'public';

      const sym: ParsedSymbol = {
        id: nextId(kind === 'class' ? 'cls' : 'struct'),
        kind,
        name,
        qualifiedName: qName,
        filePath,
        language,
        startLine: line,
        endLine,
        startCol: col,
        endCol: 0,
        signature: m[0].replace(/\{$/, '').trim(),
        docstring,
        visibility: defaultVisibility,
        isExported: true,
        isVirtual: false,
        isAbstract: false,
        isStatic: false,
        isConst: false,
        templateParams,
      };
      symbols.push(sym);

      // Track class scope for member extraction
      classStack.push({
        id: sym.id,
        name,
        qualifiedName: qName,
        startLine: line,
        endLine,
        visibility: defaultVisibility,
      });

      // Parse inheritance
      if (inheritanceStr) {
        const bases = inheritanceStr.split(',').map((b) => b.trim());
        for (const base of bases) {
          // Parse "public BaseClass" or "virtual public Base"
          const baseMatch = base.match(
            /(?:(virtual)\s+)?(?:(public|protected|private)\s+)?(?:virtual\s+)?([\w:]+)/,
          );
          if (baseMatch) {
            const baseName = baseMatch[3];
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
              context: `inheritance: ${base}`,
            });
          }
        }
      }
    }
  }

  // -----------------------------------------------------------------------
  // 5. Parse enum definitions
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_ENUM.lastIndex = 0;
    while ((m = RE_ENUM.exec(stripped)) !== null) {
      const name = m[3];
      const isEnumClass = !!m[2];
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);
      const nsParts = namespacesAtLine(line);
      const braceIdx = stripped.indexOf('{', m.index + m[0].length - 1);
      const endLine = braceIdx >= 0 ? findBlockEnd(stripped, braceIdx) : line;

      const sym: ParsedSymbol = {
        id: nextId('enum'),
        kind: 'enum',
        name,
        qualifiedName: qualifiedName(nsParts, name),
        filePath,
        language,
        startLine: line,
        endLine,
        startCol: col,
        endCol: 0,
        signature: m[0].replace(/\{$/, '').trim(),
        isExported: true,
        isVirtual: false,
        isAbstract: false,
        isStatic: false,
        isConst: false,
      };
      symbols.push(sym);
    }
  }

  // -----------------------------------------------------------------------
  // 6. Parse typedef / using declarations
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_TYPEDEF.lastIndex = 0;
    while ((m = RE_TYPEDEF.exec(stripped)) !== null) {
      const targetType = m[1].trim();
      const aliasName = m[2];
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);
      const nsParts = namespacesAtLine(line);

      const sym: ParsedSymbol = {
        id: nextId('typedef'),
        kind: 'typedef',
        name: aliasName,
        qualifiedName: qualifiedName(nsParts, aliasName),
        filePath,
        language,
        startLine: line,
        endLine: line,
        startCol: col,
        endCol: col + m[0].length,
        signature: m[0].trim(),
        returnType: targetType,
        isExported: true,
        isVirtual: false,
        isAbstract: false,
        isStatic: false,
        isConst: false,
      };
      symbols.push(sym);
    }

    RE_USING.lastIndex = 0;
    while ((m = RE_USING.exec(stripped)) !== null) {
      const aliasName = m[1];
      const targetType = m[2].trim();
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);
      const nsParts = namespacesAtLine(line);

      // Skip "using namespace foo;" — only match "using X = Y;"
      if (targetType === 'namespace') continue;

      const sym: ParsedSymbol = {
        id: nextId('typedef'),
        kind: 'typedef',
        name: aliasName,
        qualifiedName: qualifiedName(nsParts, aliasName),
        filePath,
        language,
        startLine: line,
        endLine: line,
        startCol: col,
        endCol: col + m[0].length,
        signature: m[0].trim(),
        returnType: targetType,
        isExported: true,
        isVirtual: false,
        isAbstract: false,
        isStatic: false,
        isConst: false,
      };
      symbols.push(sym);
    }
  }

  // -----------------------------------------------------------------------
  // 7. Parse forward declarations
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_FORWARD_DECL.lastIndex = 0;
    while ((m = RE_FORWARD_DECL.exec(stripped)) !== null) {
      const kind = m[1]; // class or struct
      const name = m[2];
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);
      const nsParts = namespacesAtLine(line);

      const sym: ParsedSymbol = {
        id: nextId('fwd'),
        kind,
        name,
        qualifiedName: qualifiedName(nsParts, name),
        filePath,
        language,
        startLine: line,
        endLine: line,
        startCol: col,
        endCol: col + m[0].length,
        isExported: true,
        isVirtual: false,
        isAbstract: false,
        isStatic: false,
        isConst: false,
      };
      symbols.push(sym);
    }
  }

  // -----------------------------------------------------------------------
  // 8. Parse function / method definitions
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_FUNCTION.lastIndex = 0;
    while ((m = RE_FUNCTION.exec(stripped)) !== null) {
      const prefix = m[1] || '';
      const rawName = m[2];
      const params = m[3] || '';
      const trailingQualifiers = m[4] || '';
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);

      // Skip common false positives
      const lowerName = rawName.toLowerCase();
      if (
        ['if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'else', 'do'].includes(
          lowerName,
        )
      ) {
        continue;
      }
      // Skip if the "name" is actually a keyword-like construct
      if (/^(?:new|delete|throw|using|namespace|typedef|template)$/.test(lowerName)) continue;

      const nsParts = namespacesAtLine(line);

      // Determine if this is a method (qualified name like Foo::bar)
      const nameParts = rawName.split('::');
      const funcName = nameParts[nameParts.length - 1];
      const isMethod = nameParts.length > 1;
      const className = isMethod ? nameParts.slice(0, -1).join('::') : undefined;

      // Find enclosing class from our class stack
      let parentId: string | undefined;
      let enclosingClass: ClassScope | undefined;
      for (const cs of classStack) {
        if (line >= cs.startLine && line <= cs.endLine) {
          enclosingClass = cs;
          parentId = cs.id;
        }
      }

      // If the method is explicitly qualified (Foo::bar), try to find that class
      if (isMethod && className) {
        const targetClass = symbols.find(
          (s) =>
            (s.kind === 'class' || s.kind === 'struct') &&
            (s.name === className || s.qualifiedName === className || s.qualifiedName.endsWith(`::${className}`)),
        );
        if (targetClass) parentId = targetClass.id;
      }

      // Parse qualifiers from prefix
      const isVirtual = /\bvirtual\b/.test(prefix);
      const isStatic = /\bstatic\b/.test(prefix);
      const isConst = /\bconst\b/.test(trailingQualifiers);
      const isOverride = /\boverride\b/.test(trailingQualifiers);
      const isExplicit = /\bexplicit\b/.test(prefix);
      const isAbstract = /\bvirtual\b/.test(prefix) && /=\s*0\s*;/.test(stripped.slice(m.index, m.index + m[0].length + 50));

      // Extract return type from prefix
      const returnTypeMatch = prefix.match(
        /(?:virtual\s+|static\s+|inline\s+|explicit\s+|constexpr\s+|extern\s+|friend\s+)*([\w:]+(?:\s*<[^>]*>)?(?:\s*[*&])?)\s*$/,
      );
      const returnType = returnTypeMatch ? returnTypeMatch[1].trim() : undefined;

      // Build qualified name
      let qName: string;
      if (isMethod && className) {
        qName = [...nsParts, className, funcName].join('::');
      } else if (enclosingClass) {
        qName = `${enclosingClass.qualifiedName}::${funcName}`;
      } else {
        qName = qualifiedName(nsParts, funcName);
      }

      const docstring = extractDocstring(content, m.index);

      // Build signature
      const signature = `${prefix}${rawName}(${params})${trailingQualifiers}`.trim();

      const sym: ParsedSymbol = {
        id: nextId(isMethod ? 'method' : 'func'),
        kind: isMethod ? 'method' : 'function',
        name: funcName,
        qualifiedName: qName,
        filePath,
        language,
        startLine: line,
        endLine: findBlockEnd(stripped, stripped.indexOf('{', m.index + m[0].length - 1)),
        startCol: col,
        endCol: 0,
        signature,
        docstring,
        visibility: enclosingClass ? enclosingClass.visibility : 'public',
        isExported: true,
        isVirtual: isVirtual || isOverride,
        isAbstract,
        isStatic,
        isConst,
        returnType,
        parentId,
      };
      symbols.push(sym);

      // If this is a method, create a "contains" edge from the class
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
  // 9. Detect function calls (basic heuristic)
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_CALL.lastIndex = 0;
    const knownNames = new Set(symbols.map((s) => s.name));
    const knownQualified = new Set(symbols.map((s) => s.qualifiedName));

    while ((m = RE_CALL.exec(stripped)) !== null) {
      const callName = m[1];
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);

      // Skip keywords and very short names
      if (callName.length < 2) continue;
      if (
        ['if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'else', 'do', 'new', 'delete', 'throw', 'static_cast', 'dynamic_cast', 'reinterpret_cast', 'const_cast'].includes(
          callName,
        )
      ) {
        continue;
      }

      // Find the enclosing function/method for this call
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

      // Try to resolve to a known symbol
      const baseName = callName.split('::').pop()!;
      if (knownNames.has(baseName) || knownQualified.has(callName)) {
        const target = symbols.find(
          (s) => s.qualifiedName === callName || s.name === baseName,
        );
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
        // Unresolved call reference
        unresolvedRefs.push({
          fromNodeId: callerId,
          referenceName: callName,
          referenceKind: 'call',
          context: `call at line ${line}`,
        });
      }
    }
  }

  // -----------------------------------------------------------------------
  // 10. Detect type references (basic heuristic)
  // -----------------------------------------------------------------------
  {
    let m: RegExpExecArray | null;
    RE_TYPE_REF.lastIndex = 0;
    const knownTypeNames = new Set(
      symbols
        .filter((s) => ['class', 'struct', 'enum', 'typedef'].includes(s.kind))
        .map((s) => s.name),
    );

    while ((m = RE_TYPE_REF.exec(stripped)) !== null) {
      const typeName = m[1];
      const line = lineNumberAt(stripped, m.index);
      const col = colNumberAt(stripped, m.index);

      // Skip very common false positives
      if (['String', 'Object', 'Array', 'Map', 'Set', 'List', 'Error', 'Exception', 'True', 'False', 'None'].includes(typeName)) {
        continue;
      }

      if (knownTypeNames.has(typeName)) {
        const target = symbols.find(
          (s) => s.name === typeName && ['class', 'struct', 'enum', 'typedef'].includes(s.kind),
        );
        if (target) {
          // Find enclosing symbol
          let enclosingId = `file:${filePath}`;
          for (const sym of symbols) {
            if (line >= sym.startLine && line <= sym.endLine && sym.id !== target.id) {
              enclosingId = sym.id;
            }
          }
          if (enclosingId !== target.id) {
            edges.push({
              sourceId: enclosingId,
              targetId: target.id,
              kind: 'uses',
              filePath,
              line,
              col,
            });
          }
        }
      }
    }
  }

  return { symbols, edges, unresolvedRefs };
}
