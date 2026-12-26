/**
 * Go 适配器 · 表名命名策略派生（derived）
 *
 * 模型没有 TableName()、没有显式 Table("...") 时，按 ORM 的命名策略把结构体类型名转成表名：
 *   - xorm：默认 SnakeMapper / GonicMapper → snake_case 单数；项目可 SetMapper(NewPrefixMapper(..., "t_")) 加前缀
 *   - gorm：默认 schema.NamingStrategy → snake_case + 复数（UserInfo → user_infos）；
 *           gorm.Config{NamingStrategy: schema.NamingStrategy{TablePrefix, SingularTable}} 会改前缀与单复数
 * 派生结果只给中低置信度（derived），不跟字面 SQL / 显式表名同权。
 */

const GONIC_INITIALISMS = [
  'API', 'ASCII', 'CPU', 'CSS', 'DNS', 'EOF', 'GUID', 'HTML', 'HTTP', 'HTTPS', 'ID', 'IP', 'JSON',
  'LHS', 'QPS', 'RAM', 'RHS', 'RPC', 'SLA', 'SMTP', 'SSH', 'TLS', 'TTL', 'UID', 'UI', 'UUID', 'URI',
  'URL', 'UTF8', 'VM', 'XML', 'XSRF', 'XSS', 'GPG', 'LFS', 'OAuth',
]

/** 结构体名 → snake_case（缩写词按词保留：HTTPServer → http_server，UserID → user_id，GPGKey → gpg_key） */
export function toSnake(name) {
  const s = String(name || '').trim()
  if (!s) return ''
  let out = s
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')   // HTTPServer → HTTP_Server
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')      // userID → user_ID
    .replace(/([A-Za-z])([0-9])/g, '$1$2')       // OAuth2 保持连写（同 gorm/xorm 的处理）
  out = out.replace(/_+/g, '_').replace(/^_|_$/g, '').toLowerCase()
  // 常见缩写合并：e.g. "user_i_d" 这类由逐字母大写产生的碎片（已由上方规则避免，这里兜底）
  for (const ini of GONIC_INITIALISMS) {
    const lower = ini.toLowerCase()
    if (lower.length > 1 && out.includes(`_${lower.split('').join('_')}`)) {
      out = out.replace(new RegExp(`_${lower.split('').join('_')}(?=_|$)`), `_${lower}`)
    }
  }
  return out
}

/** 粗略英文复数化（对齐 gorm 默认 inflection 行为：s/x/z/ch/sh +es、辅音+y → ies、其余 +s） */
export function pluralize(word) {
  const w = String(word || '')
  if (!w) return w
  if (/(s|x|z|ch|sh)$/i.test(w)) return w + 'es'
  if (/[bcdfghjklmnpqrstvwxz]y$/i.test(w)) return w.slice(0, -1) + 'ies'
  return w + 's'
}

/** 对 snake_case 复合名的最后一段做复数 */
function pluralizeSnake(name) {
  const i = name.lastIndexOf('_')
  if (i < 0) return pluralize(name)
  return name.slice(0, i + 1) + pluralize(name.slice(i + 1))
}

/**
 * 从全项目源码文本里探测命名策略配置（只读代码里的显式配置，读不到用默认值）。
 * @param {Iterable<string>} sources 项目内所有 .go 源文件文本
 * @returns {{xorm: {style: string, prefix: string}, gorm: {tablePrefix: string, singularTable: boolean}}}
 */
export function detectNamingConfig(sources) {
  const cfg = {
    xorm: { style: 'snake', prefix: '' },
    gorm: { tablePrefix: '', singularTable: false },
  }
  let text = ''
  for (const src of sources || []) text += '\n' + String(src || '')

  if (/names\.GonicMapper/.test(text)) cfg.xorm.style = 'gonic'
  const xormPrefix = /NewPrefixMapper\s*\(\s*names\.\w+Mapper\s*\{\s*\}\s*,\s*"([^"]+)"/.exec(text)
    || /NewPrefixMapper\s*\(\s*names\.\w+\s*,\s*"([^"]+)"/.exec(text)
  if (xormPrefix) cfg.xorm.prefix = xormPrefix[1]

  const nsRe = /schema\.NamingStrategy\s*\{([\s\S]{0,300}?)\}/g
  let m
  while ((m = nsRe.exec(text)) !== null) {
    const body = m[1] || ''
    const tp = /TablePrefix\s*:\s*"([^"]*)"/.exec(body)
    if (tp) cfg.gorm.tablePrefix = tp[1]
    if (/SingularTable\s*:\s*true/.test(body)) cfg.gorm.singularTable = true
  }
  return cfg
}

/**
 * 模型类型名 → 表名（derived）。
 * @param {{adapterId: string, typeName: string, naming?: object}} args
 * @returns {string|null}
 */
export function deriveTableName({ adapterId, typeName, naming }) {
  const raw = String(typeName || '').trim()
  // 泛型占位 / 明显不是模型名（单个字母、小写开头）不接受派生
  if (!raw || raw.length < 2 || !/^[A-Za-z_]\w*$/.test(raw)) return null
  if (!/^[A-Z]/.test(raw)) return null
  let base = toSnake(raw)
  if (!base) return null
  if (adapterId === 'gorm') {
    const g = naming?.gorm || {}
    if (!g.singularTable) base = pluralizeSnake(base)
    if (g.tablePrefix) base = g.tablePrefix + base
    return base
  }
  if (adapterId === 'xorm') {
    const x = naming?.xorm || {}
    if (x.prefix) base = x.prefix + base
    return base
  }
  return null
}
