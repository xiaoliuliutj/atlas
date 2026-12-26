/**
 * Go 适配器 · 索引层
 *
 * 从解析结果 + 模块图构建统一索引：包 / 符号 / 类型 / 常量 / 包级变量 / 方法集，
 * 以及 go.work / replace / extraRoots 指向的外部模块符号（常量），供解析器与分析器共用。
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseGoSource } from './parsers/go.mjs'

const SKIP_DIRS = new Set(['vendor', '.git', 'node_modules', '.atlas', 'testdata', 'kitex_gen'])

function stripComment(line) {
  const i = line.indexOf('//')
  return (i >= 0 ? line.slice(0, i) : line).trim()
}

function readModulePath(dir) {
  try {
    const text = fs.readFileSync(path.join(dir, 'go.mod'), 'utf8')
    const m = text.match(/^\s*module\s+(\S+)/m)
    return m ? m[1].replace(/^"|"$/g, '') : ''
  } catch {
    return ''
  }
}

function walkGoFiles(root, rel = '', out = []) {
  let entries
  try {
    entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true })
  } catch {
    return out
  }
  for (const ent of entries) {
    const relPath = rel ? `${rel}/${ent.name}` : ent.name
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue
      walkGoFiles(root, relPath, out)
    } else if (ent.isFile() && ent.name.endsWith('.go') && !ent.name.endsWith('_test.go')) {
      out.push(relPath)
    }
  }
  return out
}

function parseReplaceLines(text, baseDir, register) {
  const lines = String(text || '').split(/\r?\n/)
  let inBlock = false
  for (let raw of lines) {
    let line = stripComment(raw)
    if (!line) continue
    if (!inBlock && /^replace\s*\($/.test(line)) {
      inBlock = true
      continue
    }
    if (inBlock) {
      if (line === ')') {
        inBlock = false
        continue
      }
    } else if (line.startsWith('replace ')) {
      line = line.slice('replace '.length).trim()
    } else {
      continue
    }
    const m = /^(\S+)(?:\s+\S+)?\s*=>\s*(\S+)/.exec(line)
    if (!m) continue
    const oldPath = m[1].replace(/^"|"$/g, '')
    const target = m[2].replace(/^"|"$/g, '')
    if (!/^(\.|\/|[A-Za-z]:)/.test(target)) continue
    const abs = path.resolve(baseDir, target)
    const declared = readModulePath(abs) || oldPath
    register(oldPath, abs)
    if (declared !== oldPath) register(declared, abs)
  }
}

function parseUseLines(text, baseDir, register) {
  const lines = String(text || '').split(/\r?\n/)
  let inBlock = false
  for (const raw of lines) {
    let line = stripComment(raw)
    if (!line) continue
    if (!inBlock && /^use\s*\($/.test(line)) {
      inBlock = true
      continue
    }
    if (inBlock) {
      if (line === ')') {
        inBlock = false
        continue
      }
    } else if (line.startsWith('use ')) {
      line = line.slice('use '.length).trim()
    } else {
      continue
    }
    const target = line.replace(/^"|"$/g, '')
    const abs = path.resolve(baseDir, target)
    register(abs)
  }
}

/** 发现模块图：根 go.mod / go.work / replace / extraRoots */
export function discoverModules(projectRoot, extraRoots = []) {
  const root = path.resolve(projectRoot)
  const modules = []
  const seen = new Set()
  const add = (modulePath, rootAbs, external, projectPrefix = '') => {
    if (!modulePath || !rootAbs) return
    const abs = path.resolve(rootAbs)
    const key = `${modulePath}|${abs}`
    if (seen.has(key)) return
    seen.add(key)
    modules.push({ modulePath, rootAbs: abs, external: !!external, projectPrefix })
  }
  const rootMod = readModulePath(root)
  if (rootMod) {
    add(rootMod, root, false, '')
  } else {
    // 根目录没有 go.mod：按子目录发现模块（如 server/go.mod），支持 monorepo / 服务子目录布局
    const scan = (rel, depth) => {
      let entries = []
      try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }) } catch { return }
      for (const ent of entries) {
        if (!ent.isDirectory() || SKIP_DIRS.has(ent.name) || ent.name.startsWith('.')) continue
        const childRel = rel ? `${rel}/${ent.name}` : ent.name
        const mp = readModulePath(path.join(root, childRel))
        if (mp) { add(mp, path.join(root, childRel), false, childRel); continue }
        if (depth < 1) scan(childRel, depth + 1)
      }
    }
    scan('', 0)
  }

  const workFile = path.join(root, 'go.work')
  if (fs.existsSync(workFile)) {
    const text = fs.readFileSync(workFile, 'utf8')
    parseUseLines(text, root, (abs) => add(readModulePath(abs) || path.basename(abs), abs, true))
    parseReplaceLines(text, root, (mp, abs) => add(mp, abs, true))
  }
  const modFile = path.join(root, 'go.mod')
  if (fs.existsSync(modFile)) {
    parseReplaceLines(fs.readFileSync(modFile, 'utf8'), root, (mp, abs) => add(mp, abs, true))
  }
  for (const r of extraRoots || []) {
    if (!r) continue
    const abs = path.isAbsolute(r) ? r : path.resolve(root, r)
    const mp = readModulePath(abs)
    add(mp || path.basename(abs), abs, true)
  }
  return modules
}

