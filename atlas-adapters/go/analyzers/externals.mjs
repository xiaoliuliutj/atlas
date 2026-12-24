/**
 * 外部调用分析器：出站 HTTP 调用 → external_service 组件（远程依赖）。
 *
 * 两种可静态识别的形态：
 *   1) 参数里有 http(s)://host 字面量 → 按 host 归并；
 *   2) 链上有 HTTP 客户端的设置方法（resty 的 SetContext / SetHeader / SetBody…）且末方法是
 *      Post / Get / Put / Delete / Patch，参数是路径字面量 → 按方法 + 路径归并（host 在配置里）。
 * 组件挂在发起调用的函数上，业务流里和 db / mq 一样折叠显示。
 */
export const CLIENT_SETUP_FIELDS = new Set([
  'SetContext', 'SetHeader', 'SetHeaders', 'SetBody', 'SetResult', 'SetError', 'SetQueryParam', 'SetQueryParams',
  'SetPathParam', 'SetPathParams', 'SetFormData', 'SetAuthToken', 'SetBasicAuth', 'SetRetryCount', 'SetTimeout', 'SetDebug',
])
export const HTTP_METHOD_FIELDS = new Set(['Post', 'Get', 'Put', 'Delete', 'Patch', 'Send', 'Do'])
const URL_RE = /^https?:\/\/([^/\s"']+)/

function stringArgs(site) {
  const out = []
  for (const step of site.chain || []) {
    for (const a of step.args || []) if (a?.kind === 'string' && a.value) out.push(a.value)
  }
  return out
}

export function analyzeExternals(ctx) {
  const { results, service, hash8, addComponent, claimed } = ctx
  const seen = new Set()

  for (const r of results) {
    for (const site of r.callSites || []) {
      if (site.kind !== 'method' && site.kind !== 'package') continue
      if (!site.file || !site.chain?.length || !site.id) continue
      const srcId = site.enclosingFunction ? 'go:' + site.enclosingFunction : null
      if (!srcId) continue

      let target = null
      let host = ''
      for (const v of stringArgs(site)) {
        const m = URL_RE.exec(v)
        if (m) {
          target = m[1]
          host = m[1]
          break
        }
      }
      if (!target) {
        const fields = site.chain.map((s) => s.field)
        const isClient = fields.some((f) => CLIENT_SETUP_FIELDS.has(f))
          || (site.root?.isPackage && /(^|\/)net\/http$/.test(site.root.importSource || '') && site.field === 'NewRequest')
        if (!isClient || !HTTP_METHOD_FIELDS.has(site.field)) continue
        const path = stringArgs(site).find((v) => v.startsWith('/'))
        if (!path) continue
        target = `${site.field.toUpperCase()} ${path}`
      }

      claimed.externals.add(site.id)
      const key = `${srcId}|${target}`
      if (seen.has(key)) continue
      seen.add(key)
      addComponent({
        id: 'go-ext-' + hash8(key),
        kind: 'external_service',
        framework: 'go',
        name: target,
        service,
        attributes: { protocol: 'http', direction: 'outbound', target, host, hostResolved: !!host },
        implRefs: [srcId],
        evidence: [{ file: site.file, line: site.line || 0, rule: 'go:external_service', detail: target }],
        location: `${site.file}:${site.line || 0}`,
        confidence: host ? 0.8 : 0.6,
      })
    }
  }
}
