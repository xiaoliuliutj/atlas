/**
 * 数据访问分析器：识别/表解析与适配器解耦。
 * 适配器（gorm / xorm / ...）只提供方法语义；表名解析走通用 TableResolver
 * （字面量 / 常量 / TableName() / 模型名兜底 / 原生 SQL）。
 */
import { extractSqlTables, looksLikeSql } from '../parsers/sql.mjs'
import { deriveTableName } from '../naming.mjs'

const SYSTEM_SCHEMAS = ['information_schema.', 'pg_catalog.', 'performance_schema.', 'mysql.', 'sys.']
const SYSTEM_TABLES = new Set(['dual', 'pg_class', 'pg_namespace', 'pg_attribute', 'pg_index', 'pg_proc', 'pg_type', 'pg_tables', 'pg_database', 'pg_sequence', 'pg_sequences', 'pg_views', 'sqlite_master', 'sqlite_sequence'])
function isSystemTable(table) {
  const t = String(table || '').trim().toLowerCase()
  if (!t) return true
  if (SYSTEM_SCHEMAS.some((p) => t.startsWith(p))) return true
  const short = t.split('.').pop()
  if (/^pg_[a-z0-9_]+$/.test(short)) return true
  return SYSTEM_TABLES.has(t) || SYSTEM_TABLES.has(short)
}

function dirOfFile(index, file) {
  return index.files.get(file)?.dir || '.'
}

function unwrapUnary(a) {
  let cur = a
  while (cur && cur.kind === 'unary' && cur.operand) cur = cur.operand
  return cur
}

function tableSpecFromArg(arg) {
  const a = unwrapUnary(arg)
  if (!a) return null
  if (a.kind === 'string' && a.value) return { kind: 'literal', value: a.value }
  if (a.kind === 'composite') return { kind: 'model', typeName: a.typeName, rawType: a.rawType, importSource: a.importSource || '', expr: a.text }
  if (a.kind === 'call' && (a.callee?.field === 'TableName' || a.callee?.name === 'TableName') && a.typeName) {
    return { kind: 'model', typeName: a.typeName, rawType: a.rawType || a.typeName, importSource: a.importSource || '', expr: a.text }
  }
  // new(Model) 与 &Model{} 等价：xorm/gorm 的 Table(new(X)) / Find(new(X)) 都用类型推表
  if (a.kind === 'call' && a.callee?.name === 'new' && a.typeName && !NON_MODEL_TYPE.test(a.typeName)) {
    return { kind: 'model', typeName: a.typeName, rawType: a.rawType || a.typeName, importSource: a.importSource || '', expr: a.text }
  }
  if (a.kind === 'identifier') {
    if (a.localType && !NON_MODEL_TYPE.test(a.localType)) {
      return { kind: 'model', typeName: a.localType, rawType: a.localRawType || a.localType, importSource: a.localImportSource || '', expr: a.text }
    }
    return { kind: 'expr', arg: a }
  }
  if (a.kind === 'selector' && a.fieldType) {
    return { kind: 'model', typeName: a.fieldType, rawType: a.fieldRawType || a.fieldType, importSource: a.importSource || '', expr: a.text }
  }
  if (a.parts && a.parts.some((p) => p.kind === 'literal' || p.kind === 'ref')) return { kind: 'expr', arg: a }
  return { kind: 'expr', arg: a }
}

const NON_MODEL_TYPE = /^(string|int|int\d+|uint\d*|float\d+|bool|byte|rune|map|slice|chan|func|interface|struct|any|error)/i

