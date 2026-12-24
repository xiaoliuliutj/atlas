/**
 * 消息适配器：通用订阅/注册调用（自研 MQ 注册框架、接口方法、AI 规则标注的注册函数）
 *
 * - 调用形状：带 topic 类参数 + 可调用参数（闭包 / 函数 / 方法值）的注册/订阅类方法
 * - 名称线索明确的（receiver 类型/包含 mq/consumer/broker/topic 或方法名含 subscribe/consume/listen）
 *   直接作为消费入口；否则只产出 unresolved(consumer_registration) 候选，等待 AI 规则 / 人工确认
 * - AI 规则：annotations.json 的 rules[{kind:"subscriptionRegistrar", symbol, config}]
 */
const FIELD_RE = /(^|_)(consume|subscribe|listen|register|watch|onmessage|handle_?message|addlistener|addconsumer)/i
const FIELD_STRICT_RE = /(consume|subscribe|listen)/i
const HINT_RE = /(mq|queue|topic|consumer|subscriber|broker|eventbus|event_bus|rocket|kafka|pulsar|amqp|rabbit)/i

export default {
  id: 'mq-registrar',
  kind: 'messaging',
  isFallback: true,
  fieldRe: FIELD_RE,
  strictRe: FIELD_STRICT_RE,

  fieldMatches(field) {
    return !!field && FIELD_RE.test(field)
  },

  hasMessagingHint(field, recv) {
    if (FIELD_STRICT_RE.test(field || '')) return true
    const typeName = recv?.typeName || ''
    const importSource = recv?.importSource || ''
    return HINT_RE.test(typeName) || HINT_RE.test(importSource.split('/').pop() || '')
  },

  /**
   * 匹配 AI 规则（annotation rules）
   * rules: [{kind:'subscriptionRegistrar', symbol, config}]
   * symbols: 可匹配 callee 实体 id / "Type.Method" / "importPath.field" / 裸方法名
   */
  matchRule(rules, site, recv, resolvedCalleeId) {
    for (const rule of rules || []) {
      if (!rule || (rule.kind !== 'subscriptionRegistrar' && rule.kind !== 'mqRegistrar')) continue
      const sym = String(rule.symbol || '').trim()
      if (!sym) continue
      const field = site.field || ''
      const typeName = recv?.typeName || ''
      const importSource = recv?.importSource || ''
      const candidates = new Set()
      if (resolvedCalleeId) candidates.add(resolvedCalleeId)
      if (typeName && field) candidates.add(`${typeName}.${field}`)
      if (importSource && field) candidates.add(`${importSource}.${field}`)
      if (field) candidates.add(field)
      if (candidates.has(sym)) return rule
      // 规则配置按接收者类型 + 方法名匹配
      const cfg = rule.config || {}
      if (cfg.method === field && (!cfg.receiverType || typeName === cfg.receiverType) && (!cfg.importPath || importSource === cfg.importPath)) return rule
    }
    return null
  },
}
