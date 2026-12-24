/**
 * 候选聚类：没被任何约定 / 插件 / 差异脚本认领、但形状像"注册"或"数据访问"的调用点，
 * 按形状归并成候选（数量 + 样本）写进 unresolved，交给 AI 层写约定、脚本或适配器插件。
 *
 * 候选是"看得见的未知"，不是错误：每个候选对应一种可以补约定的写法。
 */
const DB_OPS = new Set([
  'Get', 'Find', 'First', 'Take', 'Last', 'Scan', 'Count', 'Pluck', 'Row', 'Rows',
  'Insert', 'InsertOne', 'Update', 'Updates', 'Delete', 'Exec', 'Query', 'Queryx', 'QueryRow',
  'Iterate', 'Save', 'Create', 'Select', 'Table', 'Model', 'Where',
])
const TERMINAL_DB_OPS = new Set(['Get', 'Find', 'Insert', 'InsertOne', 'Update', 'Updates', 'Delete', 'Exec', 'Query', 'Queryx', 'QueryRow', 'Iterate', 'Save', 'Create', 'Count', 'Scan'])
const REG_FIELD_RE = /^(AddFunc|AddJob|Schedule|Every|Cron|Do|Register\w*|Subscribe\w*|Consume\w*|Listen|Watch|OnMessage|HandleMessage|AddListener|AddConsumer|AddHandler|Mount|On)$/
const CALLABLE_KINDS = new Set(['func_literal', 'identifier', 'selector', 'unary', 'call'])
const WEB_PACKAGE_RE = /(gin-gonic\/gin|labstack\/echo|gofiber\/fiber|go-chi\/chi|valyala\/fasthttp)$/

function hasCallableArg(site) {
  for (const a of site.args || []) {
    if (!a) continue
    if (CALLABLE_KINDS.has(a.kind)) return true
    if (a.kind === 'identifier' && a.initArg?.keyed && Object.keys(a.initArg.keyed).length) return true
  }
  return false
}

export function analyzeCandidates(ctx) {
  const { results, index, resolver, claimed, addUnresolved } = ctx
  const clusters = new Map()

  const add = (shape, key, site) => {
    if (!clusters.has(key)) clusters.set(key, { shape, key, count: 0, samples: [] })
    const c = clusters.get(key)
    c.count += 1
    if (c.samples.length < 3) c.samples.push({ file: site.file, line: site.line || 0, expression: (site.text || '').slice(0, 160) })
  }

  for (const r of results) {
    for (const site of r.callSites || []) {
      if (site.kind !== 'method' && site.kind !== 'package') continue
      if (!site.file || !site.chain?.length || !site.id) continue
      if (claimed.routes.has(site.id) || claimed.dataaccess.has(site.id) || claimed.messaging.has(site.id)
        || claimed.entries.has(site.id) || claimed.externals.has(site.id)) continue

      const fields = site.chain.map((s) => s.field)
      const dbFields = [...new Set(fields.filter((f) => DB_OPS.has(f)))].sort()
      if (dbFields.length) {
        // 只看接收者上的方法链；包级函数调用（services.Query()）是项目自己的函数，不是数据访问
        if (site.kind !== 'method') continue
        // Web 框架的上下文（c.Get / c.Query）不是数据访问
        const recv = resolver.receiverTypeOf(site, site.file)
        if (WEB_PACKAGE_RE.test(String(recv?.importSource || ''))) continue
        if (!fields.some((f) => TERMINAL_DB_OPS.has(f)) && dbFields.length < 2) continue
        add('data_access', `data_access|${dbFields.join('+')}`, site)
        continue
      }
      if (REG_FIELD_RE.test(site.field || '') && hasCallableArg(site)) {
        add('registration', `registration|${site.field}`, site)
      }
    }
  }

  for (const c of clusters.values()) {
    const first = c.samples[0]
    addUnresolved({
      kind: 'candidate',
      shape: c.shape,
      file: first.file,
      line: first.line,
      expression: c.key,
      count: c.count,
      samples: c.samples,
      detail: `未认领的${c.shape === 'data_access' ? '数据访问' : '注册'}形状 ${c.count} 处；可用约定 / 差异脚本 / 适配器插件认领`,
    })
  }
}