function modelSpecFromArg(arg) {
  const a = unwrapUnary(arg)
  if (!a) return null
  if (a.kind === 'composite') {
    if (!/^[A-Za-z_]\w*$/.test(a.typeName || '') || NON_MODEL_TYPE.test(a.typeName || '')) return null
    return { kind: 'model', typeName: a.typeName, rawType: a.rawType, importSource: a.importSource || '', expr: a.text }
  }
  if (a.kind === 'identifier' && a.localType && /^[A-Za-z_]\w*$/.test(a.localType) && !NON_MODEL_TYPE.test(a.localType)) {
    return { kind: 'model', typeName: a.localType, rawType: a.localRawType || a.localType, importSource: a.localImportSource || '', expr: a.text }
  }
  if (a.kind === 'selector' && a.fieldType) {
    return { kind: 'model', typeName: a.fieldType, rawType: a.fieldRawType || a.fieldType, importSource: a.importSource || '', expr: a.text }
  }
  if (a.kind === 'call' && a.callee?.name === 'new' && a.typeName && /^[A-Za-z_]\w*$/.test(a.typeName) && !NON_MODEL_TYPE.test(a.typeName)) {
    return { kind: 'model', typeName: a.typeName, rawType: a.rawType || a.typeName, importSource: a.importSource || '', expr: a.text }
  }
  return null
}

