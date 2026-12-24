/**
 * Go 适配器 · 适配器注册表
 *
 * 框架知识全部插件化：adapters/<类别>/*.mjs 每个文件导出 default（对象或数组）。
 * 新增 ORM / 路由库 / MQ / 调度框架：只加一个文件，不改核心分析器。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CATEGORIES = ['dataaccess', 'route', 'messaging', 'entry']

async function loadCategory(category, registry) {
  const dir = path.join(__dirname, category)
  let files = []
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs')).sort()
  } catch {
    return
  }
  for (const file of files) {
    const mod = await import(pathToFileURL(path.join(dir, file)).href)
    const list = Array.isArray(mod.default) ? mod.default : [mod.default]
    for (const adapter of list) {
      if (!adapter || !adapter.id) continue
      registry[category].push(adapter)
    }
  }
}

export async function loadAdapters() {
  const registry = { dataaccess: [], route: [], messaging: [], entry: [] }
  for (const category of CATEGORIES) await loadCategory(category, registry)
  return registry
}
