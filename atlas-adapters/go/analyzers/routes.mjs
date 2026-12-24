/**
 * 路由分析器：分组前缀按包作用域解析（跨文件共享），路径用结构化片段保存，
 * 解析不了的前缀保留占位并进入 unresolved，不再静默丢弃。
 */
import { renderParts } from '../resolver.mjs'

function concatPathParts(base, extra) {
  const parts = [...(base || []), ...(extra || [])]
  const out = []
  for (const p of parts) {
    if (!p) continue
    if (p.kind === 'literal') {
      let v = String(p.value || '')
      if (!out.length) {
        if (v && !v.startsWith('/')) v = '/' + v
      } else {
        const prev = out[out.length - 1]
        if (v && !v.startsWith('/') && !(prev.kind === 'literal' && prev.value.endsWith('/'))) v = '/' + v
      }
      v = v.replace(/\/{2,}/g, '/')
      if (!v) continue
      if (out.length && out[out.length - 1].kind === 'literal') {
        out[out.length - 1] = { kind: 'literal', value: out[out.length - 1].value + v }
      } else {
        out.push({ kind: 'literal', value: v })
      }
    } else {
      let np = p
      if (np.kind === 'ref' && !np.symbol) np = { ...np, symbol: np.obj ? `${np.obj}.${np.name}` : np.name }
      out.push(np)
    }
  }
  if (out.length && out[out.length - 1].kind === 'literal' && out[out.length - 1].value.length > 1) {
    const v = out[out.length - 1].value.replace(/\/+$/, '')
    if (v) out[out.length - 1] = { kind: 'literal', value: v }
    else out.pop()
  }
  return out
}

function serializeParts(parts) {
  return (parts || []).map((p) => {
    if (p.kind === 'literal') return { kind: 'literal', value: p.value }
    if (p.kind === 'ref') return { kind: 'ref', symbol: p.symbol || (p.obj ? `${p.obj}.${p.name}` : p.name) }
    return { kind: 'unknown', text: p.text || '?' }
  })
}

