/**
 * Go 适配器 · 符号解析器
 *
 * 所有分析器共用：名字 + 作用域 + import + 静态类型共同决定引用指向；
 * 解析不唯一时返回 ambiguous（候选列表），无候选返回 unresolved，不做全局字母序兜底。
 */
import { moduleDirFor, projectDirOfModule } from './index.mjs'
import { symbolCandidates, symbolMatches } from './conventions.mjs'

export function mergeParts(parts) {
  const out = []
  for (const p of parts || []) {
    if (!p) continue
    if (p.kind === 'literal' && out.length && out[out.length - 1].kind === 'literal') {
      out[out.length - 1] = { kind: 'literal', value: out[out.length - 1].value + p.value }
    } else {
      out.push(p)
    }
  }
  return out
}

export function renderParts(parts) {
  return (parts || []).map((p) => {
    if (p.kind === 'literal') return p.value
    if (p.kind === 'ref') return `⟨${p.symbol || (p.obj ? p.obj + '.' + p.name : p.name)}⟩`
    return `⟨${p.text || '?'}⟩`
  }).join('')
}

/** 内置的 handler 包装方法名（约定里声明的包装优先，见 options.wrappers） */
const BUILTIN_WRAPPER_METHODS = ['HandlerFunc', 'WrapHandler', 'WrapF', 'WrapH', 'Wrap', 'Handler', 'ToHandler', 'MakeHandler', 'Adapt']

/**
 * @param index 索引层
 * @param options {{wrappers?: Array, facades?: Array, coverage?: object}} 约定提供的包装 / 外部封装 / 覆盖度
 */
