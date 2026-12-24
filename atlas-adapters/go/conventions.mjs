/**
 * Go 适配器 · 约定层
 *
 * 约定是 AI 层的输出、代码层的输入：`.atlas/conventions.yaml`（可提交、可审核）。
 * 这里只做三件事：读取与校验、匹配辅助（类型 / 符号 / 目录先验）、覆盖度计数。
 * 约定如何变成抽取规则见 adapters/conventions.mjs。
 */
import fs from 'node:fs'
import path from 'node:path'
import { load as loadYaml } from 'js-yaml'

export const CONVENTIONS_FILE = '.atlas/conventions.yaml'
const LAYERS = new Set(['ENTRY', 'APPLICATION', 'DOMAIN', 'INFRASTRUCTURE', 'SUPPORT'])
const LIST_KEYS = ['layers', 'symbolRules', 'routes', 'mounts', 'dataAccess', 'schedulers', 'entries']

export function emptyConventions() {
  return {
    version: 1,
    project: '',
    generatedBy: '',
    layers: [],
    symbolRules: [],
    routes: [],
    mounts: [],
    dataAccess: [],
    schedulers: [],
    entries: [],
    messaging: { producers: [], consumers: [] },
  }
}

/** 校验并归一化（非法项丢弃并给告警，不抛异常） */
export function normalizeConventions(raw, source = CONVENTIONS_FILE) {
  const warnings = []
  const c = emptyConventions()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { conventions: c, warnings: [`${source}: 不是对象`] }
  }
  c.project = String(raw.project || '')
  c.generatedBy = String(raw.generatedBy || '')
  for (const key of LIST_KEYS) {
    const v = raw[key]
    if (v === undefined || v === null) continue
    if (!Array.isArray(v)) {
      warnings.push(`${source}: ${key} 必须是列表`)
      continue
    }
    c[key] = v.filter((x) => x && typeof x === 'object' && !Array.isArray(x))
  }
  if (raw.messaging && typeof raw.messaging === 'object') {
    for (const k of ['producers', 'consumers']) {
      if (Array.isArray(raw.messaging[k])) c.messaging[k] = raw.messaging[k].filter((x) => x && typeof x === 'object' && !Array.isArray(x))
    }
  }
  for (const l of c.layers) {
    if (!l.path) warnings.push(`${source}: layers 缺少 path`)
    else if (!LAYERS.has(l.layer)) warnings.push(`${source}: layers ${l.path} 的 layer 非法: ${l.layer}`)
  }
  for (const r of c.routes) {
    if (!r.id) warnings.push(`${source}: routes 缺少 id`)
    if (r.handlerWrapper && !r.handlerWrapper.method) warnings.push(`${source}: routes ${r.id} 的 handlerWrapper 缺少 method`)
  }
  for (const r of c.mounts) if (!r.id || !r.method) warnings.push(`${source}: mounts 需要 id 和 method`)
  for (const r of c.dataAccess) if (!r.id) warnings.push(`${source}: dataAccess 缺少 id`)
  for (const r of c.schedulers) if (!r.id || !r.registrar) warnings.push(`${source}: schedulers 需要 id 和 registrar`)
  for (const r of c.messaging.producers) if (!r.id) warnings.push(`${source}: messaging.producers 缺少 id`)
  for (const r of c.messaging.consumers) if (!r.id || !r.registrar) warnings.push(`${source}: messaging.consumers 需要 id 和 registrar`)
  for (const r of c.entries) if (!r.handler) warnings.push(`${source}: entries 缺少 handler`)
  return { conventions: c, warnings }
}

