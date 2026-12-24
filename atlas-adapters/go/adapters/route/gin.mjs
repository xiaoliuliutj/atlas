/**
 * 路由适配器：gin / hertz（同源 API：Group + HTTP 动词 + 相对路径）
 */
const HTTP = {
  GET: 'GET', POST: 'POST', PUT: 'PUT', DELETE: 'DELETE', PATCH: 'PATCH', OPTIONS: 'OPTIONS', HEAD: 'HEAD',
  Any: 'ANY',
}
const ROUTER_TYPES = new Set(['Engine', 'RouterGroup', 'IRouter', 'IRoutes', 'H', 'Router', 'IRouterGroup'])

export default {
  id: 'gin-hertz',
  kind: 'route',
  relativePathAllowed: true,
  imports: [/gin-gonic\/gin/, /cloudwego\/hertz/],

  matches(recv) {
    if (!recv) return false
    const imp = recv.importSource || recv.constructorCallee?.importSource || ''
    if (!this.imports.some((re) => re.test(imp))) return false
    if (recv.typeName) return ROUTER_TYPES.has(recv.typeName)
    return true
  },

  constructorType(callee) {
    if (!callee) return null
    const imp = callee.importSource || ''
    if (!this.imports.some((re) => re.test(imp))) return null
    if (['New', 'Default', 'NewRouter', 'NewServer'].includes(callee.field)) {
      return { typeName: 'Engine', importSource: imp }
    }
    return null
  },

  groupStep(step) {
    if (step.field === 'Group') return { prefixArg: step.args?.[0] || null }
    return null
  },

  routeStep(step, hctx) {
    const f = step.field
    if (HTTP[f]) return { method: HTTP[f], pathArg: step.args?.[0] || null, handlerArg: step.args?.[step.args.length - 1] || null }
    if (f === 'Handle') {
      const verb = hctx.stringValue(step.args?.[0])
      if (verb && HTTP[verb]) {
        return { method: HTTP[verb], pathArg: step.args?.[1] || null, handlerArg: step.args?.[step.args.length - 1] || null }
      }
    }
    return null
  },
}
