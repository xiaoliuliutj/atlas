/**
 * 数据访问适配器：GORM（按类型来源 gorm.io/gorm 匹配，不看方法名/变量名猜）
 */
const READ = new Set([
  'Find', 'First', 'Take', 'Last', 'Scan', 'ScanRows', 'Count', 'Pluck', 'Row', 'Rows',
  'FirstOrCreate', 'FirstOrInit', 'FindInBatches',
])
const WRITE = new Set([
  'Create', 'CreateInBatches', 'Save', 'Update', 'Updates', 'UpdateColumn', 'UpdateColumns',
  'Delete', 'DeleteInBatches', 'Exec',
])
const CHAIN = new Set([
  ...READ, ...WRITE, 'Table', 'Model', 'Where', 'Or', 'Not', 'WithContext', 'Joins',
  'Preload', 'Select', 'Omit', 'Limit', 'Offset', 'Order', 'Group', 'Having', 'Raw', 'Unscoped',
  'Debug', 'Session', 'Transaction', 'Begin', 'Commit', 'Rollback', 'Attrs', 'Assign', 'Clauses',
  'Distinct', 'Scopes', 'Error', 'Association', 'SavePoint', 'RollbackTo',
])
// 仅用于把查询结果绑定到目标结构体的方法：目标类型不能当作表名来源
const RESULT_BIND_ONLY = new Set(['Scan', 'ScanRows', 'Row', 'Rows'])

export default {
  id: 'gorm',
  kind: 'dataaccess',
  opFields: { read: READ, write: WRITE },
  chainFields: CHAIN,

  matches(recv) {
    if (!recv) return false
    const imp = recv.importSource || recv.constructorCallee?.importSource || ''
    return /(^|\/)gorm\.io\/gorm(\/|$)/.test(imp) || imp === 'gorm.io/gorm' || /(^|\/)gorm\.io\/driver\//.test(imp)
  },

  classify(steps) {
    const fields = (steps || []).map((s) => s.field)
    if (fields.some((f) => WRITE.has(f))) return 'write'
    if (fields.some((f) => READ.has(f))) return 'read'
    return null
  },

  tableSpecFromStep(step, hctx) {
    if (step.field === 'Table' || step.field === 'Model') return hctx.tableSpecFromArg(step.args?.[0])
    return null
  },

  modelSpecFromStep(step, hctx) {
    const f = step.field
    if (!READ.has(f) && !WRITE.has(f)) return null
    // Scan/ScanRows/Row/Rows 只是把结果绑到目标结构体（常见于 Raw 原生 SQL 的结果接收），
    // 目标类型名不代表表（如 SkuStock 只是某张表的局部投影）——表名来自 Model/Table/Raw，不能由它派生
    if (RESULT_BIND_ONLY.has(f)) return null
    for (const arg of step.args || []) {
      const spec = hctx.modelSpecFromArg(arg)
      if (spec) return spec
    }
    return null
  },

  rawSqlArgs(steps) {
    const out = []
    for (const step of steps || []) {
      if (step.field === 'Raw' || step.field === 'Exec') {
        const a = step.args?.[0]
        if (a && (a.kind === 'string' || (a.parts || []).some((p) => p.kind === 'literal'))) out.push(a)
      }
    }
    return out
  },

  chainResultType(step, recv) {
    if (!step || !recv) return null
    if (CHAIN.has(step.field)) return recv
    return null
  },
}