/** import path → 模块与相对目录 */
export function moduleDirFor(importSource, modules) {
  let best = null
  const src = String(importSource || '')
  for (const m of modules || []) {
    if (src === m.modulePath || src.startsWith(m.modulePath + '/')) {
      if (!best || m.modulePath.length > best.modulePath.length) best = m
    }
  }
  if (!best) return null
  const relDir = src === best.modulePath ? '' : src.slice(best.modulePath.length + 1)
  return { module: best, relDir }
}

export function projectDirOfModule(module, relDir) {
  if (!module) return null
  if (module.external) return null
  const p = module.projectPrefix || ''
  if (!p) return relDir || '.'
  return relDir ? `${p}/${relDir}` : p
}

function importSourceFromRaw(raw, importsMap) {
  const m = /^\*?\s*(?:\[\])?\*?\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*$/.exec(String(raw || '').trim())
  if (!m) return ''
  const hit = importsMap.get(m[1])
  return hit ? hit.source : ''
}

function mergeConstMap(target, importPath, consts) {
  if (!target.has(importPath)) target.set(importPath, new Map())
  const m = target.get(importPath)
  for (const [name, value] of consts) if (!m.has(name)) m.set(name, value)
}

/**
 * @param {string} projectRoot
 * @param {Array} results  parseGoSource 的完整结果
 * @param {Array} entities 已转换的实体（id 带 go: 前缀）
 * @param {{extraRoots?: string[], externalConstants?: object}} options
 */
