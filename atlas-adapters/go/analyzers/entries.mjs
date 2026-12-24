/**
 * 入口分析器：定时调度 / CLI 等非 HTTP 入口（适配器提供识别规则，handler 走统一符号解析）
 */
export function analyzeEntries(ctx) {
  const { results, index, resolver, adapters, service, hash8, addComponent, addEntry, addUnresolved, entityById } = ctx
  const entryAdapters = adapters.entry || []
  const allSites = []
  for (const r of results) for (const s of r.callSites || []) allSites.push(s)

  const hctx = {
    stringValue: (arg) => resolver.resolveStringArg(arg, null),
  }

  const seenComp = new Set()
  for (const site of allSites) {
    if (site.kind !== 'method' && site.kind !== 'package') continue
    if (!site.file || !site.chain?.length) continue
    const file = site.file
    const dir = index.files.get(file)?.dir || '.'
    const recv = resolver.receiverTypeOf(site, file)
    for (const adapter of entryAdapters) {
      let matched = false
      try {
        matched = !!adapter.matches(recv, site, hctx)
      } catch {
        matched = false
      }
      if (!matched) continue
      let entries = null
      try {
        entries = adapter.extract ? adapter.extract(site, recv, { ...hctx, stringValue: (arg) => resolver.resolveStringArg(arg, file) }) : null
      } catch {
        entries = null
      }
      for (const e of entries || []) {
        if (!e || !e.entryType) continue
        const handlerArg = e.handlerArg
        const handlerRes = handlerArg
          ? resolver.resolveCallable(handlerArg, { file, dir, methodHints: e.methodHints || [] })
          : { status: 'unresolved', reason: 'no handler arg' }
        if (handlerRes.status !== 'resolved') {
          addUnresolved({
            kind: 'entry_binding',
            file,
            line: site.line || 0,
            expression: handlerArg?.text || '',
            candidates: handlerRes.candidates || [],
            detail: `${e.adapterId || adapter.id}: ${handlerRes.reason || 'handler 无法唯一绑定'}`,
          })
          continue
        }
        const handlerId = handlerRes.entityId
        const ent = entityById.get(handlerId)
        const handlerName = ent?.name || handlerArg?.text || 'job'
        const schedule = e.schedule || 'cron'
        const endpointKey = `cron:${file}#${schedule}#${handlerName}@${site.line || 0}`
        const compId = 'go-cron-' + hash8(service + '|' + endpointKey)
        if (seenComp.has(compId)) continue
        seenComp.add(compId)
        addComponent({
          id: compId,
          kind: 'scheduler',
          framework: 'go',
          name: `cron ${handlerName} [${schedule}]`,
          service,
          attributes: {
            schedule,
            cron: schedule,
            handler: handlerArg?.text || handlerName,
            handlerEntityId: handlerId,
            source: 'go',
            entryAdapter: e.adapterId || adapter.id,
          },
          implRefs: [handlerId],
          evidence: [{ file, line: site.line || 0, rule: `go:${e.adapterId || adapter.id}`, detail: `${handlerName} ${schedule}` }],
          location: `${file}:${site.line || 0}`,
          confidence: e.confidence || 0.7,
        })
        addEntry(compId)
      }
      if ((entries || []).length) {
        ctx.claimed?.entries.add(site.id)
        break
      }
    }
  }
}
