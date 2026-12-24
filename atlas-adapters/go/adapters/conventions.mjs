/**
 * 约定 → 适配器
 *
 * 把 conventions.yaml 的每一类约定变成分析器认识的适配器对象，
 * 与 adapters/<类别>/*.mjs 插件走同一条路；分析器不需要知道约定长什么样。
 */
import { importPathMatches, siteKey, symbolCandidates, symbolMatches, typeMatchesAny } from '../conventions.mjs'

const asSet = (v) => new Set(Array.isArray(v) ? v : [])
const isInt = (v) => Number.isInteger(v)

/** tableFrom.resolve 里允许的表名来源 → tableSpecFromArg 的结果类型 */
const RESOLVE_KINDS = {
  literal: 'literal',
  const: 'expr',
  tableNameCall: 'model',
  modelLiteral: 'model',
  modelArg: 'model',
}

export function dataAccessAdapters(conventions, coverage) {
  return (conventions?.dataAccess || []).map((c) => {
    const read = asSet(c.read)
    const write = asSet(c.write)
    const chain = new Set([...read, ...write, ...asSet(c.chain)])
    const rawSql = asSet(c.rawSqlMethods || ['SQL', 'Query', 'QueryString', 'QuerySlice', 'QueryInterface', 'Exec', 'ExecOne'])
    const chainResults = c.chainResults || {}
    const tableFrom = (c.tableFrom || []).filter((t) => t && t.method)
    const modelArg = isInt(c.modelArg) ? [c.modelArg] : null
    return {
      id: c.id,
      kind: 'dataaccess',
      conventionId: c.id,
      matches(recv, site) {
        const hit = typeMatchesAny(recv, c.receiverTypes) || importPathMatches(recv, c.importPaths)
        if (hit) coverage?.bump('dataAccess', c.id, siteKey(site))
        return hit
      },
      classify(steps) {
        const fields = (steps || []).map((s) => s.field)
        if (fields.some((f) => write.has(f))) return 'write'
        if (fields.some((f) => read.has(f))) return 'read'
        return null
      },
      chainResultType(step, recv) {
        if (!step || !recv || !chain.has(step.field)) return null
        const cr = chainResults[step.field]
        if (cr && cr.typeName) {
          return { ...recv, typeName: cr.typeName, raw: cr.raw || cr.typeName, importSource: cr.importSource || recv.importSource || '', defs: [] }
        }
        return recv
      },
      tableSpecFromStep(step, hctx) {
        for (const tf of tableFrom) {
          if (tf.method !== step.field) continue
          const arg = step.args?.[isInt(tf.arg) ? tf.arg : 0]
          const spec = arg ? hctx.tableSpecFromArg(arg) : null
          if (!spec) continue
          const allowed = Array.isArray(tf.resolve) && tf.resolve.length ? new Set(tf.resolve.map((k) => RESOLVE_KINDS[k]).filter(Boolean)) : null
          if (allowed && !allowed.has(spec.kind)) continue
          return spec
        }
        return null
      },
      modelSpecFromStep(step, hctx) {
        if (!read.has(step.field) && !write.has(step.field)) return null
        const args = step.args || []
        for (let i = 0; i < args.length; i += 1) {
          if (modelArg && !modelArg.includes(i)) continue
          const spec = hctx.modelSpecFromArg(args[i])
          if (spec) return spec
        }
        return null
      },
      rawSqlArgs(steps) {
        const out = []
        for (const step of steps || []) {
          if (!rawSql.has(step.field)) continue
          const a = step.args?.[0]
          if (a && (a.kind === 'string' || (a.parts || []).some((p) => p.kind === 'literal'))) out.push(a)
        }
        return out
      },
    }
  })
}

export function producerAdapters(conventions, coverage) {
  return (conventions?.messaging?.producers || []).map((c) => {
    const methods = asSet(c.methods)
    return {
      id: c.id,
      kind: 'messaging',
      hasClientTypes: true,
      matches(recv, site) {
        const hit = typeMatchesAny(recv, c.receiverTypes) || importPathMatches(recv, c.importPaths)
        if (hit) coverage?.bump('messaging.producers', c.id, siteKey(site))
        return hit
      },
      classify(field) {
        return methods.has(field) ? 'produces' : null
      },
    }
  })
}

/** 消费注册约定：args（topic 与 handler 按参数位置）或 map（map[topic]handler） */
export function consumerMatchers(conventions, coverage) {
  return (conventions?.messaging?.consumers || []).map((c) => ({
    id: c.id,
    shape: c.shape === 'map' ? 'map' : 'args',
    topicArg: isInt(c.topicArg) ? c.topicArg : 0,
    handlerArg: isInt(c.handlerArg) ? c.handlerArg : -1,
    matches(site, recv) {
      const cands = symbolCandidates({ typeName: recv?.typeName, field: site.field, importSource: recv?.importSource })
      if (!symbolMatches(c.registrar, cands)) return false
      coverage?.bump('messaging.consumers', c.id, siteKey(site))
      return true
    },
  }))
}

/** 调度注册约定：registrar 符号 + schedule / handler 参数位置 + jobMethod 提示 */
export function schedulerAdapters(conventions, coverage) {
  return (conventions?.schedulers || []).map((c) => ({
    id: `convention:${c.id}`,
    kind: 'entry',
    matches(recv, site) {
      const cands = symbolCandidates({ typeName: recv?.typeName, field: site.field, importSource: recv?.importSource })
      return symbolMatches(c.registrar, cands)
    },
    extract(site, recv, hctx) {
      const args = site.args || []
      const sArg = args[isInt(c.scheduleArg) ? c.scheduleArg : 0]
      const hArg = args[isInt(c.handlerArg) ? c.handlerArg : args.length - 1]
      if (!hArg) return []
      coverage?.bump('schedulers', c.id, siteKey(site))
      const schedule = sArg ? hctx.stringValue(sArg) : null
      return [{
        entryType: 'cron',
        schedule: schedule || 'cron',
        handlerArg: hArg,
        methodHints: c.jobMethod ? [c.jobMethod] : [],
        adapterId: `convention:${c.id}`,
        confidence: 0.7,
      }]
    },
  }))
}

/** 路由 handler 包装：ctl.Response(ctl.x) → ctl.x */
export function wrappersOf(conventions) {
  const out = []
  for (const r of conventions?.routes || []) {
    const w = r.handlerWrapper
    if (w?.method) out.push({ method: w.method, symbol: w.symbol || '', handlerArg: isInt(w.handlerArg) ? w.handlerArg : 0, id: r.id })
  }
  return out
}

/** 外部封装：dbdao.GetDbInstance() 返回 *xorm.Engine */
export function facadesOf(conventions) {
  const out = []
  for (const c of conventions?.dataAccess || []) {
    for (const f of c.facade || []) {
      if (f?.symbol && f?.returns) out.push({ symbol: f.symbol, returns: f.returns, returnsImportPath: f.returnsImportPath || '', id: c.id })
    }
  }
  return out
}

/** 挂载约定：注册方法（如 *.Router）在调用点拿到分组，前缀来自调用点 */
export function mountsOf(conventions) {
  return (conventions?.mounts || []).map((c) => ({
    id: c.id,
    method: String(c.method).split('.').pop(),
    prefixArg: isInt(c.prefixArg) ? c.prefixArg : 0,
  }))
}