/** 读取项目约定；文件不存在时 exists=false，解析失败时给告警并按空约定继续 */
export function loadConventions(projectRoot) {
  const file = path.join(projectRoot, CONVENTIONS_FILE)
  if (!fs.existsSync(file)) return { exists: false, file, conventions: emptyConventions(), warnings: [] }
  let raw = null
  try {
    raw = loadYaml(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    return { exists: true, file, conventions: emptyConventions(), warnings: [`${CONVENTIONS_FILE} 解析失败: ${e?.message || e}`] }
  }
  const { conventions, warnings } = normalizeConventions(raw)
  return { exists: true, file, conventions, warnings }
}

// ---------- 匹配辅助 ----------

function normType(s) {
  return String(s || '').replace(/^[*&\[\]\s]+/, '').trim()
}

/**
 * 类型模式匹配。模式：`Type`、`pkg.Type`、`*pkg.Type`（指针无关）；
 * pkg 可以是 import path 的最后一段、完整 import path，或以 / 结尾的路径后缀。
 */
export function typeMatchesPattern(info, pattern) {
  const p = normType(pattern)
  if (!p || !info) return false
  const dot = p.lastIndexOf('.')
  const pType = dot > 0 ? p.slice(dot + 1) : p
  const pQual = dot > 0 ? p.slice(0, dot) : ''
  const typeName = info.typeName || normType(info.raw).split('.').pop()
  if (typeName !== pType) return false
  if (!pQual) return true
  const imp = String(info.importSource || '')
  if (!imp) return false
  return pQual === imp || pQual === imp.split('/').pop() || imp.endsWith('/' + pQual)
}

export function typeMatchesAny(info, patterns) {
  return (patterns || []).some((p) => typeMatchesPattern(info, p))
}

export function importPathMatches(info, paths) {
  const imp = String(info?.importSource || '')
  return (paths || []).some((p) => p && (imp === p || imp.startsWith(p + '/')))
}

/** 一个调用点可用的符号写法集合 */
export function symbolCandidates({ typeName, field, importSource, calleeId } = {}) {
  const out = new Set()
  if (calleeId) out.add(calleeId)
  if (field) {
    out.add(field)
    if (typeName) out.add(`${typeName}.${field}`)
    if (importSource) {
      out.add(`${importSource}.${field}`)
      if (typeName) out.add(`${importSource}.${typeName}.${field}`)
    }
  }
  return out
}

/** 符号模式：精确、`*.Method`（任意类型）、`*suffix`（后缀匹配） */
export function symbolMatches(pattern, candidates) {
  const p = String(pattern || '').trim()
  if (!p || !candidates) return false
  if (candidates.has(p)) return true
  if (p.startsWith('*')) {
    const suffix = p.slice(1)
    for (const c of candidates) if (c.endsWith(suffix)) return true
  }
  return false
}

/** 目录先验：最长前缀匹配 */
export function layerPrior(conventions, relPath) {
  const p = String(relPath || '').replace(/\\/g, '/')
  let best = null
  for (const l of conventions?.layers || []) {
    const prefix = String(l.path || '').replace(/^\.?\/+|\/+$/g, '')
    if (prefix && p !== prefix && !p.startsWith(prefix + '/')) continue
    if (!best || prefix.length > best.prefix.length) best = { prefix, layer: l.layer, role: l.role || '', id: prefix }
  }
  return best
}

/** 符号级例外：匹配实体名（`Name`、`Type.Method`、`*.Method`） */
export function symbolRuleFor(conventions, { name, receiverType } = {}) {
  for (const r of conventions?.symbolRules || []) {
    const sym = String(r.symbol || '').trim()
    if (!sym || !name) continue
    const cands = new Set([name])
    if (receiverType) cands.add(`${receiverType}.${name}`)
    if (symbolMatches(sym, cands)) return r
  }
  return null
}

/** 调用点去重键：同一条链上的中间调用、各分析器的重复询问都算一处 */
export function siteKey(site) {
  return site ? `${site.file}:${site.line}` : undefined
}

/**
 * 覆盖度：每条约定 / 脚本命中了多少处（按调用点去重；扫描时写入覆盖度报告，不写回约定文件）。
 * bump 的第三个参数是去重键（一般用 siteKey）；不给键时按次计数。
 */
export function createCoverage(conventions, source) {
  const counts = new Map()
  const declared = []
  const declare = (kind, id) => {
    if (id && !declared.some((d) => d.kind === kind && d.id === id)) declared.push({ kind, id })
  }
  for (const r of conventions?.routes || []) {
    if (r.handlerWrapper?.method) declare('handlerWrapper', r.handlerWrapper.method)
  }
  for (const r of conventions?.mounts || []) declare('mounts', r.id)
  for (const r of conventions?.dataAccess || []) declare('dataAccess', r.id)
  for (const r of conventions?.messaging?.producers || []) declare('messaging.producers', r.id)
  for (const r of conventions?.messaging?.consumers || []) declare('messaging.consumers', r.id)
  for (const r of conventions?.schedulers || []) declare('schedulers', r.id)
  for (const r of conventions?.entries || []) declare('entries', r.name || r.handler)
  const hitsOf = (k) => {
    const v = counts.get(k)
    return v instanceof Set ? v.size : (v || 0)
  }
  return {
    bump(kind, id, key) {
      if (!id) return
      const k = `${kind}|${id}`
      if (!key) {
        counts.set(k, (typeof counts.get(k) === 'number' ? counts.get(k) : 0) + 1)
        return
      }
      if (!(counts.get(k) instanceof Set)) counts.set(k, new Set())
      counts.get(k).add(key)
    },
    snapshot() {
      const items = declared.map((d) => ({ ...d, hits: hitsOf(`${d.kind}|${d.id}`) }))
      for (const k of counts.keys()) {
        const i = k.indexOf('|')
        const kind = k.slice(0, i)
        const id = k.slice(i + 1)
        if (!items.some((d) => d.kind === kind && d.id === id)) items.push({ kind, id, hits: hitsOf(k) })
      }
      return { source, conventions: items }
    },
  }
}
