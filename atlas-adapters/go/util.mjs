import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export function nowIso() {
  return new Date().toISOString()
}

export function toPosix(p) {
  return String(p || '').split(path.sep).join('/')
}

export function relPosix(root, abs) {
  return toPosix(path.relative(root, abs))
}

export function parseArgs(argv) {
  const out = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (!a.startsWith('--')) {
      out._.push(a)
      continue
    }
    const eq = a.indexOf('=')
    if (eq !== -1) {
      out[a.slice(2, eq)] = a.slice(eq + 1)
      continue
    }
    const key = a.slice(2)
    const next = argv[i + 1]
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next
      i += 1
    } else {
      out[key] = true
    }
  }
  return out
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

export function writeFileAtomic(file, content) {
  ensureDir(path.dirname(file))
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  fs.writeFileSync(tmp, content, 'utf8')
  fs.renameSync(tmp, file)
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

export function sha256(input) {
  return crypto.createHash('sha256').update(input).digest('hex')
}

export function shortHash(input, len = 12) {
  return sha256(input).slice(0, len)
}

export function slugify(text, max = 60) {
  return String(text || '')
    .replace(/\s+/g, '-')
    .replace(/[^\w一-龥-]+/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, max) || 'item'
}

export function truncate(text, max = 160) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

export function firstLine(text) {
  return String(text || '').split(/\r?\n/).map((s) => s.trim()).find(Boolean) || ''
}

export function printTable(rows, columns) {
  if (!rows.length) {
    console.log('(empty)')
    return
  }
  const widths = columns.map((c) => Math.max(c.label.length, ...rows.map((r) => String(r[c.key] ?? '').length)))
  const line = (cells) => cells.map((v, i) => String(v ?? '').padEnd(widths[i])).join('  ')
  console.log(line(columns.map((c) => c.label)))
  console.log(widths.map((w) => '-'.repeat(w)).join('  '))
  for (const row of rows) console.log(line(columns.map((c) => row[c.key])))
}

export function parseJson(text, fallback = {}) {
  try {
    return JSON.parse(text || '{}')
  } catch {
    return fallback
  }
}

export function jsonOut(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

export function formatDate(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  return d.toISOString().replace('T', ' ').slice(0, 16)
}

export function normalizeLimit(value, fallback = 20, max = 500) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.min(Math.floor(n), max)
}
