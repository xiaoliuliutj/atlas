/**
 * 路由适配器：echo
 */
const HTTP = {
  GET: 'GET', POST: 'POST', PUT: 'PUT', DELETE: 'DELETE', PATCH: 'PATCH', OPTIONS: 'OPTIONS', HEAD: 'HEAD',
  TRACE: 'TRACE', CONNECT: 'CONNECT', Any: 'ANY',
}
const ROUTER_TYPES = new Set(['Echo', 'Group', 'Router', 'Route'])

export default {
  id: 'echo',
  kind: 'route',
  relativePathAllowed: true,
  imports: [/labstack\/echo/],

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
    if (callee.field === 'New') return { typeName: 'Echo', importSource: imp }
    return null
  },

  groupStep(step) {
    if (step.field === 'Group') return { prefixArg: step.args?.[0] || null }
    return null
  },

  routeStep(step, hctx) {
    const f = step.field
    if (HTTP[f]) return { method: HTTP[f], pathArg: step.args?.[0] || null, handlerArg: step.args?.[step.args.length - 1] || null }
    if (f === 'Add') {
      const verb = hctx.stringValue(step.args?.[0])
      if (verb && /^[A-Za-z]+$/.test(verb)) {
        return { method: verb.toUpperCase(), pathArg: step.args?.[1] || null, handlerArg: step.args?.[step.args.length - 1] || null }
      }
    }
    return null
  },
}
