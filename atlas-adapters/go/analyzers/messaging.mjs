/**
 * 消息分析器：按类型来源匹配 MQ 适配器（kafka-go / sarama / 本地封装 / 项目内 facade），
 * 未识别的订阅注册调用产出 unresolved 候选；AI rules 可标注自定义注册函数。
 */
import { renderParts } from '../resolver.mjs'

function dirOfFile(index, file) {
  return index.files.get(file)?.dir || '.'
}

function skipTopicArgName(label) {
  return /(group|consumer_?num|partition|chan_?cap|timeout|retry|backoff|interval|batch|buffer|num|count|cap|size)$/i.test(label || '')
}

export function analyzeMessaging(ctx) {
  const { results, index, resolver, adapters, service, hash8, addComponent, addEntry, addResource, addUnresolved, entityById, reverseCallers, rules, conventionConsumers, coverage } = ctx
  const msgAdapters = adapters.messaging || []
  const clientAdapters = msgAdapters.filter((a) => a.hasClientTypes)
  const registrar = msgAdapters.find((a) => a.isFallback)

  const allSites = []
  for (const r of results) for (const s of r.callSites || []) allSites.push(s)

  const scopeOf = (site) => site.enclosingFunction ? `fn:${site.enclosingFunction}` : `pkg:${dirOfFile(index, site.file)}`

  // 项目内 facade 类型：结构体字段/嵌入包含 MQ client 类型的项目类型
  const facadeTypes = new Map()
  for (const [typeName, defs] of index.typesByName.entries()) {
    for (const def of defs) {
      let found = null
      for (const [, f] of def.fields || []) {
        const ti = resolver.resolveTypeInfo(f.rawType || f.type, f.type, def.file, { importSource: f.importSource || '' })
        const ad = clientAdapters.find((a) => a.isClientType && a.isClientType(ti))
        if (ad) { found = ad.id; break }
      }
      if (found) facadeTypes.set(`${def.dir}|${typeName}`, found)
    }
  }

  function facadeAdapterFor(recv) {
    if (!recv?.typeName) return null
    let id = recv.dir ? facadeTypes.get(`${recv.dir}|${recv.typeName}`) : null
    if (!id) {
      for (const [k, v] of facadeTypes.entries()) if (k.endsWith(`|${recv.typeName}`)) { id = v; break }
    }
    return id ? clientAdapters.find((a) => a.id === id) || null : null
  }

  function pickTopicArg(args, file) {
    for (let i = 0; i < (args || []).length; i += 1) {
      const a = args[i]
      if (!a) continue
      if (a.kind === 'func_literal' || a.kind === 'call') continue
      if (a.kind === 'identifier' && (/context/i.test(a.localType || '') || a.name === 'ctx')) continue
      const parts = a.parts || []
      if (!parts.length) continue
      if (!parts.some((p) => p.kind === 'literal' || p.kind === 'ref')) continue
      const refNames = parts.filter((p) => p.kind === 'ref').map((p) => p.name || '')
      const lastRef = refNames[refNames.length - 1] || ''
      const label = lastRef || a.text || ''
      if (lastRef && skipTopicArgName(lastRef) && !/topic/i.test(lastRef)) continue
      const r = resolver.resolveParts(parts, file)
      if (r.resolved && r.value) return { arg: a, parts: r.parts, value: r.value, resolved: true }
      if (r.unresolved.length) return { arg: a, parts: r.parts, value: null, resolved: false }
    }
    return null
  }

  function resolveHandlerArg(args, file) {
    const dir = dirOfFile(index, file)
    let ambiguous = null
    for (const a of args || []) {
      if (!a) continue
      let candidate = null
      if (a.kind === 'func_literal') candidate = a
      else if (a.kind === 'selector' && !a.isPackage && !a.importSource) candidate = a
      else if (a.kind === 'identifier' && (!a.localType || a.localType.startsWith('func'))) candidate = a
      if (!candidate) continue
      const r = resolver.resolveCallable(candidate, { file, dir })
      if (r.status === 'resolved') return { found: true, entityId: r.entityId, arg: candidate }
      if (r.status === 'ambiguous' && !ambiguous) ambiguous = { ...r, arg: candidate }
    }
    if (ambiguous) return { found: false, ambiguous: true, candidates: ambiguous.candidates || [], reason: ambiguous.reason || '', arg: ambiguous.arg }
    return { found: false, ambiguous: false }
  }

  // ---- 约定驱动的消费注册（messaging.consumers） ----
  function topicOfArg(arg, file) {
    if (!arg) return null
    const r = resolver.resolveParts(arg.parts || [], file)
    if (!r.parts.length) return null
    return { value: r.resolved ? r.value : null, parts: r.parts, arg }
  }

  function handlerOfArg(arg, file) {
    if (!arg) return { found: false, ambiguous: false }
    const r = resolver.resolveCallable(arg, { file, dir: dirOfFile(index, file) })
    if (r.status === 'resolved') return { found: true, entityId: r.entityId, arg }
    if (r.status === 'ambiguous') return { found: false, ambiguous: true, candidates: r.candidates || [], reason: r.reason || '', arg }
    return { found: false, ambiguous: false, arg, reason: r.reason || '' }
  }

  /** map[topic]handler：直接是复合字面量，或变量初始化为复合字面量 */
  function mapEntriesOf(arg) {
    const lit = arg?.kind === 'composite' ? arg : (arg?.kind === 'identifier' ? arg.initArg : null)
    if (!lit || !lit.keyed) return null
    const entries = Object.entries(lit.keyed)
    return entries.length ? entries : null
  }

  function handleConventionConsumer(site, conv) {
    const file = site.file
    const args = site.args || []
    const adapterId = `convention:${conv.id}`
    const pick = (i) => args[i >= 0 ? i : args.length + i]
    if (conv.shape === 'map') {
      const entries = mapEntriesOf(pick(conv.handlerArg))
      if (!entries) {
        addUnresolved({
          kind: 'consumer_registration',
          file,
          line: site.line || 0,
          expression: site.text,
          detail: `约定 ${conv.id} 期望 map[topic]handler 参数，未找到 map 字面量`,
        })
        return
      }
      for (const [keyText, valueArg] of entries) {
        const quoted = /^"/.test(keyText)
        const key = quoted ? keyText.replace(/^"|"$/g, '') : keyText
        const topic = { value: quoted ? key : null, parts: [{ kind: 'literal', value: key }] }
        emitMessaging(site, registrar, adapterId, 'consumes', [topic], handlerOfArg(valueArg, file))
      }
      return
    }
    const topic = topicOfArg(pick(conv.topicArg), file)
    if (!topic) {
      addUnresolved({
        kind: 'consumer_registration',
        file,
        line: site.line || 0,
        expression: site.text,
        detail: `约定 ${conv.id} 的 topic 参数无法解析`,
      })
      return
    }
    emitMessaging(site, registrar, adapterId, 'consumes', [topic], handlerOfArg(pick(conv.handlerArg), file))
  }

  // 第一遍：kafka-go 等 NewReader/NewWriter 配置里的 topic → 变量 topic 表
  const varTopics = new Map()
  for (const site of allSites) {
    if (!site.field || !clientAdapters.some((a) => a.isSetupField && a.isSetupField(site.field))) continue
    const calleeImport = site.callee?.importSource || ''
    const recv = resolver.receiverTypeOf(site, site.file)
    const adapter = clientAdapters.find((a) => a.matches && (a.matches(recv) || a.matches({ importSource: calleeImport })))
    if (!adapter || !adapter.setupTopics) continue
    // 只在能确认是构造器调用时采集（callee 为包级 selector）
    const topics = adapter.setupTopics(site.args)
    if (!topics.length) continue
    const resolved = topics.map((arg) => ({ arg, res: resolver.resolveParts(arg.parts || [], site.file) }))
    const scope = scopeOf(site)
    for (const name of site.assignedTo || []) varTopics.set(`${scope}|${name}`, resolved)
  }

  const mqSeen = new Set()
  const topicOps = new Map()

  function emitMessaging(site, adapter, adapterId, direction, topics, preHandler = null) {
    const file = site.file
    const srcId = site.enclosingFunction ? 'go:' + site.enclosingFunction : null
    if (!srcId) return
    const rel = direction === 'produces' ? 'produce' : 'consume'
    for (const topic of topics) {
      if (!topic.value) {
        const ps = topic.parts || []
        const bareLocal = ps.length === 1 && ps[0].kind === 'ref' && !ps[0].obj && !ps[0].importSource
        if (bareLocal) {
          addUnresolved({
            kind: 'topic',
            file, line: site.line || 0,
            expression: renderParts(ps),
            detail: 'topic 来自函数参数/局部变量，无法静态解析（内部转发调用不生成占位入口）',
          })
          continue
        }
      }
      const topicName = topic.value || renderParts(topic.parts) || '?'
      const topicResolved = !!topic.value
      const key = `${srcId}|${topicName}|${rel}`
      if (mqSeen.has(key)) continue
      mqSeen.add(key)
      if (topicResolved) {
        if (!topicOps.has(topicName)) topicOps.set(topicName, new Set())
        topicOps.get(topicName).add(rel)
      }
      const evidence = { file, line: site.line || 0, rule: `go:mq:${adapterId}`, detail: `${rel} ${topicName}` }
      if (direction === 'produces') {
        addComponent({
          id: 'go-mq-' + hash8(key),
          kind: 'mq',
          framework: 'go',
          name: `produce ${topicName}`,
          service,
          attributes: { topic: topicName, direction: 'produce', mq: adapterId, topicResolved },
          implRefs: [srcId],
          evidence: [evidence],
          location: `${file}:${site.line || 0}`,
          confidence: topicResolved ? 0.65 : 0.5,
        })
        continue
      }
      // consume
      let handlerId = null
      let handlerRes = preHandler || resolveHandlerArg(site.args, file)
      if (handlerRes.found) handlerId = handlerRes.entityId
      if (!handlerId && !handlerRes.ambiguous) {
        // 包装器模式：infra 薄封装只返回消息 channel，真正处理消息的是唯一业务调用方
        const srcEnt = entityById.get(srcId)
        const callers = [...(reverseCallers.get(srcId) || [])]
        if (srcEnt && ['INFRASTRUCTURE', 'SUPPORT', 'UNCLASSIFIED'].includes(srcEnt.layer) && callers.length === 1) {
          const cEnt = entityById.get(callers[0])
          if (cEnt && ['APPLICATION', 'DOMAIN'].includes(cEnt.layer)) handlerId = callers[0]
        }
        if (!handlerId) handlerId = srcId
      }
      const compId = 'go-mq-' + hash8(key)
      const attrs = { topic: topicName, direction: 'consume', mq: adapterId, handlerEntityId: handlerId, topicResolved }
      if (handlerRes.ambiguous) attrs.handlerCandidates = handlerRes.candidates || []
      const comp = {
        id: compId,
        kind: 'mq',
        framework: 'go',
        name: `consume ${topicName}`,
        service,
        attributes: attrs,
        implRefs: handlerId ? [handlerId] : [],
        evidence: [evidence],
        location: `${file}:${site.line || 0}`,
        confidence: topicResolved && handlerId ? 0.65 : 0.5,
      }
      addComponent(comp)
      if (handlerId) {
        addEntry(compId)
      } else if (handlerRes.ambiguous) {
        addUnresolved({
          kind: 'handler_binding',
          file,
          line: site.line || 0,
          componentId: compId,
          expression: handlerRes.arg?.text || '',
          candidates: handlerRes.candidates || [],
          detail: handlerRes.reason || 'consumer handler 无法唯一绑定',
        })
      }
      if (!topicResolved) {
        addUnresolved({
          kind: 'topic',
          file,
          line: site.line || 0,
          componentId: compId,
          expression: renderParts(topic.parts),
          detail: '消费/生产 topic 无法静态解析',
        })
      }
    }
  }

  // 第二遍：消费/生产调用
  for (const site of allSites) {
    if (site.kind !== 'method' && site.kind !== 'package') continue
    if (!site.file || !site.chain?.length) continue
    if (site.field && clientAdapters.some((a) => a.isSetupField && a.isSetupField(site.field))) continue
    const file = site.file
    const scope = scopeOf(site)
    const recv = resolver.receiverTypeOf(site, file)
    let adapter = clientAdapters.find((a) => a.matches && a.matches(recv, site))
    let isFacade = false
    if (!adapter) {
      const fa = facadeAdapterFor(recv)
      if (fa) { adapter = fa; isFacade = true }
    }
    if (adapter) {
      const direction = adapter.classify(site.field)
      if (!direction) continue
      ctx.claimed?.messaging.add(site.id)
      let topics = []
      if (site.root?.kind === 'ident') {
        const hit = varTopics.get(`${scope}|${site.root.name}`)
        if (hit?.length) topics = hit.map((x) => ({ ...x.res, arg: x.arg }))
      }
      if (!topics.length) {
        const pick = pickTopicArg(site.args, file)
        if (pick) topics = [pick]
      }
      if (!topics.length) continue
      emitMessaging(site, adapter, isFacade ? `${adapter.id}-facade` : adapter.id, direction, topics)
      continue
    }
    const conv = (conventionConsumers || []).find((c) => c.matches(site, recv))
    if (conv) {
      ctx.claimed?.messaging.add(site.id)
      handleConventionConsumer(site, conv)
      continue
    }
    if (registrar && registrar.fieldMatches(site.field)) {
      const pick = pickTopicArg(site.args, file)
      if (!pick) continue
      if (!pick.resolved && !(pick.parts || []).some((p) => p.kind === 'ref' && p.importSource)) continue
      const handlerRes = resolveHandlerArg(site.args, file)
      if (!handlerRes.found && !handlerRes.ambiguous) continue
      let calleeId = null
      if (recv?.typeName) {
        const m = resolver.resolveMethod(recv, site.field, { file, dir: dirOfFile(index, file) })
        if (m.status === 'resolved') calleeId = m.entityId
      }
      const rule = registrar.matchRule(rules, site, recv, calleeId)
      const hint = registrar.hasMessagingHint(site.field, recv)
      if (rule || hint) {
        ctx.claimed?.messaging.add(site.id)
        emitMessaging(site, registrar, rule ? 'mq-registrar-rule' : 'mq-registrar', 'consumes', [pick], handlerRes)
      } else if (!handlerRes.ambiguous) {
        addUnresolved({
          kind: 'consumer_registration',
          file,
          line: site.line || 0,
          expression: site.text,
          detail: '疑似订阅注册调用（未命中已知 MQ 适配器）；可用 annotations.json rules[subscriptionRegistrar] 标注注册函数',
          candidates: recv?.typeName ? [{ name: `${recv.typeName}.${site.field}`, reason: recv.importSource || '' }] : [],
        })
      }
    }
  }

  for (const [topic, ops] of topicOps.entries()) {
    addResource({ id: 'topic:' + topic, kind: 'topic', name: topic, service, operations: [...ops], evidence: [] })
  }
}
