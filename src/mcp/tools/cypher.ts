import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MindGraphContext } from '../server.js';

/**
 * mindgraph_cypher — Raw graph query (Cypher-like syntax over SQLite).
 * Supports basic MATCH (n)-[r]->(m) WHERE ... RETURN ... patterns,
 * translated to SQL queries against the SQLite database.
 */
export function registerCypherTool(server: McpServer, ctx: MindGraphContext) {
  server.tool(
    'mindgraph_cypher',
    'Run a simplified Cypher-like graph query translated to SQL. Supports MATCH (n)-[r]->(m) WHERE ... RETURN ... LIMIT ...',
    {
      query: z.string().describe('Cypher-style query'),
      limit: z.number().optional().default(50).describe('Maximum rows to return'),
    },
    async ({ query, limit }) => {
      try {
        const result = translateCypherToSql(query, limit);

        if (result.error) {
          return {
            content: [{ type: 'text' as const, text: `Query parse error: ${result.error}\n\nSupported syntax:\n  MATCH (n)-[r:KIND]->(m) WHERE n.prop = value RETURN n.prop, m.prop LIMIT N\n  MATCH (n:KIND) WHERE n.name = "foo" RETURN n\n  MATCH (n)-[r]->(m) RETURN n.name, r.kind, m.name` }],
            isError: true,
          };
        }

        const rows = ctx.store.rawQuery(result.sql, result.params);

        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              sql_generated: result.sql,
              row_count: rows.length,
              rows,
            }, null, 2),
          }],
        };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: `Cypher query error: ${message}` }],
          isError: true,
        };
      }
    },
  );
}

// ---------------------------------------------------------------------------
// Simplified Cypher-to-SQL translator
// ---------------------------------------------------------------------------

interface TranslationResult {
  sql: string;
  params: unknown[];
  error?: string;
}

interface MatchPattern {
  sourceVar: string;
  sourceLabel: string | null;
  relVar: string | null;
  relType: string | null;
  targetVar: string | null;
  targetLabel: string | null;
  direction: 'out' | 'in' | 'both';
}

interface WhereClause {
  variable: string;
  property: string;
  operator: string;
  value: string | number;
}

function translateCypherToSql(cypher: string, defaultLimit: number): TranslationResult {
  const normalized = cypher.trim().replace(/\s+/g, ' ');

  // Parse MATCH clause
  const matchRegex = /MATCH\s+(.+?)(?:\s+WHERE\s+(.+?))?(?:\s+RETURN\s+(.+?))?(?:\s+LIMIT\s+(\d+))?\s*$/i;
  const matchResult = normalized.match(matchRegex);

  if (!matchResult) {
    return { sql: '', params: [], error: 'Could not parse query. Expected: MATCH ... [WHERE ...] [RETURN ...] [LIMIT n]' };
  }

  const matchClause = matchResult[1].trim();
  const whereClause = matchResult[2]?.trim() ?? null;
  const returnClause = matchResult[3]?.trim() ?? null;
  const limitClause = matchResult[4] ? parseInt(matchResult[4], 10) : defaultLimit;

  // Parse the match pattern
  const pattern = parseMatchPattern(matchClause);
  if (!pattern) {
    return { sql: '', params: [], error: `Could not parse MATCH pattern: "${matchClause}"` };
  }

  // Parse WHERE conditions
  const conditions: WhereClause[] = whereClause ? parseWhere(whereClause) : [];

  // Build SQL
  return buildSql(pattern, conditions, returnClause, limitClause);
}

function parseMatchPattern(clause: string): MatchPattern | null {
  // Pattern: (var:Label)-[rel:TYPE]->(var2:Label2)
  // or: (var:Label)<-[rel:TYPE]-(var2:Label2)
  // or: (var:Label)-[rel:TYPE]-(var2:Label2)  (both directions)
  // or: (var:Label)  (node only)

  const fullPattern = /\((\w+)(?::(\w+))?\)\s*(?:([<-])\[([\w]*)(?::([\w|]+))?\]([->])\s*)?\(?(\w+)?(?::(\w+))?\)?/;
  const match = clause.match(fullPattern);

  if (!match) {
    // Try simple node pattern: (n:Label) or (n)
    const simpleNode = /\((\w+)(?::(\w+))?\)/.exec(clause);
    if (simpleNode) {
      return {
        sourceVar: simpleNode[1],
        sourceLabel: simpleNode[2] ?? null,
        relVar: null,
        relType: null,
        targetVar: null,
        targetLabel: null,
        direction: 'out',
      };
    }
    return null;
  }

  const sourceVar = match[1];
  const sourceLabel = match[2] ?? null;
  const leftArrow = match[3]; // '<' or '-'
  const relVar = match[4] || null;
  const relType = match[5] ?? null;
  const rightArrow = match[6]; // '>' or '-'
  const targetVar = match[7] ?? null;
  const targetLabel = match[8] ?? null;

  let direction: 'out' | 'in' | 'both' = 'out';
  if (leftArrow === '<' && rightArrow === '-') direction = 'in';
  else if (leftArrow === '-' && rightArrow === '>') direction = 'out';
  else if (leftArrow === '-' && rightArrow === '-') direction = 'both';

  return { sourceVar, sourceLabel, relVar, relType, targetVar, targetLabel, direction };
}

