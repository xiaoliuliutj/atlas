/**
 * 路由适配器：net/http + 通用路由形状兜底
 *
 * 只做结构判定（HTTP 动词/方法签名 + 路径形态 + 路由/分组接收者），
 * 作为 fallback 适配器处理自定义 mux（如 Handle(method, path, handler)）与未登记的路由封装。
 */
const HTTP = new Map([
  ['GET', 'GET'], ['Get', 'GET'], ['POST', 'POST'], ['Post', 'POST'], ['PUT', 'PUT'], ['Put', 'PUT'],
  ['DELETE', 'DELETE'], ['Delete', 'DELETE'], ['PATCH', 'PATCH'], ['Patch', 'PATCH'],
  ['OPTIONS', 'OPTIONS'], ['Options', 'OPTIONS'], ['HEAD', 'HEAD'], ['Head', 'HEAD'],
  ['ANY', 'ANY'], ['Any', 'ANY'],
])
const ROUTER_NAME_RE = /^(r|h|g|mux|router|routers|engine|group|groups|server|app|api|v\d+)$/i
const ROUTER_NAME_SUBSTR_RE = /(router|group|engine|mux|hertz)/i

const isRouterLikeText = (txt) => {
  const s = String(txt || '').trim()
  if (!s) return false
  if (ROUTER_NAME_RE.test(s)) return true
  const base = s.replace(/^.*\./, '')
  return ROUTER_NAME_SUBSTR_RE.test(base) || ROUTER_NAME_SUBSTR_RE.test(s)
}

const pathLikeText = (s) => !!s && !/\s/.test(s) && (s.startsWith('/') || /^[A-Za-z0-9_\-.$\{\}:*]+(\/[A-Za-z0-9_\-.$\{\}:*]+)*$/.test(s))

export default {
  id: 'nethttp-generic',
  kind: 'route',
  fallback: true,
  relativePathAllowed: false,
  isRouterLikeText,

  matches(recv) {
    if (!recv) return false
    const imp = recv.importSource || recv.constructorCallee?.importSource || ''
    return imp === 'net/http' || /^net\/http$/.test(imp) || recv.typeName === 'ServeMux'
  },

  groupStep(step) {
    if (step.field === 'Group' || step.field === 'Route' || step.field === 'Subrouter') {
      return { prefixArg: step.args?.[0] || null }
    }
    return null
  },

  routeStep(step, hctx) {
    const f = step.field
    const args = step.args || []
    const vals = args.map((a) => hctx.stringValue(a))
    const pathOk = (a) => {
      if (!a) return false
      const text = hctx.pathText(a)
      if (text) return pathLikeText(text)
      // 含 unresolved 引用的路径模板：只要字面量部分像路径即可（前缀由解析器补）
      if ((a.parts || []).some((p) => p.kind === 'literal' && pathLikeText(p.value))) return true
      return (a.parts || []).some((p) => p.kind === 'ref')
    }
    const routed = (a) => {
      if (!pathOk(a)) return false
      const text = hctx.pathText(a) || ''
      if (text.startsWith('/')) return true
      return hctx.receiverRouterLike || hctx.adapterMatched || !!hctx.groupVar
    }
    if (HTTP.has(f) && routed(args[0])) {
      return { method: HTTP.get(f), pathArg: args[0], handlerArg: args[args.length - 1] }
    }
    if (f === 'Handle' && args.length >= 2 && HTTP.has(String(vals[0] || '')) && routed(args[1])) {
      return { method: HTTP.get(String(vals[0])), pathArg: args[1], handlerArg: args[args.length - 1] }
    }
    if (f === 'HandleFunc' && routed(args[0])) {
      return { method: 'ANY', pathArg: args[0], handlerArg: args[args.length - 1] }
    }
    if (f === 'Method' && args.length >= 2 && HTTP.has(String(vals[0] || '')) && routed(args[1])) {
      return { method: HTTP.get(String(vals[0])), pathArg: args[1], handlerArg: args[args.length - 1] }
    }
    if (f === 'AddRoute' && args.length >= 2 && HTTP.has(String(vals[0] || '')) && routed(args[1])) {
      return { method: HTTP.get(String(vals[0])), pathArg: args[1], handlerArg: args[args.length - 1] }
    }
    if (f === 'Handle' && args.length === 1 && routed(args[0])) {
      return { method: 'ANY', pathArg: args[0], handlerArg: null }
    }
    return null
  },
}