export function analyzeRoutes(ctx) {
  const { results, index, resolver, adapters, service, hash8, addComponent, addEntry, addUnresolved } = ctx
  const routeAdapters = adapters.route || []
  const generic = routeAdapters.find((a) => a.fallback) || null
  const frameworkAdapters = routeAdapters.filter((a) => !a.fallback)
  const groupMaps = new Map() // scopeKey -> Map(varName -> {parts, adapterId})

  const dirOfFile = (file) => index.files.get(file)?.dir || '.'
  const pkgKey = (dir) => `pkg:${dir}`
  const scopeKey = (site) => site.enclosingFunction ? `fn:${site.enclosingFunction}` : pkgKey(dirOfFile(site.file))

  function lookupGroup(site, name) {
    const fnScope = site.enclosingFunction ? `fn:${site.enclosingFunction}` : pkgKey(dirOfFile(site.file))
    return groupMaps.get(fnScope)?.get(name) || groupMaps.get(pkgKey(dirOfFile(site.file)))?.get(name) || null
  }

  function receiverMatches(adapter, recv) {
    if (!recv) return false
    if (recv.constructorCallee && adapter.constructorType) {
      const ct = adapter.constructorType(recv.constructorCallee)
      if (ct) return true
    }
    try {
      return !!(adapter.matches && adapter.matches(recv))
    } catch {
      return false
    }
  }

  function adapterForSite(site) {
    const recv = resolver.receiverTypeOf(site, site.file)
    for (const a of frameworkAdapters) {
      if (receiverMatches(a, recv)) return { adapter: a, recv, framework: true }
    }
    return { adapter: generic, recv, framework: false }
  }

  function routerLike(site, recv) {
    const rootText = site.root?.text || site.receiver?.text || ''
    return !!(generic?.isRouterLikeText && generic.isRouterLikeText(rootText))
  }

  function prefixOfRoot(site, root) {
    if (!root) return []
    if (root.kind === 'ident') {
      const hit = lookupGroup(site, root.name)
      if (hit) return hit.parts || []
    }
    if (root.kind === 'selector' && root.isPackage) {
      const hit = lookupGroup(site, root.text)
      if (hit) return hit.parts || []
    }
    return []
  }

  function prefixOfChain(steps, site, adapter, recv) {
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i]
      const g = adapter.groupStep ? adapter.groupStep(step) : null
      if (!g) continue
      if (adapter.fallback) {
        // 通用适配器的分组调用需要接收者像路由器/分组；否则不当作 group
        const baseText = i + 1 < steps.length ? site.root?.text : (site.root?.text || '')
        const known = routerLike(site, recv) || !!lookupGroup(site, baseText) || /router|group|mux/i.test(baseText || '')
        if (!known) continue
      }
      const base = i + 1 < steps.length ? prefixOfChain(steps.slice(i + 1), site, adapter, recv) : prefixOfRoot(site, site.root)
      const segParts = g.prefixArg ? resolver.resolveParts(g.prefixArg.parts || [], site.file).parts : []
      return concatPathParts(base || [], segParts)
    }
    return prefixOfRoot(site, site.root)
  }

  const allSites = []
  for (const r of results) for (const s of r.callSites || []) allSites.push(s)

  // Pass 1: 收集分组变量（按包作用域共享；多遍以支持跨文件前向引用）
  for (let pass = 0; pass < 3; pass += 1) {
    for (const site of allSites) {
      if (!site.assignedTo || !site.assignedTo.length) continue
      if (site.kind !== 'method' && site.kind !== 'package') continue
      const file = site.file
      let { adapter, recv } = adapterForSite(site)
      if (site.root?.kind === 'ident') {
        const hit = lookupGroup(site, site.root.name)
        if (hit?.adapterId) {
          const byId = routeAdapters.find((a) => a.id === hit.adapterId)
          if (byId) adapter = byId
        }
      }
      const chain = site.chain || []
      let found = null
      for (let i = 0; i < chain.length; i += 1) {
        const step = chain[i]
        const g = adapter.groupStep ? adapter.groupStep(step) : null
        if (!g) continue
        if (adapter.fallback) {
          const rootText = site.root?.text || ''
          const known = routerLike(site, recv) || !!lookupGroup(site, rootText) || /router|group|mux|engine/i.test(rootText)
          if (!known) continue
        }
        const base = i + 1 < chain.length ? prefixOfChain(chain.slice(i + 1), site, adapter, recv) : prefixOfRoot(site, site.root)
        const segParts = g.prefixArg ? resolver.resolveParts(g.prefixArg.parts || [], file).parts : []
        found = { parts: concatPathParts(base || [], segParts), adapterId: adapter.id }
        break
      }
      if (!found) continue
      const dir = dirOfFile(file)
      const fnScope = scopeKey(site)
      const isPkgVar = !!index.pkgVarsByDir.get(dir)?.has(site.assignedTo[0])
      for (const name of site.assignedTo) {
        if (!groupMaps.has(fnScope)) groupMaps.set(fnScope, new Map())
        groupMaps.get(fnScope).set(name, found)
        if (isPkgVar) {
          const pk = pkgKey(dir)
          if (!groupMaps.has(pk)) groupMaps.set(pk, new Map())
          groupMaps.get(pk).set(name, found)
        }
      }
    }
  }

  // Pass 2: 解析路由
  const usedKeys = new Map()
  for (const site of allSites) {
    if (site.kind !== 'method' && site.kind !== 'package') continue
    const file = site.file
    if (!file || !site.chain?.length) continue
    const dir = dirOfFile(file)
    let { adapter, recv, framework } = adapterForSite(site)
    let groupHit = null
    if (site.root?.kind === 'ident') {
      groupHit = lookupGroup(site, site.root.name)
      if (groupHit?.adapterId) {
        const byId = routeAdapters.find((a) => a.id === groupHit.adapterId)
        if (byId) { adapter = byId; framework = true }
      }
    }
    const step = site.chain[0]
    const hctx = {
      stringValue: (arg) => resolver.resolveStringArg(arg, file),
      pathText: (arg) => resolver.resolveStringArg(arg, file),
      receiverRouterLike: routerLike(site, recv),
      adapterMatched: !!framework,
      groupVar: groupHit,
    }
    const candidates = []
    if (adapter) candidates.push(adapter)
    if (generic && !candidates.includes(generic)) candidates.push(generic)
    let route = null
    let routeAdapter = null
    for (const a of candidates) {
      if (!a.routeStep) continue
      // 非 fallback 适配器要求接收者匹配（或分组变量）
      if (!a.fallback && !receiverMatches(a, recv) && !groupHit) continue
      const r = a.routeStep(step, hctx)
      if (r && r.pathArg) {
        route = r
        routeAdapter = a
        break
      }
    }
    if (!route) continue

    // 路径模板 = 接收者前缀 + 路由路径
    const pathResolved = resolver.resolveParts(route.pathArg.parts || [], file)
    let prefixParts = []
    if (site.chain.length > 1) prefixParts = prefixOfChain(site.chain.slice(1), site, routeAdapter, recv)
    else prefixParts = prefixOfRoot(site, site.root)
    const fullParts = concatPathParts(prefixParts, pathResolved.parts)
    const renderedPath = renderParts(fullParts) || '/'
    const fullyResolved = fullParts.every((p) => p.kind === 'literal')
    const method = route.method || 'ANY'

    let baseKey = `endpoint:${file}#${method} ${renderedPath}`
    const seen = usedKeys.get(baseKey) || 0
    usedKeys.set(baseKey, seen + 1)
    if (seen > 0) baseKey = `${baseKey}@${site.line}`
    const compId = 'go-http-' + hash8(service + '|' + baseKey)

    const handlerArg = route.handlerArg
    const handlerRes = handlerArg ? resolver.resolveCallable(handlerArg, { file, dir }) : { status: 'unresolved', reason: 'no handler arg' }
    const handlerDisplay = handlerArg
      ? (handlerArg.kind === 'func_literal' ? 'func literal' : (handlerArg.text || ''))
      : ''

    const attrs = {
      httpMethod: method,
      path: renderedPath,
      handler: handlerDisplay,
      handlerEntityId: handlerRes.status === 'resolved' ? handlerRes.entityId : null,
      source: 'go',
      routeFramework: routeAdapter.id,
      pathResolved: fullyResolved,
      pathParts: serializeParts(fullParts),
    }
    if (handlerRes.status === 'ambiguous') attrs.handlerCandidates = handlerRes.candidates || []

    const comp = {
      id: compId,
      kind: 'http_endpoint',
      framework: 'go',
      name: `${method} ${renderedPath}`,
      service,
      attributes: attrs,
      implRefs: handlerRes.status === 'resolved' ? [handlerRes.entityId] : [],
      evidence: [{ file, line: site.line || 0, rule: `go:route:${routeAdapter.id}`, detail: `${method} ${renderedPath}` }],
      location: `${file}:${site.line || 0}`,
      confidence: fullyResolved && handlerRes.status === 'resolved' ? 0.85 : 0.6,
    }
    addComponent(comp)

    for (const p of fullParts) {
      if (p.kind === 'literal') continue
      addUnresolved({
        kind: 'route_prefix',
        file,
        line: site.line || 0,
        componentId: compId,
        expression: renderParts([p]),
        symbol: p.symbol || p.text || '',
        route: `${method} ${renderedPath}`,
        detail: '路由前缀/路径片段未能解析（可配置 constants 映射 / go.work / replace / extraRoots）',
      })
    }

    if (handlerRes.status === 'resolved') {
      addEntry(compId)
    } else {
      addUnresolved({
        kind: 'handler_binding',
        file,
        line: site.line || 0,
        componentId: compId,
        expression: handlerArg?.text || '',
        route: `${method} ${renderedPath}`,
        candidates: handlerRes.candidates || [],
        detail: handlerRes.reason || 'handler 无法唯一绑定',
      })
    }
  }
}