function parseWhere(clause: string): WhereClause[] {
  const conditions: WhereClause[] = [];
  // Split on AND (case-insensitive)
  const parts = clause.split(/\s+AND\s+/i);

  for (const part of parts) {
    // var.prop operator value
    const condMatch = part.trim().match(/(\w+)\.(\w+)\s*(=|<>|!=|>=|<=|>|<|CONTAINS|STARTS WITH|ENDS WITH)\s*(.+)/i);
    if (condMatch) {
      let value: string | number = condMatch[4].trim();
      // Strip quotes
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      } else if (!isNaN(Number(value))) {
        value = Number(value);
      }

      conditions.push({
        variable: condMatch[1],
        property: condMatch[2],
        operator: condMatch[3].toUpperCase(),
        value,
      });
    }
  }

  return conditions;
}

/** Map Cypher node properties to SQL columns. */
function propToColumn(prop: string): string {
  const map: Record<string, string> = {
    name: 'name',
    kind: 'kind',
    qualified_name: 'qualified_name',
    qualifiedName: 'qualified_name',
    file: 'file_path',
    file_path: 'file_path',
    filePath: 'file_path',
    language: 'language',
    start_line: 'start_line',
    startLine: 'start_line',
    end_line: 'end_line',
    endLine: 'end_line',
    signature: 'signature',
    docstring: 'docstring',
    visibility: 'visibility',
    repo: 'repo_id',
    repo_id: 'repo_id',
    repoId: 'repo_id',
    id: 'id',
    parent_id: 'parent_id',
    parentId: 'parent_id',
    return_type: 'return_type',
    returnType: 'return_type',
    is_exported: 'is_exported',
    is_virtual: 'is_virtual',
    is_static: 'is_static',
    sub_layer: 'sub_layer',
    subLayer: 'sub_layer',
  };
  return map[prop] ?? prop;
}

function buildSql(
  pattern: MatchPattern,
  conditions: WhereClause[],
  returnClause: string | null,
  limit: number,
): TranslationResult {
  const params: unknown[] = [];

  // Node-only query (no relationship)
  if (!pattern.targetVar) {
    const alias = 'n';
    let sql = `SELECT * FROM nodes ${alias}`;
    const wheres: string[] = [];

    if (pattern.sourceLabel) {
      wheres.push(`${alias}.kind = ?`);
      params.push(pattern.sourceLabel.toLowerCase());
    }

    for (const cond of conditions) {
      const col = propToColumn(cond.property);
      const op = translateOperator(cond.operator);
      if (cond.operator === 'CONTAINS') {
        wheres.push(`${alias}.${col} LIKE ?`);
        params.push(`%${cond.value}%`);
      } else if (cond.operator === 'STARTS WITH') {
        wheres.push(`${alias}.${col} LIKE ?`);
        params.push(`${cond.value}%`);
      } else if (cond.operator === 'ENDS WITH') {
        wheres.push(`${alias}.${col} LIKE ?`);
        params.push(`%${cond.value}`);
      } else {
        wheres.push(`${alias}.${col} ${op} ?`);
        params.push(cond.value);
      }
    }

    if (wheres.length > 0) sql += ` WHERE ${wheres.join(' AND ')}`;

    // Handle RETURN clause
    if (returnClause) {
      const cols = parseReturnColumns(returnClause, pattern);
      if (cols) {
        sql = `SELECT ${cols} FROM nodes ${alias}` + (wheres.length > 0 ? ` WHERE ${wheres.join(' AND ')}` : '');
      }
    }

    sql += ` LIMIT ?`;
    params.push(limit);

    return { sql, params };
  }

  // Relationship query: (source)-[rel]->(target)
  const srcAlias = 'src';
  const tgtAlias = 'tgt';
  const edgeAlias = 'e';

  let sql = `SELECT ${srcAlias}.*, ${tgtAlias}.*, ${edgeAlias}.kind AS edge_kind, ${edgeAlias}.confidence AS edge_confidence, ${edgeAlias}.provenance AS edge_provenance`;
  sql += ` FROM edges ${edgeAlias}`;
  sql += ` JOIN nodes ${srcAlias} ON ${edgeAlias}.source_id = ${srcAlias}.id`;
  sql += ` JOIN nodes ${tgtAlias} ON ${edgeAlias}.target_id = ${tgtAlias}.id`;

  const wheres: string[] = [];

  // Label filters
  if (pattern.sourceLabel) {
    wheres.push(`${srcAlias}.kind = ?`);
    params.push(pattern.sourceLabel.toLowerCase());
  }
  if (pattern.targetLabel) {
    wheres.push(`${tgtAlias}.kind = ?`);
    params.push(pattern.targetLabel.toLowerCase());
  }

  // Edge type filter
  if (pattern.relType) {
    const types = pattern.relType.split('|');
    if (types.length === 1) {
      wheres.push(`${edgeAlias}.kind = ?`);
      params.push(types[0]);
    } else {
      wheres.push(`${edgeAlias}.kind IN (${types.map(() => '?').join(', ')})`);
      params.push(...types);
    }
  }

  // Direction handling
  if (pattern.direction === 'in') {
    // Swap source and target in the join
    sql = `SELECT ${tgtAlias}.*, ${srcAlias}.*, ${edgeAlias}.kind AS edge_kind, ${edgeAlias}.confidence AS edge_confidence, ${edgeAlias}.provenance AS edge_provenance`;
    sql += ` FROM edges ${edgeAlias}`;
    sql += ` JOIN nodes ${srcAlias} ON ${edgeAlias}.source_id = ${srcAlias}.id`;
    sql += ` JOIN nodes ${tgtAlias} ON ${edgeAlias}.target_id = ${tgtAlias}.id`;
  }

  // WHERE conditions
  for (const cond of conditions) {
    const alias = resolveAlias(cond.variable, pattern);
    const col = propToColumn(cond.property);
    const op = translateOperator(cond.operator);

    if (cond.operator === 'CONTAINS') {
      wheres.push(`${alias}.${col} LIKE ?`);
      params.push(`%${cond.value}%`);
    } else if (cond.operator === 'STARTS WITH') {
      wheres.push(`${alias}.${col} LIKE ?`);
      params.push(`${cond.value}%`);
    } else if (cond.operator === 'ENDS WITH') {
      wheres.push(`${alias}.${col} LIKE ?`);
      params.push(`%${cond.value}`);
    } else {
      wheres.push(`${alias}.${col} ${op} ?`);
      params.push(cond.value);
    }
  }

  if (wheres.length > 0) sql += ` WHERE ${wheres.join(' AND ')}`;

  // Handle RETURN clause for relationship queries
  if (returnClause) {
    const cols = parseReturnColumnsRel(returnClause, pattern);
    if (cols) {
      sql = `SELECT ${cols} FROM edges ${edgeAlias}`;
      sql += ` JOIN nodes ${srcAlias} ON ${edgeAlias}.source_id = ${srcAlias}.id`;
      sql += ` JOIN nodes ${tgtAlias} ON ${edgeAlias}.target_id = ${tgtAlias}.id`;
      if (wheres.length > 0) sql += ` WHERE ${wheres.join(' AND ')}`;
    }
  }

  sql += ` LIMIT ?`;
  params.push(limit);

  return { sql, params };
}