export function createResolver(index, options = {}) {
  const declaredWrappers = options.wrappers || []
  const facades = options.facades || []
  const coverage = options.coverage || null
  const deltas = options.deltas || null
  const fileInfo = (file) => index.files.get(file)

  function dirForImportSource(importSource) {
    if (!importSource) return null
    const hit = moduleDirFor(importSource, index.modules)
    if (!hit) return null
    if (hit.module.external) return null
    return projectDirOfModule(hit.module, hit.relDir)
  }

  function importSourceForQualifier(qualifier, file) {
    if (!qualifier) return ''
    const info = fileInfo(file)
    const direct = info?.imports.get(qualifier)
    if (direct) return direct.source
    // 同包其他文件的 import 别名兜底
    const dir = info?.dir || '.'
    for (const rf of index.packages.get(dir)?.files || []) {
      const hit = index.files.get(rf)?.imports.get(qualifier)
      if (hit) return hit.source
    }
    return ''
  }

  /** rawType/typeName → 结构化类型引用（不查类型定义） */
  function typeRefFromRaw(rawType, typeName, file, extra = {}) {
    const raw = String(rawType || '').trim()
    let name = typeName || ''
    let qualifier = ''
    const m = /^\*?\s*(?:\[\])?\*?\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*$/.exec(raw)
    if (m) {
      qualifier = m[1]
      name = name || m[2]
    } else if (!name) {
      const m2 = /([A-Za-z_]\w*)\s*$/.exec(raw.replace(/^\*+/, '').replace(/^\[\]/, ''))
      if (m2) name = m2[1]
    }
    let importSource = extra.importSource || ''
    if (!importSource && qualifier) importSource = importSourceForQualifier(qualifier, file)
    const dir = importSource ? dirForImportSource(importSource) : null
    return { typeName: name, raw: raw || name, qualifier, importSource, dir, constructorCallee: extra.constructorCallee || null }
  }

  /** raw → 结构化类型引用 + 项目内类型定义候选 */
  function resolveTypeInfo(rawType, typeName, file, extra = {}) {
    const info = typeRefFromRaw(rawType, typeName, file, extra)
    if (!info.typeName) return { ...info, defs: [] }
    // 明确是外部包类型时不匹配同名本地类型
    if (info.importSource && !info.dir) return { ...info, defs: [] }
    let defs = index.typesByName.get(info.typeName) || []
    if (info.dir) {
      const exact = defs.filter((d) => d.dir === info.dir)
      if (exact.length) defs = exact
    }
    if (!info.dir && !info.qualifier) {
      const fdir = fileInfo(file)?.dir
      const samePkg = fdir ? defs.filter((d) => d.dir === fdir) : []
      if (samePkg.length === 1) { defs = samePkg; info.dir = fdir }
      else if (defs.length === 1) info.dir = defs[0].dir
    } else if (!info.dir && defs.length === 1) {
      info.dir = defs[0].dir
    }
    return { ...info, defs }
  }

  function entityBrief(id) {
    const e = index.entityById.get(id)
    return {
      id,
      name: e?.name || id,
      location: e?.location || '',
      qualifiedName: e?.qualifiedName || '',
      layer: e?.layer || 'UNCLASSIFIED',
    }
  }

  /**
   * 调用表达式作为链根时，取被调函数的声明返回类型：dao.DbUse(x) → *xorm.Engine、master() → *xorm.Engine。
   * 只认唯一的包级 / 同包函数，且返回类型是单一类型（多返回值、接口返回跳过）。
   */
  function calleeReturnType(callee, file) {
    if (!callee) return null
    let ids = []
    if (callee.kind === 'package' && callee.field) {
      const dir = dirForImportSource(callee.importSource || '')
      if (dir) ids = index.functionsByDirName.get(`${dir}|${callee.field}`) || []
    } else if (callee.kind === 'func' && callee.name) {
      const dir = fileInfo(file)?.dir || '.'
      ids = index.functionsByDirName.get(`${dir}|${callee.name}`) || []
    }
    if (ids.length !== 1) return null
    const ent = index.entityById.get(ids[0])
    const ret = String(ent?.returnType || '').trim()
    if (!ret || ret.startsWith('(') || ret.includes(',')) return null
    const entFile = String(ent.location || '').split(':')[0] || file
    return resolveTypeInfo(ret, '', entFile, {})
  }

  /** http/cron/consumer 调用点根接收者 → 类型信息 */
  function receiverTypeOfBase(site, file, hints = null) {
    const root = site?.root || site?.receiver
    if (!root) return { typeName: '', raw: '', qualifier: '', importSource: '', dir: null, defs: [], constructorCallee: null }
    if (root.kind === 'ident') {
      if (hints && typeof hints.varTypeOf === 'function') {
        const hit = hints.varTypeOf(root.name)
        if (hit) return hit
      }
      const info = resolveTypeInfo(root.rawType || root.type || '', root.type || '', file, { importSource: root.importSource || '' })
      if (!info.typeName) {
        // 包级函数调用作为链根：dao.DbUse(x).Table(...) —— root 是包别名，最内层链步骤就是该函数
        const imp = fileInfo(file)?.imports.get(root.name)
        const last = site?.chain?.[site.chain.length - 1]
        if (imp && last?.field) {
          const ret = calleeReturnType({ kind: 'package', field: last.field, importSource: imp.source }, file)
          if (ret?.typeName) return ret
        }
      }
      if (!info.typeName && root.initCallee && facades.length) {
        // 外部封装：x := pkg.GetDbInstance() 的返回类型由约定给出（源码不可见）
        const cands = symbolCandidates({ field: root.initCallee.field || root.initCallee.name, importSource: root.initCallee.importSource })
        const f = facades.find((x) => symbolMatches(x.symbol, cands))
        if (f) return typeRefFromRaw(f.returns, '', file, { importSource: f.returnsImportPath || '' })
      }
      return info
    }
    if (root.kind === 'selector') {
      if (root.isPackage) {
        const importSource = root.importSource || ''
        const dir = dirForImportSource(importSource)
        const pv = dir ? index.pkgVarsByDir.get(dir)?.get(root.field) : null
        if (pv) {
          return resolveTypeInfo(pv.rawType, pv.type, file, { importSource: pv.importSource || '' })
        }
        return { typeName: '', raw: '', qualifier: '', importSource, dir, defs: [], constructorCallee: null, packageVarName: root.field }
      }
      // 结构体字段访问：先用 base 类型查字段定义（带 importSource），再用 parser 给的 raw
      if (root.baseType || root.baseRawType) {
        const base = resolveTypeInfo(root.baseRawType || root.baseType || '', root.baseType || '', file, {})
        const def = base.defs[0]
        const f = def?.fields?.get(root.field)
        if (f) {
          return resolveTypeInfo(f.rawType || f.type, f.type, file, { importSource: f.importSource || '' })
        }
      }
      if (root.fieldRawType || root.fieldType) {
        return resolveTypeInfo(root.fieldRawType || root.fieldType, root.fieldType || root.type || '', file, {})
      }
      if (root.type) return resolveTypeInfo(root.rawType || root.type, root.type, file, { importSource: root.importSource || '' })
      return { typeName: '', raw: '', qualifier: '', importSource: root.importSource || '', dir: dirForImportSource(root.importSource || ''), defs: [], constructorCallee: null }
    }
    if (root.kind === 'call') {
      const info = resolveTypeInfo(root.rawType || root.type || '', root.type || '', file, {
        importSource: root.importSource || root.callee?.importSource || '',
        constructorCallee: root.callee || null,
      })
      if (!info.typeName) {
        const ret = calleeReturnType(root.callee, file)
        if (ret?.typeName) return ret
      }
      return info
    }
    const info = resolveTypeInfo(root.rawType || root.type || '', root.type || '', file, { importSource: root.importSource || '' })
    return info
  }

  /**
   * 链根类型：项目差异脚本优先（它认得解析器认不出的链根，比如方法调用 h.db() 的返回类型），
   * 脚本不认时用解析器的结果
   */
  function receiverTypeOf(site, file, hints = null) {
    if (deltas) {
      const hit = deltas.rootType(site, { importOf: (name) => fileInfo(file)?.imports.get(name)?.source || '' })
      if (hit) {
        const v = hit.value
        const ti = typeof v === 'string'
          ? resolveTypeInfo(v, '', file, {})
          : typeRefFromRaw(v.raw || v.typeName || '', v.typeName || '', file, { importSource: v.importSource || '' })
        if (ti.typeName) return ti
      }
    }
    return receiverTypeOfBase(site, file, hints)
  }

  function resolveMethod(typeInfo, methodName, ctx = {}) {
    if (!typeInfo || !typeInfo.typeName || !methodName) return { status: 'unresolved', reason: 'no type info' }
    let ids = []
    if (typeInfo.dir) {
      ids = index.methodsByDirTypeName.get(`${typeInfo.dir}|${typeInfo.typeName}|${methodName}`) || []
    }
    if (!ids.length && !typeInfo.dir) {
      ids = index.methodsByTypeName.get(`${typeInfo.typeName}|${methodName}`) || []
    }
    // 类型定义上的嵌入字段（同包/import 解析）支持一层递归
    if (!ids.length && typeInfo.defs?.length) {
      for (const def of typeInfo.defs) {
        for (const [, f] of def.fields || []) {
          const ft = resolveTypeInfo(f.rawType || f.type, f.type, def.file, { importSource: f.importSource || '' })
          if (ft.typeName && (ft.dir || ft.typeName !== typeInfo.typeName)) {
            const sub = resolveMethod(ft, methodName, ctx)
            if (sub.status === 'resolved') return sub
          }
        }
      }
    }
    ids = [...new Set(ids)]
    if (ids.length === 1) return { status: 'resolved', entityId: ids[0], confidence: 0.85 }
    if (ids.length > 1) {
      const sameDir = ctx.dir ? ids.filter((id) => index.entityById.get(id)?.location?.startsWith(ctx.dir + '/')) : []
      if (sameDir.length === 1) return { status: 'resolved', entityId: sameDir[0], confidence: 0.75 }
      return {
        status: 'ambiguous',
        candidates: ids.map(entityBrief),
        reason: `type ${typeInfo.typeName}.${methodName} has ${ids.length} candidates`,
      }
    }
    return { status: 'unresolved', reason: `no method ${typeInfo.typeName}.${methodName}` }
  }

  function globalCallableFallback(name, ctx = {}) {
    if (!name) return { status: 'unresolved' }
    const ids = [...new Set([
      ...(index.functionsByName.get(name) || []),
      ...(index.methodsByName.get(name) || []),
    ])]
    if (ids.length === 1) return { status: 'resolved', entityId: ids[0], confidence: 0.45, via: 'global-unique' }
    if (ids.length > 1) {
      const sameDir = ctx.dir ? ids.filter((id) => index.entityById.get(id)?.location?.startsWith(ctx.dir + '/')) : []
      // 只有恰好一个同目录候选才收敛；否则保持歧义交给 overrides / AI
      if (sameDir.length === 1 && ctx.allowDirTieBreak) return { status: 'resolved', entityId: sameDir[0], confidence: 0.5, via: 'same-dir' }
      return {
        status: 'ambiguous',
        candidates: ids.map(entityBrief),
        reason: `name ${name} matches ${ids.length} callables (no scope/type match)`,
      }
    }
    return { status: 'unresolved', reason: `unresolved callable ${name}` }
  }

  const pkgVarCache = new Map()

  function findFieldType(typeInfo, fieldName, visited = new Set()) {
    if (!typeInfo || !typeInfo.typeName || !fieldName) return null
    const defs = typeInfo.defs?.length ? typeInfo.defs : (index.typesByName.get(typeInfo.typeName) || [])
    for (const def of defs) {
      const f = def.fields?.get(fieldName)
      if (f) {
        const key = `${def.dir}|${def.name}|${fieldName}`
        if (visited.has(key)) return null
        visited.add(key)
        return resolveTypeInfo(f.rawType || f.type, f.type, def.file, { importSource: f.importSource || '' })
      }
    }
    for (const def of defs) {
      for (const [fname, f] of def.fields || []) {
        if (!f.embedded) continue
        const ft = resolveTypeInfo(f.rawType || f.type, f.type, def.file, { importSource: f.importSource || '' })
        const hit = findFieldType(ft, fieldName, visited)
        if (hit) return hit
      }
    }
    return null
  }

  function resolveTypeExpr(text, file, visited) {
    let t = String(text || '').trim()
    const mNew = /^new\((.+)\)$/.exec(t)
    if (mNew) t = mNew[1].trim()
    t = t.replace(/^&/, '')
    const mComp = /^([A-Za-z_][\w.]*)\s*\{/.exec(t)
    if (mComp) t = mComp[1]
    if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)?$/.test(t)) return null
    const parts = t.split('.')
    const fi = fileInfo(file)
    if (parts.length === 2 && fi?.imports.get(parts[0])) {
      const imp = fi.imports.get(parts[0]).source
      const dir = dirForImportSource(imp)
      if (dir) {
        const defs = index.typesByName.get(parts[1]) || []
        const exact = defs.find((d) => d.dir === dir)
        if (exact) return { typeName: parts[1], raw: t, importSource: imp, dir, defs: [exact] }
        const pv = resolvePkgVar(dir, parts[1], visited)
        if (pv) return pv
      }
    }
    return resolveTypeInfo(t, parts[parts.length - 1], file, {})
  }

  function resolvePkgVar(dir, name, visited = new Set()) {
    if (!dir || !name) return null
    const key = `${dir}|${name}`
    if (pkgVarCache.has(key)) return pkgVarCache.get(key)
    if (visited.has(key)) return null
    visited.add(key)
    const pv = index.pkgVarsByDir.get(dir)?.get(name)
    if (!pv) return null
    const file = pv.file || (index.packages.get(dir)?.files || [])[0]
    let result = null
    const init = String(pv.init || '').trim()
    if (init) {
      if (/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)+$/.test(init)) {
        const chain = resolveChainBase(init, file, visited)
        if (chain) {
          const ft = findFieldType(chain.baseTypeInfo, chain.last, visited)
          if (ft) result = ft
        }
      } else {
        result = resolveTypeExpr(init, file, visited)
      }
    }
    if (!result) result = resolveTypeInfo(pv.rawType, pv.type, file, { importSource: pv.importSource || '' })
    pkgVarCache.set(key, result)
    return result
  }

  /** 把 a.b.c 链解析到「倒数第二段结束处的类型 + 最后一段名字」（字段链 / 方法值共用） */
  function resolveChainBase(init, file, visited = new Set()) {
    if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)+$/.test(init)) return null
    const segs = init.split('.')
    const fi = fileInfo(file)
    let cur = null
    let idx = 0
    if (fi?.imports.has(segs[0])) {
      const imp = fi.imports.get(segs[0]).source
      const dir = dirForImportSource(imp)
      if (!dir || segs.length < 2) return null
      cur = resolvePkgVar(dir, segs[1], visited)
      idx = 2
      if (!cur) return null
    } else {
      const dir = fi?.dir || '.'
      cur = resolvePkgVar(dir, segs[0], visited)
      if (!cur) return null
      idx = 1
    }
    for (; idx < segs.length - 1; idx += 1) {
      const ft = findFieldType(cur, segs[idx], visited)
      if (!ft) {
        // 方法返回值无法静态确定；如果中间段是方法名则链到此中止
        return null
      }
      cur = ft
    }
    return { baseTypeInfo: cur, last: segs[segs.length - 1], raw: init }
  }

  /**
   * 把调用参数解析为可调用实体（函数 / 方法 / 闭包 / 实现 Run() 的 job struct 等）
   * ctx: { file, dir, methodHints?: string[] }
   * 返回 { status, entityId?, candidates?, confidence?, reason? }
   */
  function resolveCallable(arg, ctx = {}) {
    if (!arg) return { status: 'unresolved', reason: 'missing arg' }
    const file = ctx.file
    const dir = ctx.dir || fileInfo(file)?.dir || '.'
    const withFile = { ...ctx, file, dir }

    if (arg.kind === 'func_literal') {
      if (arg.entityId) return { status: 'resolved', entityId: 'go:' + arg.entityId, confidence: 0.95 }
      return { status: 'unresolved', reason: 'anonymous func without entity' }
    }

    if (arg.kind === 'unary' && arg.operand) return resolveCallable(arg.operand, withFile)

    if (arg.kind === 'call') {
      const c = arg.callee
      const field = c?.field || c?.name || c?.callee?.field || c?.callee?.name || ''
      if (field === 'append') {
        const last = arg.args?.[arg.args.length - 1]
        if (last) return resolveCallable(last, withFile)
      }
      // 1) 约定声明的包装：ctl.Response(ctl.x) → ctl.x
      const declared = declaredWrappers.find((w) => w.method === field
        && (!w.symbol || symbolMatches(w.symbol, symbolCandidates({ field, importSource: c?.importSource }))))
      if (declared) {
        const target = arg.args?.[declared.handlerArg]
        if (target) {
          coverage?.bump('handlerWrapper', declared.method, ctx.siteKey || `${file}:${arg.text}`)
          const r = resolveCallable(target, withFile)
          return r.status === 'resolved' ? { ...r, via: 'wrapper' } : r
        }
      }
      // 2) 内置包装名单
      if (BUILTIN_WRAPPER_METHODS.includes(field)) {
        const first = arg.args?.[0]
        if (first) return resolveCallable(first, withFile)
      }
      // 3) 通用：参数里恰好有一个能解析成可调用体（不按名字猜）
      const hits = []
      for (const a of arg.args || []) {
        const r = resolveCallable(a, withFile)
        if (r.status === 'resolved' || r.status === 'ambiguous') hits.push(r)
      }
      if (hits.length === 1) {
        const r = hits[0]
        return r.status === 'resolved' ? { ...r, confidence: Math.min(r.confidence ?? 0.75, 0.8), via: 'call-arg' } : r
      }
      if (hits.length > 1) {
        return {
          status: 'ambiguous',
          candidates: hits.flatMap((h) => h.candidates || []).slice(0, 20),
          reason: `call expression ${field || arg.text} has ${hits.length} callable args`,
        }
      }
      // 4) 项目差异脚本的拆包钩子
      if (deltas) {
        const hit = deltas.unwrapHandler(arg, { importOf: (name) => fileInfo(file)?.imports.get(name)?.source || '' })
        if (hit?.value) {
          const r = resolveCallable(hit.value, withFile)
          if (r.status !== 'unresolved') return { ...r, via: 'script' }
        }
      }
      // 构造器式包装：T{...} / NewX(...) 不当作 handler；返回 unresolved
      return { status: 'unresolved', reason: `call expression is not a callable (${field || arg.text})` }
    }

    if (arg.kind === 'composite') {
      const ti = resolveTypeInfo(arg.rawType || arg.typeName, arg.typeName, file, { importSource: arg.importSource || '' })
      const hints = ctx.methodHints || []
      for (const hint of hints) {
        const r = resolveMethod(ti, hint, withFile)
        if (r.status === 'resolved') return r
        if (r.status === 'ambiguous') return r
      }
      return { status: 'unresolved', reason: `composite literal ${arg.typeName || arg.text} has no hint method` }
    }

    if (arg.kind === 'identifier') {
      const name = arg.name
      const localType = arg.localType || ''
      if (arg.localInit && arg.localInit.includes('.')) {
        const chain = resolveChainBase(arg.localInit, file, new Set())
        if (chain?.baseTypeInfo?.typeName) {
          const r = resolveMethod(chain.baseTypeInfo, chain.last, withFile)
          if (r.status === 'resolved' || r.status === 'ambiguous') return r
        }
      }
      const looksFuncType = localType === 'func()' || localType.includes('func(')
      // 1) 同包函数（局部变量如果是非 func 类型则不是函数）
      if (!localType || looksFuncType) {
        const sameDirFuncs = index.functionsByDirName.get(`${dir}|${name}`) || []
        if (sameDirFuncs.length === 1) return { status: 'resolved', entityId: sameDirFuncs[0], confidence: 0.95 }
        if (sameDirFuncs.length > 1) return { status: 'ambiguous', candidates: sameDirFuncs.map(entityBrief), reason: `multiple funcs ${name} in ${dir}` }
      }
      // 2) 变量持有的 struct/类型：按 methodHints 查找方法（如 AddJob(spec, jobVar) → Job.Run）
      const hints = ctx.methodHints || []
      if (hints.length) {
        const ti = resolveTypeInfo(arg.localRawType || localType, localType, file, { importSource: arg.localImportSource || '' })
        for (const hint of hints) {
          const r = resolveMethod(ti, hint, withFile)
          if (r.status === 'resolved') return r
          if (r.status === 'ambiguous') return r
        }
      }
      // 3) 全局唯一兜底（不做字母序/打分猜测）
      return globalCallableFallback(name, withFile)
    }

    if (arg.kind === 'selector') {
      const field = arg.field
      if (!field) return { status: 'unresolved' }
      // 包限定：pkg.Func
      if (arg.isPackage || arg.importSource) {
        const d = dirForImportSource(arg.importSource || '')
        if (d) {
          const ids = index.functionsByDirName.get(`${d}|${field}`) || []
          if (ids.length === 1) return { status: 'resolved', entityId: ids[0], confidence: 0.9 }
          if (ids.length > 1) return { status: 'ambiguous', candidates: ids.map(entityBrief), reason: `package func ${field} duplicated` }
          const m = index.methodsByDirTypeName.get(`${d}|${arg.baseType || ''}|${field}`) || []
          if (m.length === 1) return { status: 'resolved', entityId: m[0], confidence: 0.8 }
          return { status: 'unresolved', reason: `external/unknown package symbol ${arg.obj}.${field}` }
        }
        return { status: 'unresolved', reason: `external package symbol ${arg.obj}.${field}` }
      }
      // 接收者方法：svc.Method / obj.Field.Method
      const raw = arg.fieldRawType || arg.baseRawType || ''
      const typeName = arg.fieldType || arg.baseType || ''
      // parser 的 fieldType 是 base 的类型；字段本身类型需按 base 查
      const baseInfo = resolveTypeInfo(arg.baseRawType || arg.baseType || '', arg.baseType || '', file, {})
      let ti = baseInfo
      if (!ti.typeName) ti = resolveTypeInfo(arg.baseRawType || arg.baseType || '', arg.baseType || '', file, {})
      // 如果 base 是包级变量，尝试查包变量类型（同包）
      if (!ti.typeName && arg.obj) {
        const pv = index.pkgVarsByDir.get(dir)?.get(arg.obj)
        if (pv) ti = resolveTypeInfo(pv.rawType, pv.type, file, { importSource: pv.importSource || '' })
      }
      if (ti.typeName) {
        const r = resolveMethod(ti, field, withFile)
        if (r.status === 'resolved' || r.status === 'ambiguous') return r
      }
      if (arg.obj && /^[A-Za-z_]\w*$/.test(arg.obj)) {
        const pv = resolvePkgVar(dir, arg.obj, new Set())
        if (pv?.typeName) {
          const r = resolveMethod(pv, field, withFile)
          if (r.status === 'resolved' || r.status === 'ambiguous') return r
        }
      }
      // 4) 全局唯一兜底
      return globalCallableFallback(field, withFile)
    }

    return { status: 'unresolved', reason: `unsupported arg kind ${arg.kind}` }
  }

  /** 路径/常量片段解析：把 ref 解析为字面量，解析不了保留占位 */
  function resolveParts(parts, file) {
    const dir = fileInfo(file)?.dir || '.'
    const out = []
    const unresolved = []
    for (const part of parts || []) {
      if (!part) continue
      if (part.kind === 'literal') {
        out.push(part)
        continue
      }
      if (part.kind === 'ref') {
        let value
        if (part.importSource) {
          const ci = index.constsByImportPath.get(part.importSource)
          if (ci && ci.has(part.name)) value = ci.get(part.name)
          if (value === undefined) {
            const k1 = `${part.importSource}.${part.name}`
            const k2 = `${part.importSource}|${part.name}`
            if (index.externalConstants.has(k1)) value = index.externalConstants.get(k1)
            else if (index.externalConstants.has(k2)) value = index.externalConstants.get(k2)
          }
        } else {
          const cd = index.constsByDir.get(dir)
          if (cd && cd.has(part.name)) value = cd.get(part.name)
        }
        if (value !== undefined) {
          out.push({ kind: 'literal', value: String(value) })
        } else {
          const np = { kind: 'ref', obj: part.obj || '', name: part.name, importSource: part.importSource || '', symbol: part.obj ? `${part.obj}.${part.name}` : part.name }
          out.push(np)
          unresolved.push(np)
        }
        continue
      }
      out.push(part)
      unresolved.push(part)
    }
    const merged = mergeParts(out)
    const resolved = unresolved.length === 0
    return {
      parts: merged,
      resolved,
      value: resolved ? merged.filter((p) => p.kind === 'literal').map((p) => p.value).join('') : null,
      unresolved,
    }
  }

  function resolveStringArg(arg, file) {
    if (!arg) return null
    if (arg.kind === 'string' && typeof arg.value === 'string') return arg.value
    const parts = arg.parts || []
    if (!parts.length) return null
    const r = resolveParts(parts, file)
    return r.resolved ? r.value : null
  }

  function resolveConstByName(obj, name, file) {
    const dir = fileInfo(file)?.dir || '.'
    if (obj) {
      const imp = importSourceForQualifier(obj, file)
      if (imp) {
        const ci = index.constsByImportPath.get(imp)
        if (ci && ci.has(name)) return ci.get(name)
        const k = `${imp}.${name}`
        if (index.externalConstants.has(k)) return index.externalConstants.get(k)
      }
      // struct field / other object: not a const
      return undefined
    }
    const cd = index.constsByDir.get(dir)
    if (cd && cd.has(name)) return cd.get(name)
    return undefined
  }

  return {
    index,
    dirForImportSource,
    importSourceForQualifier,
    typeRefFromRaw,
    resolveTypeInfo,
    receiverTypeOf,
    resolveMethod,
    resolveCallable,
    resolveParts,
    resolveStringArg,
    resolveConstByName,
    resolvePkgVar,
    globalCallableFallback,
  }
}