export function buildIndex(projectRoot, results, entities, options = {}) {
  const root = path.resolve(projectRoot)
  const modules = discoverModules(root, options.extraRoots || [])
  const internalModules = modules.filter((m) => !m.external).sort((a, b) => (b.projectPrefix || '').length - (a.projectPrefix || '').length)
  const rootModule = internalModules.find((m) => !(m.projectPrefix || '')) || null
  const rootModulePath = rootModule ? rootModule.modulePath : ''

  const files = new Map()
  const packages = new Map()
  const constsByDir = new Map()
  const constsByImportPath = new Map()
  const pkgVarsByDir = new Map()
  const typesByName = new Map()
  const functionsByDirName = new Map()
  const functionsByName = new Map()
  const methodsByTypeName = new Map()
  const methodsByDirTypeName = new Map()
  const methodsByName = new Map()
  const tableNameMethods = new Map()
  const entityIds = new Set((entities || []).map((e) => e.id))

  const pushTo = (map, key, val) => {
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(val)
  }

  const importPathOfDir = (dir) => {
    const d = dir === '.' ? '' : String(dir || '')
    for (const m of internalModules) {
      const p = m.projectPrefix || ''
      if (!p) return d ? `${m.modulePath}/${d}` : m.modulePath
      if (d === p) return m.modulePath
      if (d.startsWith(p + '/')) return `${m.modulePath}/${d.slice(p.length + 1)}`
    }
    if (!rootModulePath) return d ? d.replace(/\//g, '.') : ''
    return d ? `${rootModulePath}/${d}` : rootModulePath
  }

  // 1) 文件 / 包 / 导入 / 声明
  for (const r of results) {
    const imports = new Map()
    for (const imp of r.imports || []) {
      const src = imp.source || ''
      const names = imp.names || []
      for (const n of names) {
        if (n && n.local) imports.set(n.local, { source: src, imported: n.imported || n.local })
      }
    }
    const dir = r.packageDir || '.'
    files.set(r.relPath, { relPath: r.relPath, dir, packageName: r.packageName || '', imports, result: r })
    if (!packages.has(dir)) {
      packages.set(dir, { dir, name: r.packageName || '', importPath: importPathOfDir(dir), files: [] })
    }
    packages.get(dir).files.push(r.relPath)
    const importPath = importPathOfDir(dir)

    const dirConsts = new Map()
    for (const [name, value] of r.decls?.consts || []) dirConsts.set(name, value)
    if (dirConsts.size) {
      if (!constsByDir.has(dir)) constsByDir.set(dir, new Map())
      for (const [k, v] of dirConsts) constsByDir.get(dir).set(k, v)
      mergeConstMap(constsByImportPath, importPath, dirConsts)
    }

    const dirPkgVars = new Map()
    for (const [name, v] of r.decls?.pkgVars || []) {
      const raw = v.rawType || v.type || ''
      dirPkgVars.set(name, { type: v.type || '', rawType: raw, importSource: importSourceFromRaw(raw, imports), init: v.init || '', file: r.relPath })
    }
    if (dirPkgVars.size) {
      if (!pkgVarsByDir.has(dir)) pkgVarsByDir.set(dir, new Map())
      for (const [k, v] of dirPkgVars) pkgVarsByDir.get(dir).set(k, v)
    }

    // 类型定义 + 字段
    const typedFields = new Map()
    for (const [typeName, fmap] of r.decls?.fields || []) typedFields.set(typeName, fmap)
    for (const e of r.entities || []) {
      if (e.type !== 'class') continue
      const rawKind = e.attrs?.kind
      const kind = rawKind === 'interface' ? 'interface' : (rawKind === 'struct' ? 'struct' : 'type')
      const fields = new Map()
      const fmap = typedFields.get(e.name)
      if (fmap) {
        for (const [fname, fclean] of fmap) {
          if (fname.endsWith(':raw') || fname.endsWith(':embedded')) continue
          const raw = fmap.get(`${fname}:raw`) || fclean || ''
          fields.set(fname, { type: fclean || '', rawType: raw, importSource: importSourceFromRaw(raw, imports), embedded: fmap.get(`${fname}:embedded`) === '1' })
        }
      }
      const def = {
        name: e.name, dir, importPath, kind, fields,
        file: r.relPath, line: e.start_line || 1,
      }
      if (!typesByName.has(e.name)) typesByName.set(e.name, [])
      typesByName.get(e.name).push(def)
    }

    // 函数 / 方法 / TableName
    for (const e of r.entities || []) {
      if (e.type !== 'function') continue
      const id = 'go:' + e.id
      if (!entityIds.has(id)) continue
      const isMethod = e.attrs?.kind === 'method'
      if (isMethod) {
        const recv = String(e.attrs?.receiverType || e.attrs?.parentType || '').replace(/^\*/, '')
        if (recv) {
          pushTo(methodsByTypeName, `${recv}|${e.name}`, id)
          pushTo(methodsByDirTypeName, `${dir}|${recv}|${e.name}`, id)
          if (e.name === 'TableName') {
            if (!tableNameMethods.has(recv)) tableNameMethods.set(recv, [])
            tableNameMethods.get(recv).push({
              id, dir, file: r.relPath, value: e.attrs?.tableNameValue || '', ref: e.attrs?.tableNameRef || null, imports,
            })
          }
        }
        pushTo(methodsByName, e.name, id)
      } else {
        pushTo(functionsByDirName, `${dir}|${e.name}`, id)
        pushTo(functionsByName, e.name, id)
      }
    }
  }

  // 2) 外部模块（go.work / replace / extraRoots）：只收集常量，用于跨项目常量解析
  for (const m of modules) {
    if (!m.external) continue
    for (const rel of walkGoFiles(m.rootAbs)) {
      let r
      try {
        const source = fs.readFileSync(path.join(m.rootAbs, rel), 'utf8')
        r = parseGoSource({ relPath: rel, source, modulePath: m.modulePath, collectOnly: true })
      } catch {
        continue
      }
      const relDir = path.posix.dirname(rel)
      const importPath = relDir === '.' || !relDir ? m.modulePath : `${m.modulePath}/${relDir}`
      mergeConstMap(constsByImportPath, importPath, r.decls?.consts || [])
    }
  }

  // 3) 外部常量映射（overrides / 配置）
  const externalConstants = new Map()
  const rawExt = options.externalConstants
  if (rawExt && typeof rawExt === 'object') {
    for (const [k, v] of Object.entries(rawExt)) {
      if (v === null || v === undefined) continue
      externalConstants.set(k, String(v))
    }
  }

  // 3.5) 类型 def 的传递 import 来源（接口/结构体内嵌的包装类型，如项目自研的 xorm 包装接口）
  for (const defs of typesByName.values()) {
    for (const def of defs) {
      const out = new Set()
      for (const f of (def.fields ? def.fields.values() : [])) {
        if (f && f.importSource) out.add(f.importSource)
      }
      def.transitiveImports = out
    }
  }
  for (let pass = 0; pass < 8; pass += 1) {
    let changed = false
    for (const defs of typesByName.values()) {
      for (const def of defs) {
        for (const f of (def.fields ? def.fields.values() : [])) {
          if (!f || !f.embedded || !f.type) continue
          const simple = String(f.type).replace(/^\*+/, '').split('.').pop()
          const cands = typesByName.get(simple) || []
          const target = cands.find((d) => d.dir === def.dir) || (cands.length === 1 ? cands[0] : null)
          if (!target || target === def || !target.transitiveImports) continue
          for (const src of target.transitiveImports) {
            if (!def.transitiveImports.has(src)) {
              def.transitiveImports.add(src)
              changed = true
            }
          }
        }
      }
    }
    if (!changed) break
  }

  // 4) 实体 id → 分层信息（包装器模式等分析器需要）
  const entityById = new Map()
  for (const e of entities || []) entityById.set(e.id, e)

  return {
    projectRoot: root,
    modules,
    rootModulePath,
    files,
    packages,
    constsByDir,
    constsByImportPath,
    pkgVarsByDir,
    typesByName,
    functionsByDirName,
    functionsByName,
    methodsByTypeName,
    methodsByDirTypeName,
    methodsByName,
    tableNameMethods,
    externalConstants,
    entityById,
    importPathOfDir,
  }
}
