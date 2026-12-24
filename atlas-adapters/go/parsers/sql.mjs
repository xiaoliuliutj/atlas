const SQL_KEYWORDS = new Set([
  'select', 'from', 'where', 'join', 'left', 'right', 'inner', 'outer', 'on', 'group', 'order',
  'limit', 'offset', 'insert', 'into', 'values', 'update', 'set', 'delete', 'create', 'table',
  'alter', 'drop', 'with', 'as', 'and', 'or', 'not', 'null', 'where', 'returning', 'conflict',
  'do', 'nothing', 'if', 'exists', 'primary', 'key', 'index', 'unique', 'foreign', 'references',
])

export function looksLikeSql(text) {
  const t = String(text || '').trim()
  if (!t || t.length < 10) return false
  return /^(select|insert\s+into|update|delete\s+from|create\s+table|alter\s+table|drop\s+table|with\s+(recursive\s+)?[a-z_][\w]*\s+as)\b/i.test(t)
}

function cleanTableName(name) {
  return String(name || '')
    .replace(/[`"[\]]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase()
}

export function extractSqlTables(sql) {
  const text = String(sql || '').replace(/\s+/g, ' ')
  const opMatch = text.match(/^\s*(select|insert|update|delete|create|alter|drop|with)\b/i)
  const op = opMatch ? opMatch[1].toLowerCase() : ''
  const cteNames = new Set(
    [...text.matchAll(/\bwith\s+(?:recursive\s+)?([a-zA-Z_][\w]*)\s+as\s*\(/gi)].map((m) => m[1].toLowerCase()),
  )
  const tables = new Set()
  const patterns = [
    /\bfrom\s+([a-zA-Z_][\w.]*)/gi,
    /\bjoin\s+([a-zA-Z_][\w.]*)/gi,
    /\binto\s+([a-zA-Z_][\w.]*)/gi,
    /\bupdate\s+([a-zA-Z_][\w.]*)/gi,
    /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?([a-zA-Z_][\w.]*)/gi,
    /\bdelete\s+from\s+([a-zA-Z_][\w.]*)/gi,
  ]
  for (const re of patterns) {
    for (const match of text.matchAll(re)) {
      const name = cleanTableName(match[1])
      if (!name || SQL_KEYWORDS.has(name) || cteNames.has(name)) continue
      tables.add(name)
    }
  }
  let relation = 'reads'
  if (op === 'insert' || op === 'update' || op === 'delete') relation = 'writes'
  if (op === 'create' || op === 'alter' || op === 'drop') relation = 'schema'
  return { op, relation, tables: [...tables] }
}
