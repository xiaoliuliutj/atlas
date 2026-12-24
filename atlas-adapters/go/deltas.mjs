/**
 * Go 适配器 · 项目差异脚本
 *
 * AI 层首次读取时产出 `.atlas/adapters/*.mjs`：约定表达不了的转换。每个文件默认导出一个钩子对象，
 * 只做"归一化"——把项目写法转成约定和内置插件认识的事实，不做抽取。
 *
 *   export default {
 *     apiVersion: 1,
 *     id: 'project-deltas',
 *     rootType(site, api) { ... },        // 链根类型：返回 { typeName, importSource }、raw 类型字符串或 null
 *     unwrapHandler(arg, api) { ... },    // handler 拆包：返回真正的 handler 参数
 *     modelTableName(spec, api) { ... },  // 模型 → 表名：返回字符串或 null
 *   }
 *
 * 脚本不能 import。执行环境是只读沙箱：没有文件、网络、进程接口；每次钩子调用有超时。
 * 沙箱防的是写错，不是恶意代码——脚本要像其他代码一样经人审核后提交。
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

export const DELTAS_DIR = '.atlas/adapters'
const HOOK_TIMEOUT_MS = 200
const COMPILE_TIMEOUT_MS = 1000
const SAFE_GLOBALS = { JSON, Math, String, Number, Boolean, Array, Object, Map, Set, RegExp, Date }

function compile(source, file) {
  const code = source
    .replace(/^\s*export\s+default\s+/m, 'globalThis.__delta = ')
    .replace(/^\s*module\.exports\s*=\s*/m, 'globalThis.__delta = ')
  const context = vm.createContext({ ...SAFE_GLOBALS, __delta: null })
  new vm.Script(code, { filename: file }).runInContext(context, { timeout: COMPILE_TIMEOUT_MS })
  const delta = context.__delta
  if (!delta || typeof delta !== 'object') throw new Error('脚本没有默认导出对象（需要 export default { ... }）')
  return { context, delta }
}

/** 读取 `.atlas/adapters/*.mjs`；编译失败的脚本给告警，不阻断扫描 */
export function loadDeltaScripts(projectRoot) {
  const dir = path.join(projectRoot, DELTAS_DIR)
  const scripts = []
  const warnings = []
  let files = []
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort()
  } catch {
    return { scripts, warnings }
  }
  for (const name of files) {
    const file = path.join(dir, name)
    try {
      const entry = compile(fs.readFileSync(file, 'utf8'), file)
      scripts.push({ id: String(entry.delta.id || name.replace(/\.mjs$/, '')), file: `${DELTAS_DIR}/${name}`, entry })
    } catch (e) {
      warnings.push(`${DELTAS_DIR}/${name}: ${e?.message || e}`)
    }
  }
  return { scripts, warnings }
}

/**
 * 钩子按脚本文件顺序执行，第一个返回非空值的胜出。
 * @param scripts loadDeltaScripts 的结果
 * @param options {{coverage?: object, onError?: (script, hook, error) => void}}
 */
export function createDeltaRunner(scripts, options = {}) {
  const coverage = options.coverage || null
  const onError = options.onError || null

  const run = (hook, key, ...args) => {
    for (const script of scripts) {
      if (typeof script.entry.delta[hook] !== 'function') continue
      script.entry.context.__args = args
      try {
        const value = vm.runInContext(`__delta.${hook}(...__args)`, script.entry.context, { timeout: HOOK_TIMEOUT_MS })
        if (value === undefined || value === null) continue
        coverage?.bump('script', script.id, key)
        return { script, value }
      } catch (e) {
        onError?.(script, hook, e)
      }
    }
    return null
  }

  return {
    ids: scripts.map((s) => s.id),
    rootType(site, api) {
      return run('rootType', site ? `${site.file}:${site.line}` : undefined, site, api)
    },
    unwrapHandler(arg, api) {
      return run('unwrapHandler', arg?.text, arg, api)
    },
    modelTableName(spec, api) {
      return run('modelTableName', `${spec?.file}|${spec?.typeName}`, spec, api)
    },
  }
}
