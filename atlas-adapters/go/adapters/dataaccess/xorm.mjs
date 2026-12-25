/**
 * 数据访问适配器：xorm（按类型来源 xorm.io/xorm 匹配；xorm 方法集只存在于本适配器）
 */
const READ = new Set([
  'Get', 'Find', 'Scan', 'Count', 'Exist', 'Iterate', 'Rows', 'Query', 'QueryString',
  'QueryInterface', 'QuerySlice', 'QueryMap', 'QueryRow', 'GetOne', 'FindOne', 'Decr', 'Incr',
])
const WRITE = new Set([
  'Insert', 'InsertOne', 'InsertMulti', 'Update', 'UpdateOne', 'UpdateAll', 'Delete', 'DeleteOne',
  'DeleteAll', 'Exec', 'ExecOne', 'SQLExec', 'Sync', 'Sync2',
])
const CHAIN = new Set([
  ...READ, ...WRITE, 'Table', 'Where', 'And', 'Or', 'In', 'NotIn', 'ID', 'Limit', 'Offset', 'Order',
  'Join', 'Alias', 'Select', 'Cols', 'AllCols', 'MustCols', 'UseBool', 'NoAutoCondition', 'ForUpdate',
  'Asc', 'Desc', 'GroupBy', 'Having', 'SQL', 'Unscoped', 'Omit', 'NULL', 'NotNull', 'Expr', 'Cond',
  'NewSession', 'Close', 'Ping', 'Begin', 'Commit', 'Rollback', 'Transaction', 'Sync',
])

export default {
  id: 'xorm',
  kind: 'dataaccess',
  opFields: { read: READ, write: WRITE },
  chainFields: CHAIN,

  matches(recv) {
    if (!recv) return false
    const imp = recv.importSource || recv.constructorCallee?.importSource || ''
    if (/(^|\/)xorm\.io\/xorm(\/|$)/.test(imp) || /(^|\/)go-xorm\/xorm(\/|$)/.test(imp)) return true
    // 项目自研的 xorm 包装：接口/结构体内嵌或方法签名引用 xorm 类型（如 Gitea 的 db.Engine）
    const defs = recv.defs || []
    return defs.some((d) => {
      const ti = d.transitiveImports
      if (!ti) return false
      const list = Array.isArray(ti) ? ti : [...ti]
      return list.some((src) => /(^|\/)xorm\.io\/xorm(\/|$)/.test(src))
    })
  },

  classify(steps) {
    const fields = (steps || []).map((s) => s.field)
    if (fields.some((f) => WRITE.has(f))) return 'write'
    if (fields.some((f) => READ.has(f))) return 'read'
    return null
  },

  tableSpecFromStep(step, hctx) {
    if (step.field === 'Table') return hctx.tableSpecFromArg(step.args?.[0])
    return null
  },

  modelSpecFromStep(step, hctx) {
    const f = step.field
    if (!READ.has(f) && !WRITE.has(f)) return null
    for (const arg of step.args || []) {
      const spec = hctx.modelSpecFromArg(arg)
      if (spec) return spec
    }
    return null
  },

  rawSqlArgs(steps) {
    const out = []
    for (const step of steps || []) {
      if (['SQL', 'Query', 'QueryString', 'QuerySlice', 'QueryInterface', 'Exec', 'ExecOne'].includes(step.field)) {
        const a = step.args?.[0]
        if (a && (a.kind === 'string' || (a.parts || []).some((p) => p.kind === 'literal'))) out.push(a)
      }
    }
    return out
  },

  chainResultType(step, recv) {
    if (!step || !recv) return null
    if (step.field === 'NewSession') {
      return { ...recv, typeName: 'Session', raw: '*xorm.Session', defs: [] }
    }
    if (CHAIN.has(step.field)) return recv
    return null
  },
}