export function analyzeDataAccess(ctx) {
  const { results, index, resolver, adapters, service, hash8, addComponent, addResource, addUnresolved, entityById } = ctx
  const daAdapters = adapters.dataaccess || []

  const varTypes = new Map() // scope|name -> typeInfo
  const varTables = new Map() // scope|name -> {adapterId, specs, typeInfo}
  const allSites = []
  for (const r of results) for (const s of r.callSites || []) allSites.push(s)

  const dbMap = new Map() // srcId|table -> rec
  const unresolvedDb = new Map() // srcId|expr -> rec
  const tableOps = new Map() // table -> Set
  const hctx = { tableSpecFromArg, modelSpecFromArg, resolveParts: resolver.resolveParts }

  const scopeOf = (site) => site.enclosingFunction ? `fn:${site.enclosingFunction}` : `pkg:${dirOfFile(index, site.file)}`

  function resolveTableName(chosen) {
    if (!chosen) return null
    if (chosen.value) return chosen.value
    const ref = chosen.ref
    if (!ref) return null
    const fileInfo = index.files.get(chosen.file)
    if (ref.obj) {
      const imp = fileInfo?.imports.get(ref.obj)
      if (imp) {
        const ci = index.constsByImportPath.get(imp.source)
        if (ci && ci.has(ref.name)) return ci.get(ref.name)
        const k = `${imp.source}.${ref.name}`
        if (index.externalConstants.has(k)) return index.externalConstants.get(k)
      }
      return null
    }
    const dir = fileInfo?.dir || '.'
    const cd = index.constsByDir.get(dir)
    return cd ? cd.get(ref.name) || null : null
  }

  function resolveTableSpec(spec, file, adapterId) {
    if (!spec) return { status: 'unresolved', expr: '' }
    if (spec.kind === 'literal' && spec.value) {
      // xorm 支持 "table alias" 写法：表名取第一段
      const first = String(spec.value).trim().split(/\s+/)[0]
      return { status: 'resolved', table: first }
    }
    if (spec.kind === 'expr') {
      const r = resolver.resolveParts(spec.arg?.parts || [], file)
      if (r.resolved && r.value) return { status: 'resolved', table: r.value }
      return { status: 'unresolved', expr: spec.arg?.text || '', reason: '表名表达式无法解析' }
    }
    if (spec.kind === 'model') {
      const ti = resolver.resolveTypeInfo(spec.rawType || spec.typeName, spec.typeName, file, { importSource: spec.importSource || '' })
      const cands = index.tableNameMethods.get(spec.typeName) || []
      let chosen = null
      if (cands.length) {
        if (ti.dir) chosen = cands.find((c) => c.dir === ti.dir) || null
        if (!chosen && cands.length === 1) chosen = cands[0]
        if (!chosen && cands.length > 1) chosen = cands.find((c) => c.dir === dirOfFile(index, file)) || null
      }
      if (chosen) {
        const val = resolveTableName(chosen)
        if (val) return { status: 'resolved', table: val }
      }
      // 项目差异脚本：模型没有 TableName() 时由脚本按命名规则 / tag 推导
      const viaScript = ctx.deltas?.modelTableName({ typeName: spec.typeName, rawType: spec.rawType, importSource: spec.importSource, file }, {})
      if (viaScript?.value) return { status: 'resolved', table: String(viaScript.value), via: 'script' }
      // 命名策略派生：模型无 TableName() 时按 ORM 默认/项目配置的命名规则推表名（derived，低置信度）
      // 只有「该位置指向的类型确实是 struct」才派生：切片别名（type IssueList []*Issue）等同名类型不能当表模型
      const typeDefs = index.typesByName?.get(spec.typeName) || []
      const useDir = dirOfFile(index, file)
      const localDefs = typeDefs.filter((d) => d.dir === useDir)
      // 同目录有定义就以同目录为准（切片别名不算模型）；同目录没有定义才按 import / 同名唯一 struct 认
      const structDef = localDefs.find((d) => d.kind === 'struct')
        || (!localDefs.length && (
          (spec.importSource ? typeDefs.find((d) => d.importPath === spec.importSource && d.kind === 'struct') : null)
          || typeDefs.find((d) => d.kind === 'struct')
        ))
      if (structDef) {
        const derived = deriveTableName({ adapterId, typeName: spec.typeName, naming: ctx.naming })
        if (derived) return { status: 'resolved', table: derived, via: 'derived', lowConfidence: true }
      }
      return { status: 'unresolved', expr: spec.expr || spec.typeName || '', reason: '模型无 TableName() 且无法按命名策略派生表名' }
    }
    return { status: 'unresolved', expr: spec.expr || '' }
  }

  for (const site of allSites) {
    if (site.kind !== 'method' && site.kind !== 'package') continue
    if (!site.file || !site.chain?.length) continue
    const file = site.file
    const dir = dirOfFile(index, file)
    const scope = scopeOf(site)
    const hints = { varTypeOf: (name) => varTypes.get(`${scope}|${name}`) }
    let recv = resolver.receiverTypeOf(site, file, hints)
    let adapter = daAdapters.find((a) => a.matches && a.matches(recv, site))
    // 认领的调用点记下解析出的接收者类型（含链式变量传播），侦察沿用同一口径
    if (adapter) ctx.resolvedReceivers?.set(site.id, recv)
    let inheritedSpecs = []
    if (!adapter && site.root?.kind === 'ident') {
      const hit = varTables.get(`${scope}|${site.root.name}`)
      if (hit) {
        adapter = daAdapters.find((a) => a.id === hit.adapterId) || null
        if (adapter) {
          recv = hit.typeInfo || recv
          inheritedSpecs = hit.specs || []
        }
      }
    }
    if (!adapter) continue
    ctx.claimed?.dataaccess.add(site.id)

    const steps = site.chain
    // 链式类型/表变量传播（q := db.Model(&X{}) / tx := db.Begin() / s := e.NewSession()）
    if (site.assignedTo && site.assignedTo.length) {
      let curType = recv
      for (let i = steps.length - 1; i >= 0; i -= 1) {
        const next = adapter.chainResultType ? adapter.chainResultType(steps[i], curType) : null
        if (next) curType = next
      }
      if (curType && (curType.typeName || curType.importSource)) {
        for (const name of site.assignedTo) varTypes.set(`${scope}|${name}`, curType)
      }
      const specs = [...inheritedSpecs]
      for (const step of steps) {
        const sp = adapter.tableSpecFromStep ? adapter.tableSpecFromStep(step, hctx) : null
        if (sp) specs.push(sp)
      }
      if (specs.length) {
        for (const name of site.assignedTo) varTables.set(`${scope}|${name}`, { adapterId: adapter.id, specs, typeInfo: curType || recv })
      }
    }

    const op = adapter.classify(steps)
    const rawSqlArgs = adapter.rawSqlArgs ? adapter.rawSqlArgs(steps) : []
    if (!op && !rawSqlArgs.length) continue
    const srcId = site.enclosingFunction ? 'go:' + site.enclosingFunction : null
    if (!srcId) continue

    const specs = [...inheritedSpecs]
    for (const step of steps) {
      const sp = adapter.tableSpecFromStep ? adapter.tableSpecFromStep(step, hctx) : null
      if (sp) specs.push(sp)
    }
    if (!specs.length) {
      for (const step of steps) {
        const sp = adapter.modelSpecFromStep ? adapter.modelSpecFromStep(step, hctx) : null
        if (sp) specs.push(sp)
      }
    }

    const accesses = []
    const seenTables = new Set()
    for (const spec of specs) {
      const r = resolveTableSpec(spec, file, adapter.id)
      if (r.status === 'resolved' && r.table) {
        if (isSystemTable(r.table)) continue
        if (seenTables.has(r.table)) continue
        seenTables.add(r.table)
        accesses.push({ op: op || 'read', table: r.table, line: site.line || 0, source: r.via === 'derived' ? adapter.id + ':derived' : adapter.id, low: r.lowConfidence })
      } else if (r.status === 'unresolved') {
        accesses.push({ op: op || 'read', table: null, expr: r.expr || spec.expr || '', reason: r.reason || '', line: site.line || 0, source: adapter.id })
      }
    }
    for (const arg of rawSqlArgs) {
      const val = resolver.resolveStringArg(arg, file)
      if (!val || !looksLikeSql(val)) continue
      const parsed = extractSqlTables(val)
      for (const table of parsed.tables) {
        if (isSystemTable(table)) continue
        if (seenTables.has(table)) continue
        seenTables.add(table)
        accesses.push({ op: parsed.relation === 'writes' ? 'write' : 'read', table, line: site.line || 0, source: `${adapter.id}:sql` })
      }
    }
    if (!accesses.length) continue

    for (const a of accesses) {
      if (a.table) {
        const key = `${srcId}|${a.table}`
        let rec = dbMap.get(key)
        if (!rec) {
          rec = { srcId, table: a.table, ops: new Set(), file, line: a.line, sqlSource: a.source, low: !!a.low }
          dbMap.set(key, rec)
        }
        rec.ops.add(a.op)
        if (!tableOps.has(a.table)) tableOps.set(a.table, new Set())
        tableOps.get(a.table).add(a.op)
      } else {
        const key = `${srcId}|${a.expr}|${a.op}`
        let rec = unresolvedDb.get(key)
        if (!rec) {
          rec = { srcId, expr: a.expr, op: a.op, file, line: a.line, sqlSource: a.source }
          unresolvedDb.set(key, rec)
        }
      }
    }
  }

  for (const rec of dbMap.values()) {
    const ent = entityById.get(rec.srcId)
    const ops = [...rec.ops]
    const comp = {
      id: 'go-db-' + hash8(rec.srcId + '|' + rec.table),
      kind: 'db',
      framework: 'go',
      name: `${ent ? ent.name : '?'} · ${rec.table}`,
      service,
      attributes: {
        tables: [rec.table],
        operation: ops.includes('write') ? 'write' : 'read',
        sqlSource: rec.sqlSource,
      },
      implRefs: [rec.srcId],
      evidence: [{ file: rec.file, line: rec.line || 0, rule: `go:db:${rec.sqlSource}`, detail: `${rec.table} ${ops.join('/')}` }],
      location: `${rec.file}:${rec.line || 0}`,
      confidence: rec.low ? 0.55 : 0.65,
    }
    addComponent(comp)
  }

  for (const rec of unresolvedDb.values()) {
    const ent = entityById.get(rec.srcId)
    const compId = 'go-db-' + hash8(rec.srcId + '|?' + rec.expr + '|' + rec.op)
    addComponent({
      id: compId,
      kind: 'db',
      framework: 'go',
      name: `${ent ? ent.name : '?'} · ?`,
      service,
      attributes: { tables: [], operation: rec.op, sqlSource: rec.sqlSource, tableUnresolved: rec.expr || '?' },
      implRefs: [rec.srcId],
      evidence: [{ file: rec.file, line: rec.line || 0, rule: `go:db:${rec.sqlSource}`, detail: `unresolved table ${rec.expr}` }],
      location: `${rec.file}:${rec.line || 0}`,
      confidence: 0.4,
    })
    addUnresolved({
      kind: 'table_name',
      file: rec.file,
      line: rec.line || 0,
      componentId: compId,
      expression: rec.expr || '?',
      detail: `数据访问表名无法解析（source=${rec.sqlSource}）`,
    })
  }

  for (const [table, ops] of tableOps.entries()) {
    addResource({ id: 'table:' + table, kind: 'table', name: table, service, operations: [...ops], evidence: [] })
  }
}