function resolveAlias(variable: string, pattern: MatchPattern): string {
  if (variable === pattern.sourceVar) return 'src';
  if (variable === pattern.targetVar) return 'tgt';
  if (variable === pattern.relVar) return 'e';
  return 'src'; // fallback
}

function translateOperator(op: string): string {
  switch (op) {
    case '=': return '=';
    case '<>':
    case '!=': return '!=';
    case '>': return '>';
    case '<': return '<';
    case '>=': return '>=';
    case '<=': return '<=';
    default: return '=';
  }
}

function parseReturnColumns(returnClause: string, pattern: MatchPattern): string | null {
  if (returnClause.trim() === '*') return null; // use default SELECT *

  const parts = returnClause.split(',').map((p) => p.trim());
  const cols: string[] = [];

  for (const part of parts) {
    if (part === pattern.sourceVar || part === 'n') {
      cols.push('n.*');
    } else if (part.includes('.')) {
      const [varName, prop] = part.split('.');
      const col = propToColumn(prop.trim());
      cols.push(`n.${col} AS "${part.trim()}"`);
    } else {
      cols.push(`n.${propToColumn(part)} AS "${part}"`);
    }
  }

  return cols.length > 0 ? cols.join(', ') : null;
}

function parseReturnColumnsRel(returnClause: string, pattern: MatchPattern): string | null {
  if (returnClause.trim() === '*') return null;

  const parts = returnClause.split(',').map((p) => p.trim());
  const cols: string[] = [];

  for (const part of parts) {
    if (part.includes('.')) {
      const [varName, prop] = part.split('.');
      const alias = resolveAlias(varName.trim(), pattern);
      const col = propToColumn(prop.trim());
      if (alias === 'e') {
        cols.push(`e.${col} AS "${part.trim()}"`);
      } else {
        cols.push(`${alias}.${col} AS "${part.trim()}"`);
      }
    } else if (part === pattern.sourceVar) {
      cols.push('src.*');
    } else if (part === pattern.targetVar) {
      cols.push('tgt.*');
    } else if (part === pattern.relVar) {
      cols.push('e.*');
    } else {
      cols.push(`src.${propToColumn(part)} AS "${part}"`);
    }
  }

  return cols.length > 0 ? cols.join(', ') : null;
}
