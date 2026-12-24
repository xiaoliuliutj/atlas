/**
 * 侦察：调用点按"被调符号 + 参数形状"聚类，每类给数量（按 file:line 去重的调用点）、3 个样本和调用点明细。
 * 只在 ATLAS_RECON=1 时由 atlas-go.mjs 输出（scan 的输出不含 recon 行），供 atlas recon 写 .atlas/recon.json。
 *
 * 聚类覆盖 method / package 两类调用点：适配器的约定和插件都是按这两类认领的；
 * 同包函数调用（func）没有接收者和包装可对照，不进聚类。
 *
 * 调用点明细（lines：文件 → 行号）让 learn 能按约定认领的聚类做去重合计：
 * 一条链上的中间步骤（Table / Where / Find）在同一行各进一个聚类，合计时只算一个调用点。
 */
const MAX_SAMPLES = 3

function shapeOf(arg) {
  if (!arg) return '?'
  switch (arg.kind) {
    case 'string': return 'string'
    case 'func_literal': return 'func'
    case 'identifier': return 'ident'
    case 'selector': return 'sel'
    case 'composite': return 'lit'
    case 'call': {
      const field = arg.callee?.field || arg.callee?.name
      return field ? `call:${field}` : 'call'
    }
    case 'unary': return `&${shapeOf(arg.operand)}`
    default: return 'other'
  }
}

export function analyzeRecon(ctx) {
  const { results, resolver, index } = ctx
  const clusters = new Map()

  for (const r of results) {
    for (const site of r.callSites || []) {
      if (site.kind !== 'method' && site.kind !== 'package') continue
      if (!site.file || !site.chain?.length || !site.field) continue

      // 接收者类型：数据访问分析器认领过的调用点沿用它解析出的类型（含链式变量传播），其余用静态解析；
      // 包级调用点给的是被调函数声明的返回类型
      const recv = ctx.resolvedReceivers?.get(site.id) || resolver.receiverTypeOf(site, site.file) || {}
      const receiver = { typeName: recv.typeName || '', importSource: recv.importSource || '' }
      let importSource = ''
      let symbol
      if (site.kind === 'package') {
        importSource = site.callee?.importSource || site.root?.importSource || ''
        symbol = `${importSource || '?'}.${site.field}`
      } else {
        importSource = receiver.importSource
        symbol = `${importSource ? `${importSource}.` : ''}${receiver.typeName || '?'}.${site.field}`
      }
      // 被调方法能否解析到项目实体（与路由分析器判定挂载调用点同一口径）
      const calleeResolved = site.kind === 'method'
        && resolver.resolveMethod(recv, site.field, { file: site.file, dir: index.files.get(site.file)?.dir || '.' }).status === 'resolved'
      const argShape = (site.args || []).map(shapeOf).join(',')
      const key = `${symbol}(${argShape})`

      let c = clusters.get(key)
      if (!c) {
        c = { key, kind: site.kind, symbol, receiver, field: site.field, importSource, argShape, calleeResolved, count: 0, samples: [], lines: new Map() }
        clusters.set(key, c)
      }
      const line = site.line || 0
      if (!c.lines.has(site.file)) c.lines.set(site.file, new Set())
      const fileLines = c.lines.get(site.file)
      if (fileLines.has(line)) continue
      fileLines.add(line)
      c.count += 1
      if (c.samples.length < MAX_SAMPLES) {
        c.samples.push({ file: site.file, line, expression: (site.text || '').slice(0, 160) })
      }
    }
  }

  return [...clusters.values()]
    .map(({ lines, ...c }) => ({
      ...c,
      lines: Object.fromEntries([...lines.keys()].sort().map((f) => [f, [...lines.get(f)].sort((a, b) => a - b)])),
    }))
    .sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}
