import path from 'node:path'
import { createRequire } from 'node:module'
import Parser from 'web-tree-sitter'
import { nowIso, truncate } from '../util.mjs'
import { looksLikeSql, extractSqlTables } from './sql.mjs'

export const GO_PARSER_VERSION = 'go-1'

const require = createRequire(import.meta.url)
const GO_WASM = require.resolve('tree-sitter-wasms/out/tree-sitter-go.wasm')

let parser = null
let loadError = ''
try {
  await Parser.init()
  const language = await Parser.Language.load(GO_WASM)
  parser = new Parser()
  parser.setLanguage(language)
} catch (error) {
  loadError = error?.message || String(error)
}

const STD_ROOTS = new Set([
  'fmt', 'net', 'os', 'io', 'bytes', 'strings', 'strconv', 'errors', 'time', 'context', 'sync',
  'sort', 'math', 'testing', 'log', 'path', 'reflect', 'regexp', 'runtime', 'crypto', 'database',
  'bufio', 'flag', 'encoding', 'hash', 'html', 'image', 'index', 'mime', 'plugin', 'archive',
  'compress', 'container', 'debug', 'embed', 'expvar', 'go', 'internal', 'maps', 'slices',
  'text', 'unicode', 'unsafe', 'syscall', 'struct', 'unique', 'weak', 'cmp', 'iter',
])

const BUILTINS = new Set([
  'append', 'cap', 'clear', 'close', 'complex', 'copy', 'delete', 'imag', 'len', 'make', 'max',
  'min', 'new', 'panic', 'print', 'println', 'real', 'recover', 'error', 'string', 'int', 'int8',
  'int16', 'int32', 'int64', 'uint', 'uint8', 'uint16', 'uint32', 'uint64', 'uintptr', 'float32',
  'float64', 'bool', 'byte', 'rune', 'any',
])

const PRIMITIVE_TYPES = new Set([
  'string', 'int', 'int8', 'int16', 'int32', 'int64', 'uint', 'uint8', 'uint16', 'uint32',
  'uint64', 'uintptr', 'float32', 'float64', 'bool', 'byte', 'rune', 'any', 'error',
])

const HTTP_VERBS = new Map([
  ['GET', 'GET'], ['Get', 'GET'],
  ['POST', 'POST'], ['Post', 'POST'],
  ['PUT', 'PUT'], ['Put', 'PUT'],
  ['DELETE', 'DELETE'], ['Delete', 'DELETE'],
  ['PATCH', 'PATCH'], ['Patch', 'PATCH'],
  ['OPTIONS', 'OPTIONS'], ['Options', 'OPTIONS'],
  ['HEAD', 'HEAD'], ['Head', 'HEAD'],
  ['ANY', 'ANY'], ['Any', 'ANY'],
])

const SKIP_CALL_FIELDS = new Set(['Group', 'Use', 'Default', 'New', 'NewRouter', 'NewServer', 'NewEngine'])

const REDIS_READ = new Set([
  'Get', 'MGet', 'GetDel', 'HGet', 'HMGet', 'HGetAll', 'HKeys', 'HVals', 'HLen',
  'LRange', 'LLen', 'LIndex', 'SMembers', 'SIsMember', 'SCard', 'SRandMember',
  'ZRange', 'ZRangeByScore', 'ZScore', 'ZCard', 'Exists', 'TTL', 'PTTL', 'Type',
  'XRead', 'XReadGroup', 'XRange', 'XLen', 'Scan', 'Keys', 'Dump',
])
const REDIS_WRITE = new Set([
  'Set', 'SetNX', 'SetEX', 'SetPX', 'PSetEX', 'GetSet', 'GetDel', 'MSet', 'MSetNX',
  'Del', 'Unlink', 'Expire', 'PExpire', 'ExpireAt', 'Persist', 'Incr', 'IncrBy', 'IncrByFloat',
  'Decr', 'DecrBy', 'HSet', 'HSetNX', 'HMSet', 'HDel', 'HIncrBy', 'HIncrByFloat',
  'LPush', 'LPushX', 'RPush', 'RPushX', 'LPop', 'RPop', 'LInsert', 'LSet', 'LTrim', 'LRem',
  'SAdd', 'SRem', 'SPop', 'SMove', 'ZAdd', 'ZRem', 'ZIncrBy', 'ZRemRangeByScore',
  'XAdd', 'XDel', 'XTrim', 'Rename', 'Move', 'Copy', 'Restore',
])
const REDIS_CHANNEL = new Set(['Publish', 'Subscribe', 'PSubscribe', 'SPublish', 'SSubscribe'])


const CACHE_RECEIVER_RE = /cache|redis|rdb/i

const lineOf = (node) => (node?.startPosition?.row ?? 0) + 1
const endLineOf = (node) => (node?.endPosition?.row ?? 0) + 1
const childText = (node, field) => node?.childForFieldName(field)?.text || ''

function unquote(text) {
  const s = String(text || '')
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith('`') && s.endsWith('`'))) {
    return s.slice(1, -1)
  }
  return s
}

function lastSegment(name) {
  const parts = String(name || '').split('.')
  return parts[parts.length - 1]
}

function collectByType(node, type, out = []) {
  if (!node) return out
  if (node.type === type) out.push(node)
  for (const child of node.namedChildren || []) collectByType(child, type, out)
  return out
}

function isStringNode(node) {
  return node?.type === 'interpreted_string_literal' || node?.type === 'raw_string_literal'
}

function cleanTypeName(typeNode) {
  if (!typeNode) return ''
  let node = typeNode
  if (node.type === 'pointer_type') node = node.namedChildren?.[0] || node
  if (node.type === 'slice_type' || node.type === 'array_type') {
    const elem = node.childForFieldName('element') || node.namedChildren?.[node.namedChildren.length - 1]
    return cleanTypeName(elem)
  }
  if (node.type === 'type_identifier') return node.text
  if (node.type === 'qualified_type') return node.childForFieldName('name')?.text || lastSegment(node.text)
  if (node.type === 'generic_type') return node.childForFieldName('type')?.text || node.text
  return lastSegment(String(node.text || '').replace(/^\*/, '').replace(/\[.*$/, ''))
}

function cleanTypeText(text) {
  let value = String(text || '').trim().replace(/^\*+/, '').replace(/^(\[\])+/, '').replace(/\[.*$/, '')
  value = value.split('.').pop() || ''
  return value
}

/** 无上下文版的类型推断（仅用于第一遍收集包级变量） */
function inferTypeFromNode(node) {
  if (!node) return ''
  if (node.type === 'unary_expression') return inferTypeFromNode(node.namedChildren?.[0])
  if (node.type === 'composite_literal') return cleanTypeName(node.childForFieldName('type'))
  if (node.type === 'call_expression') {
    const fn = node.childForFieldName('function')
    if (fn?.type === 'identifier') {
      if (fn.text === 'new') return cleanTypeName(node.childForFieldName('arguments')?.namedChildren?.[0])
      if (fn.text.startsWith('New') && fn.text.length > 3) return fn.text.slice(3)
    }
    if (fn?.type === 'selector_expression') {
      const field = fn.childForFieldName('field')?.text || ''
      if (field.startsWith('New') && field.length > 3) return field.slice(3)
    }
  }
  if (node.type === 'selector_expression') {
    // 约定：导出字段/变量名与类型同名（var apiService = GroupApp.System.ApiService）
    const field = node.childForFieldName('field')?.text || ''
    if (field && /^[A-Z]/.test(field)) return field
  }
  return ''
}

function commentSummary(node) {
  let prev = node?.previousNamedSibling
  if (prev?.type !== 'comment') return ''
  const lines = prev.text.split(/\r?\n/).map((line) => line.replace(/^\s*\/\/\s?/, '').replace(/^\s*\/\*+|\*+\/\s*$/g, '').trim())
  return truncate(lines.filter(Boolean).join(' '), 160)
}

function complexityOf(node) {
  if (!node) return 0
  const types = new Set([
    'if_statement', 'for_statement', 'expression_switch_statement', 'type_switch_statement',
    'select_statement', 'expression_case', 'type_case', 'communication_case',
  ])
  let count = 0
  const walk = (n) => {
    if (!n) return
    if (types.has(n.type)) count += 1
    if (n.type === 'binary_expression' && /&&|\|\|/.test(n.text)) count += 1
    for (const child of n.namedChildren || []) walk(child)
  }
  walk(node)
  return count
}

function parameterInfo(parametersNode) {
  const params = []
  if (!parametersNode) return params
  for (const decl of parametersNode.namedChildren || []) {
    if (decl.type !== 'parameter_declaration') continue
    const names = collectByType(decl, 'identifier').map((n) => n.text)
    const typeText = decl.childForFieldName('type')?.text || ''
    for (const name of names.length ? names : ['']) params.push({ name, type: typeText })
  }
  return params
}

function joinRoutePath(prefix, routePath) {
  let a = String(prefix || '').replace(/\/+$/, '')
  if (a && !a.startsWith('/')) a = '/' + a
  const b = String(routePath || '')
  const p = b.startsWith('/') ? b : `/${b}`
  const joined = `${a}${p}` || '/'
  return joined.replace(/\/{2,}/g, '/')
}

function moduleRootOf(importPath) {
  return String(importPath || '').split('/')[0]
}

function isStdImport(importPath) {
  return !moduleRootOf(importPath).includes('.')
}

export function parseGoSource({ relPath, source, ext = '.go', modulePath = '', shared = null, collectOnly = false }) {
  const now = nowIso()
  const entities = new Map()
  const edges = []
  const rawCalls = []
  const rawTriggers = []
  const callSites = []
  const imports = []
  const exportsList = []
  const edgeSeen = new Set()
  const nodeEntity = new Map()
  const nodeKey = (node) => `${node.startIndex}:${node.endIndex}:${node.type}`
  const groups = new Map()
  const sharedConsts = shared?.consts || new Map()
  const sharedFields = shared?.fieldTypes || new Map()
  const sharedPkgVars = shared?.pkgVars || new Map()
  const globalConsts = shared?.globalConsts || null
  const fieldTypes = new Map(sharedFields)
  const localConsts = new Map(sharedConsts)
  const rawResources = []
  const decls = { consts: [], fields: [], pkgVars: [] }

  const fileId = `file:${relPath}`
  const lines = source.split(/\r?\n/)

  function addEntity(type, name, node, attrs = {}, idOverride = null) {
    const line = lineOf(node)
    const endLine = endLineOf(node) || line
    let id = idOverride
    if (!id) {
      const base = `${type}:${relPath}#${name || 'anonymous'}`
      id = entities.has(base) ? `${base}@${line}` : base
    }
    if (entities.has(id)) return id
    const ent = {
      id,
      type,
      name: name || id,
      file_path: type === 'table' ? null : relPath,
      start_line: line,
      end_line: endLine,
      attrs,
      summary: attrs.summary || '',
      confidence: attrs.confidence || 'high',
      source: 'ast',
      updated_at: now,
    }
    entities.set(id, ent)
    if (type !== 'file' && type !== 'table') {
      addEdge({ src: `file:${relPath}`, relation: 'contains', dst: id, confidence: 'high' })
    }
    return id
  }

  function addEdge(edge) {
    const key = `${edge.src}|${edge.relation}|${edge.dst}`
    if (edgeSeen.has(key)) return
    edgeSeen.add(key)
    edges.push({ attrs: {}, confidence: 'medium', ...edge })
  }

  function patternOf(node, ctx) {
    if (!node) return { pattern: '*', dynamic: true }
    if (isStringNode(node)) return { pattern: unquote(node.text), literal: true, dynamic: false }
    if (node.type === 'parenthesized_expression') return patternOf(node.namedChildren?.[0], ctx)
    if (node.type === 'binary_expression') {
      const left = node.childForFieldName('left') || node.namedChildren?.[0]
      const right = node.childForFieldName('right') || node.namedChildren?.[1]
      const op = node.children?.find((child) => ['+', '-', '*', '/', '%', '&&', '||'].includes(child.type))?.type || ''
      const l = patternOf(left, ctx)
      const r = patternOf(right, ctx)
      if (op === '+') {
        const refs = [...(l.refs || []), ...(r.refs || [])]
        const ref = l.ref || r.ref || null
        const hasTemplate = l.template !== undefined || r.template !== undefined
        const result = {
          pattern: `${l.pattern}${r.pattern}`,
          dynamic: !!(l.dynamic || r.dynamic),
          literal: !!(l.literal && r.literal),
        }
        if (hasTemplate) result.template = `${l.template ?? l.pattern}${r.template ?? r.pattern}`
        if (ref) result.ref = ref
        if (refs.length) result.refs = refs
        return result
      }
      return { pattern: '*', dynamic: true }
    }
    if (node.type === 'call_expression') {
      const fn = node.childForFieldName('function')
      const field = fn?.type === 'selector_expression'
        ? fn.childForFieldName('field')?.text
        : fn?.text
      const args = node.childForFieldName('arguments')?.namedChildren || []
      if (field === 'Sprintf' && args.length) {
        const fmt = isStringNode(args[0]) ? unquote(args[0].text) : ''
        if (fmt) {
          const pattern = fmt.replace(/%[-+#0-9.]*[a-zA-Z]/g, '*')
          return { pattern, dynamic: args.length > 1, refs: [], ref: null }
        }
      }
      if (['FormatInt', 'FormatUint', 'Itoa', 'Quote', 'TrimSpace', 'ToLower', 'ToUpper'].includes(field)) {
        return { pattern: '*', dynamic: true }
      }
      return { pattern: '*', dynamic: true }
    }
    if (node.type === 'identifier') {
      const value = localConsts.get(node.text)
      if (value !== undefined) return { pattern: value, literal: true, dynamic: false }
      const known = ctx.valuePatterns?.get(node.text)
      if (known) return known
      return { pattern: '*', dynamic: true }
    }
    if (node.type === 'selector_expression') {
      const obj = node.childForFieldName('operand')?.text || ''
      const name = node.childForFieldName('field')?.text || ''
      const resolved = resolveConstSelector(obj, name)
      if (resolved !== undefined) return { pattern: resolved, literal: true, dynamic: false }
      const ref = { obj, name }
      return {
        pattern: '*',
        dynamic: true,
        ref,
        refs: [ref],
        template: `\u0001${obj}.${name}\u0001`,
      }
    }
    return { pattern: '*', dynamic: true }
  }

  function resolveConstSelector(obj, name) {
    if (!obj || !name) return undefined
    const src = aliasToImport?.get(obj)
    if (!src) return undefined
    let dir = null
    if (modulePath && src === modulePath) dir = '.'
    else if (modulePath && src.startsWith(`${modulePath}/`)) dir = src.slice(modulePath.length + 1)
    if (!dir || !globalConsts) return undefined
    return globalConsts.get(`${dir}|${name}`)
  }

  /** 可静态求值的字符串表达式（字符串字面量 / 包内常量 / import 包常量 / 常量拼接） */
  function staticString(node, ctx) {
    if (!node) return ''
    if (isStringNode(node)) return unquote(node.text)
    const p = patternOf(node, ctx)
    if (p && !p.template && p.pattern && p.pattern !== '*' && !p.pattern.includes('*')) return p.pattern
    return ''
  }

  function addResource(kind, name, relation, src, attrs = {}, line = 0, confidence = 'medium') {
    if (!name || name === '*') return ''
    const id = kind === 'table' ? `table:${name}` : `${kind}:${name}`
    addEntity(kind, name, null, {
      language: 'go',
      ...attrs,
      confidence,
    }, id)
    addEdge({
      src,
      relation,
      dst: id,
      attrs: { line, language: 'go', ...(attrs.edgeAttrs || {}) },
      confidence,
    })
    return id
  }

  function addRawResource(kind, relation, src, ref, attrs = {}, line = 0, confidence = 'medium') {
    rawResources.push({ kind, relation, src, ref, attrs, line, confidence, file: relPath })
  }

  function emitPattern(kind, relation, pattern, attrs, line, ctx) {
    if (pattern?.template) {
      addRawResource(kind, relation, ctx.currentFunction, {
        type: 'template',
        template: pattern.template,
        refs: pattern.refs || [],
      }, attrs, line, 'medium')
      return
    }
    if (pattern?.ref && pattern.pattern === '*') {
      addRawResource(kind, relation, ctx.currentFunction, pattern.ref, attrs, line, 'medium')
      return
    }
    if (pattern?.pattern && pattern.pattern !== '*') {
      addResource(kind, pattern.pattern, relation, ctx.currentFunction, attrs, line, 'medium')
    }
  }

  function receiverInfo(callee, ctx) {
    const operand = callee.childForFieldName('operand')
    if (operand?.type === 'identifier') {
      return {
        name: operand.text,
        type: ctx.types?.get(operand.text) || '',
        rawType: ctx.rawTypes?.get(operand.text) || '',
      }
    }
    if (operand?.type === 'selector_expression') {
      const base = operand.childForFieldName('operand')?.text || ''
      const field = operand.childForFieldName('field')?.text || ''
      const baseType = base ? (ctx.types?.get(base) || '') : ''
      const fields = baseType ? fieldTypes.get(baseType) : null
      return {
        name: operand.text,
        type: fields?.get(field) || '',
        rawType: fields?.get(`${field}:raw`) || fields?.get(field) || '',
      }
    }
    if (operand?.type === 'call_expression') {
      const type = inferType(operand, ctx)
      return { name: operand.text, type, rawType: type }
    }
    return { name: operand?.text || '', type: '', rawType: '' }
  }

  const unwrapElem = (node) => (node?.type === 'literal_element' ? node.namedChildren?.[0] : node)

  function collectKeyedValues(node, keys, out = []) {
    if (!node) return out
    if (node.type === 'keyed_element') {
      const elems = node.namedChildren || []
      const key = elems[0]?.text || ''
      if (keys.has(key) && elems[1]) out.push(unwrapElem(elems[1]))
    }
    for (const child of node.namedChildren || []) collectKeyedValues(child, keys, out)
    return out
  }

  const TOPIC_KEYS = new Set(['Topic', 'Topics'])

  function patternsOfValue(node, ctx, out = []) {
    node = unwrapElem(node)
    if (!node) return out
    if (node.type === 'composite_literal') {
      const lit = node.childForFieldName('body') || node.childForFieldName('literal_value') || (node.namedChildren || []).find((n) => n.type === 'literal_value')
      for (const el of lit?.namedChildren || []) {
        if (el.type === 'keyed_element') patternsOfValue(el.namedChildren?.[1], ctx, out)
        else patternsOfValue(el, ctx, out)
      }
      return out
    }
    if (node.type === 'unary_expression') return patternsOfValue(node.namedChildren?.[0], ctx, out)
    const p = patternOf(node, ctx)
    if (p && (p.pattern !== '*' || p.ref || p.template)) out.push(p)
    return out
  }

  function topicsFromNode(node, ctx, out = []) {
    for (const val of collectKeyedValues(node, TOPIC_KEYS)) patternsOfValue(val, ctx, out)
    return out
  }

  function topicOfNode(node, ctx) {
    const list = topicsFromNode(node, ctx)
    return list.length ? list[0] : null
  }

  function declPairs(node) {
    const pairs = []
    if (node.type === 'short_var_declaration') {
      const names = node.childForFieldName('left')?.namedChildren || []
      const values = node.childForFieldName('right')?.namedChildren || []
      for (let i = 0; i < Math.min(names.length, values.length); i += 1) pairs.push([names[i], values[i]])
    } else if (node.type === 'assignment_expression' || node.type === 'assignment_statement') {
      const l = node.childForFieldName('left')
      const r = node.childForFieldName('right')
      const ls = l?.type === 'expression_list' ? l.namedChildren || [] : [l]
      const rs = r?.type === 'expression_list' ? r.namedChildren || [] : [r]
      for (let i = 0; i < Math.min(ls.length, rs.length); i += 1) pairs.push([ls[i], rs[i]])
    } else if (node.type === 'var_declaration') {
      for (const spec of collectByType(node, 'var_spec')) {
        const names = (spec.namedChildren || []).filter((n) => n.type === 'identifier')
        const values = collectByType(spec, 'expression_list')[0]?.namedChildren || []
        for (let i = 0; i < Math.min(names.length, values.length); i += 1) pairs.push([names[i], values[i]])
      }
    }
    return pairs
  }

  function updatePatterns(node, ctx) {
    if (!ctx.valuePatterns) return
    for (const [nameNode, value] of declPairs(node)) {
      if (nameNode?.type !== 'identifier' || !value) continue
      const name = nameNode.text
      const p = patternOf(value, ctx)
      if (p.pattern !== '*' || p.ref) ctx.valuePatterns.set(name, p)
      const topics = topicsFromNode(value, ctx)
      if (topics.length) {
        if (ctx.topicVars) ctx.topicVars.set(name, topics[0])
        if (ctx.topicLists) ctx.topicLists.set(name, topics)
        continue
      }
      if (ctx.topicLists && value.type === 'call_expression') {
        const fn = value.childForFieldName('function')
        const fnName = fn?.type === 'identifier' ? fn.text : (fn?.type === 'selector_expression' ? fn.childForFieldName('field')?.text : '')
        if (fnName && /^(NewReader|NewWriter|NewConsumer|NewProducer|NewSyncProducer|NewAsyncProducer|NewConsumerGroup)/.test(fnName)) {
          const callArgs = value.childForFieldName('arguments')?.namedChildren || []
          const collected = []
          for (const arg of callArgs) {
            topicsFromNode(arg, ctx, collected)
            if (arg?.type === 'identifier' && ctx.topicLists.has(arg.text)) collected.push(...ctx.topicLists.get(arg.text))
          }
          if (collected.length) {
            ctx.topicLists.set(name, collected)
            if (ctx.topicVars) ctx.topicVars.set(name, collected[0])
          }
        }
      }
    }
  }

  function chainCalls(call) {
    const chain = []
    let current = call
    while (current?.type === 'call_expression') {
      const fn = current.childForFieldName('function')
      if (fn?.type !== 'selector_expression') break
      chain.push({ field: fn.childForFieldName('field')?.text || '', call: current })
      current = fn.childForFieldName('operand')
    }
    return chain
  }

  function isOutermostCall(node) {
    const parent = node.parent
    if (!parent) return true
    if (parent.type === 'selector_expression') {
      const grand = parent.parent
      return !(grand?.type === 'call_expression' && grand.childForFieldName('function') === parent)
    }
    if (parent.type === 'call_expression' && parent.childForFieldName('function') === node) return false
    return true
  }


  function handleRedis(node, callee, args, ctx) {
    if (callee.type !== 'selector_expression') return false
    const field = callee.childForFieldName('field')?.text || ''
    const info = receiverInfo(callee, ctx)
    const first = args[0]
    const contextFirst = first?.type === 'identifier' && (
      first.text === 'ctx' ||
      /context/i.test(ctx.rawTypes?.get(first.text) || '') ||
      /context/i.test(ctx.types?.get(first.text) || '')
    )
    const offset = contextFirst ? 1 : 0

    if (REDIS_CHANNEL.has(field) && (CACHE_RECEIVER_RE.test(info.name) || CACHE_RECEIVER_RE.test(info.rawType))) {
      if (field === 'Publish') {
        emitPattern('channel', 'publishes', patternOf(args[offset], ctx), { source: 'redis' }, lineOf(node), ctx)
      } else {
        for (const arg of args.slice(offset)) {
          emitPattern('channel', 'subscribes', patternOf(arg, ctx), { source: 'redis' }, lineOf(node), ctx)
        }
      }
      return true
    }

    if (!(REDIS_READ.has(field) || REDIS_WRITE.has(field))) return false
    if (!(CACHE_RECEIVER_RE.test(info.name) || CACHE_RECEIVER_RE.test(info.rawType))) return false
    const key = patternOf(args[offset], ctx)
    const relation = REDIS_WRITE.has(field) ? 'writes' : 'reads'
    emitPattern('cache', relation, key, { source: 'redis', command: field }, lineOf(node), ctx)
    return true
  }

  function handleCacheWrapper(node, callee, args, ctx) {
    if (callee.type !== 'selector_expression') return false
    const field = callee.childForFieldName('field')?.text || ''
    if (!/cache/i.test(field)) return false
    if (!/^(get|set|del|delete|add|remove|exist|is|try)/i.test(field)) return false
    const info = receiverInfo(callee, ctx)
    if (!CACHE_RECEIVER_RE.test(info.name) && !CACHE_RECEIVER_RE.test(info.rawType) && !/cache/i.test(field)) return false
    const keyArg = args.find((arg, index) => index > 0 && (isStringNode(arg) || arg.type === 'identifier' || arg.type === 'selector_expression' || arg.type === 'binary_expression'))
    if (!keyArg) return true
    const key = patternOf(keyArg, ctx)
    const write = /^(set|add|remove|delete|del)/i.test(field)
    const relation = write ? 'writes' : 'reads'
    emitPattern('cache', relation, key, { source: 'redis-wrapper', method: field }, lineOf(node), ctx)
    return true
  }

  function handleSql(text, ctx) {
    if (!looksLikeSql(text)) return
    const parsed = extractSqlTables(text)
    if (!parsed.tables.length) return
    const src = ctx.currentFunction || `file:${relPath}`
    for (const table of parsed.tables) {
      const tableId = `table:${table}`
      addEntity('table', table, null, { firstSeenFile: relPath, confidence: 'medium' }, tableId)
      addEdge({
        src,
        relation: parsed.relation,
        dst: tableId,
        attrs: { op: parsed.op, sql: truncate(text, 220), line: ctx.line || 0, language: 'go' },
        confidence: 'medium',
      })
    }
  }

  // ---- pass 1: imports, types, top-level constants ----
  let packageName = ''
  let tree = null
  let parseError = ''

  if (!parser) {
    parseError = `go parser unavailable: ${loadError}`
  } else {
    try {
      tree = parser.parse(source)
    } catch (error) {
      parseError = error?.message || String(error)
    }
  }

  const root = tree?.rootNode || null
  if (root) {
    const pkgClause = (root.namedChildren || []).find((n) => n.type === 'package_clause')
    packageName = pkgClause?.namedChildren?.find((n) => n.type === 'package_identifier')?.text || ''
    if (root.hasError?.()) parseError = 'syntax error'

    for (const child of root.namedChildren || []) {
      if (child.type === 'import_declaration') {
        for (const spec of collectByType(child, 'import_spec')) {
          const pathText = unquote(spec.childForFieldName('path')?.text)
          if (!pathText) continue
          const aliasNode = spec.childForFieldName('name')
          const alias = aliasNode?.text || ''
          const segments = pathText.split('/').filter(Boolean)
          const defaultName = /^v\d+$/.test(segments[segments.length - 1] || '')
            ? (segments[segments.length - 2] || '')
            : (segments[segments.length - 1] || pathText)
          imports.push({
            source: pathText,
            candidates: [],
            names: alias === '_' || alias === '.' ? [] : [{ local: alias || defaultName, imported: defaultName }],
            alias: alias || defaultName,
            kind: 'go_import',
            line: lineOf(spec),
          })
        }
      } else if (child.type === 'type_declaration') {
        for (const spec of collectByType(child, 'type_spec')) {
          const name = spec.childForFieldName('name')?.text || ''
          if (!name) continue
          const typeNode = spec.childForFieldName('type')
          let kind = 'type'
          let fields = 0
          if (typeNode?.type === 'struct_type') {
            kind = 'struct'
            const list = collectByType(typeNode, 'field_declaration_list')[0]
            const map = new Map()
            for (const field of (list?.namedChildren || [])) {
              if (field.type !== 'field_declaration') continue
              const typeNodeF = field.childForFieldName('type')
              const fieldType = typeNodeF?.text || ''
              let fieldName = field.childForFieldName('name')?.text || ''
              const embedded = !fieldName
              if (embedded) fieldName = cleanTypeName(typeNodeF)
              if (!fieldName) continue
              fields += 1
              map.set(fieldName, cleanTypeName(typeNodeF) || fieldName)
              if (fieldType) map.set(`${fieldName}:raw`, fieldType)
              if (embedded) map.set(`${fieldName}:embedded`, '1')
            }
            if (map.size) {
              fieldTypes.set(name, map)
              decls.fields.push([name, map])
            }
          } else if (typeNode?.type === 'interface_type') {
            kind = 'interface'
            const methodSpecs = collectByType(typeNode, 'method_spec')
            const specs = methodSpecs.length ? methodSpecs : collectByType(typeNode, 'method_elem')
            fields = specs.length
            const map = new Map()
            for (const mSpec of specs) {
              const nameNode = mSpec.childForFieldName?.('name')
                || (mSpec.namedChildren || []).find((n) => n.type === 'field_identifier')
              const mn = nameNode?.text || ''
              if (!mn) continue
              const retNode = [...(mSpec.namedChildren || [])].reverse()
                .find((n) => n.type !== 'field_identifier' && n.type !== 'parameter_list' && n.type !== 'type_parameter_list')
              map.set(mn, retNode?.text || '')
            }
            for (const el of typeNode.namedChildren || []) {
              if (el.type === 'method_spec' || el.type === 'method_elem' || el.type === 'comment') continue
              const tn = cleanTypeName(el) || el.text || ''
              if (!tn || !/^[A-Za-z_]\w*$/.test(tn)) continue
              map.set(tn, tn)
              map.set(`${tn}:embedded`, '1')
            }
            if (map.size) decls.fields.push([name, map])
          }
          const id = `class:${relPath}#${name}`
          addEntity('class', name, spec, {
            kind,
            language: 'go',
            isExported: /^[A-Z]/.test(name),
            fields,
            summary: commentSummary(child) || name,
            line: lineOf(spec),
            endLine: endLineOf(spec),
          }, id)
          if (/^[A-Z]/.test(name)) exportsList.push({ name, local: name, kind: 'go_type' })
        }
      } else if (child.type === 'const_declaration') {
        for (const spec of collectByType(child, 'const_spec')) {
          const names = (spec.namedChildren || []).filter((n) => n.type === 'identifier').map((n) => n.text)
          let valueNode = (spec.namedChildren || []).filter((n) => n.type !== 'identifier').pop()
          if (valueNode?.type === 'expression_list') valueNode = valueNode.namedChildren?.[0]
          if (!names.length || !isStringNode(valueNode)) continue
          const value = unquote(valueNode.text)
          for (const name of names) {
            localConsts.set(name, value)
            decls.consts.push([name, value])
            const id = `const:${relPath}#${name}`
            addEntity('constant', name, spec, {
              kind: 'const',
              language: 'go',
              value,
              isExported: /^[A-Z]/.test(name),
              summary: `${name} = ${truncate(value, 80)}`,
              line: lineOf(spec),
            }, id)
            if (/^[A-Z]/.test(name)) exportsList.push({ name, local: name, kind: 'go_const' })
          }
        }
      } else if (child.type === 'var_declaration') {
        for (const spec of collectByType(child, 'var_spec')) {
          const names = (spec.namedChildren || []).filter((n) => n.type === 'identifier').map((n) => n.text)
          const declared = spec.childForFieldName('type')
          const rawDeclared = declared?.text || ''
          const values = collectByType(spec, 'expression_list')[0]?.namedChildren || []
          for (let i = 0; i < names.length; i += 1) {
            const type = declared ? cleanTypeName(declared) : inferTypeFromNode(values[i])
            const rawType = rawDeclared || type
            if (type || rawType) decls.pkgVars.push([names[i], { type: type || rawType, rawType: rawType || type, init: truncate(values[i]?.text || '', 160) }])
          }
        }
      }
    }
  }

  const aliasToImport = new Map()
  for (const imp of imports) {
    const alias = imp.names?.[0]?.local || imp.alias
    if (alias) aliasToImport.set(alias, imp.source)
  }

  function isLocalAlias(alias) {
    const source = aliasToImport.get(alias)
    if (!source) return false
    if (modulePath) return source === modulePath || source.startsWith(`${modulePath}/`)
    return !isStdImport(source)
  }

  function inferType(expr, ctx) {
    if (!expr) return ''
    if (expr.type === 'unary_expression') {
      const operand = expr.namedChildren?.[0]
      return inferType(operand, ctx)
    }
    if (expr.type === 'composite_literal') return cleanTypeName(expr.childForFieldName('type'))
    if (expr.type === 'identifier') return ctx.types.get(expr.text) || ''
    if (expr.type === 'call_expression') {
      const fn = expr.childForFieldName('function')
      if (fn?.type === 'identifier') {
        if (fn.text === 'new') {
          const arg = expr.childForFieldName('arguments')?.namedChildren?.[0]
          return cleanTypeName(arg)
        }
        if (fn.text.startsWith('New') && fn.text.length > 3) return fn.text.slice(3)
      }
      if (fn?.type === 'selector_expression') {
        const field = fn.childForFieldName('field')?.text || ''
        if (field.startsWith('New') && field.length > 3) return field.slice(3)
      }
    }
    if (expr.type === 'selector_expression') {
      const field = expr.childForFieldName('field')?.text || ''
      if (field && /^[A-Z]/.test(field)) return field
    }
    return ''
  }

  function receiverTypeOf(node) {
    const receiver = node.childForFieldName('receiver')
    const decl = receiver?.namedChildren?.find((n) => n.type === 'parameter_declaration')
    if (!decl) return { name: '', type: '', rawType: '' }
    const name = decl.namedChildren?.find((n) => n.type === 'identifier')?.text || ''
    const typeNode = decl.childForFieldName('type')
    return { name, type: cleanTypeName(typeNode), rawType: typeNode?.text || '' }
  }

  function updateTypes(node, ctx) {
    const types = ctx.types
    const rawTypes = ctx.rawTypes
    const metas = ctx.typeMetas
    if (!types) return
    if (node.type === 'short_var_declaration') {
      const left = node.childForFieldName('left')
      const right = node.childForFieldName('right')
      const names = left?.namedChildren || []
      const values = right?.namedChildren || []
      for (let i = 0; i < names.length; i += 1) {
        if (names[i]?.type !== 'identifier') continue
        const meta = inferTypeMeta(values[i], ctx)
        const inferred = meta.type || inferType(values[i], ctx)
        if (inferred || meta.importSource) {
          if (inferred) types.set(names[i].text, inferred)
          if (inferred && rawTypes) rawTypes.set(names[i].text, meta.rawType || inferred)
          if (metas) metas.set(names[i].text, { type: inferred || '', rawType: meta.rawType || inferred || '', importSource: meta.importSource || '' })
        }
        const initText = values[i]?.text || ''
        if (ctx.varInits && /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)+$/.test(initText)) ctx.varInits.set(names[i].text, initText)
        ctx.varInitNodes?.set(names[i].text, values[i] || null)
      }
      return
    }
    if (node.type === 'var_declaration' || node.type === 'var_spec') {
      const specs = node.type === 'var_spec' ? [node] : collectByType(node, 'var_spec')
      for (const spec of specs) {
        const names = (spec.namedChildren || []).filter((n) => n.type === 'identifier').map((n) => n.text)
        const declared = spec.childForFieldName('type')
        const rawDeclared = declared?.text || ''
        const values = collectByType(spec, 'expression_list')[0]?.namedChildren || []
        for (let i = 0; i < names.length; i += 1) {
          const meta = declared
            ? qualifyTypeMeta(declared, rawDeclared, ctx)
            : inferTypeMeta(values[i], ctx)
          const type = declared ? cleanTypeName(declared) : (meta.type || inferType(values[i], ctx))
          if (type) {
            types.set(names[i], type)
            if (rawTypes) rawTypes.set(names[i], meta.rawType || rawDeclared || type)
            if (metas) metas.set(names[i], { type, rawType: meta.rawType || rawDeclared || type, importSource: meta.importSource || '' })
          }
          const initTextV = values[i]?.text || ''
          if (ctx.varInits && /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)+$/.test(initTextV)) ctx.varInits.set(names[i], initTextV)
          ctx.varInitNodes?.set(names[i], values[i] || null)
        }
      }
    }
  }

  function updateAssignTypes(node, ctx) {
    if ((node.type !== 'assignment_expression' && node.type !== 'assignment_statement') || !ctx.types) return
    const l = node.childForFieldName('left')
    const r = node.childForFieldName('right')
    const lefts = l?.type === 'expression_list' ? l.namedChildren || [] : [l]
    const rights = r?.type === 'expression_list' ? r.namedChildren || [] : [r]
    for (let i = 0; i < Math.min(lefts.length, rights.length); i += 1) {
      const left = lefts[i]
      const right = rights[i]
      if (left?.type !== 'identifier' || !right) continue
      const meta = inferTypeMeta(right, ctx)
      if (!meta.type && !meta.importSource) continue
      if (meta.type) ctx.types.set(left.text, meta.type)
      ctx.rawTypes?.set(left.text, meta.rawType || meta.type || '')
      ctx.typeMetas?.set(left.text, meta)
    }
  }

  function updateValueParts(node, ctx) {
    if (!ctx.valueParts) return
    for (const [nameNode, value] of declPairs(node)) {
      if (nameNode?.type !== 'identifier' || !value) continue
      const name = nameNode.text
      const parts = exprParts(value, ctx)
      if (!parts || !parts.length) continue
      if (parts.length === 1 && parts[0].kind === 'ref' && !parts[0].obj && parts[0].name === name) continue
      if (parts.length === 1 && parts[0].kind === 'unknown') continue
      ctx.valueParts.set(name, parts)
    }
  }

  function enterScope(node, ctx, receiver = null) {
    const types = new Map(ctx.types || [])
    const rawTypes = new Map(ctx.rawTypes || [])
    const typeMetas = new Map(ctx.typeMetas || [])
    const valueParts = new Map(ctx.valueParts || [])
    const varInits = new Map(ctx.varInits || [])
    const varInitNodes = new Map(ctx.varInitNodes || [])
    for (const param of parameterInfo(node.childForFieldName('parameters'))) {
      if (!param.name) continue
      rawTypes.set(param.name, param.type)
      types.set(param.name, cleanTypeText(param.type))
      const pmeta = qualifyTypeMeta(null, param.type || '', ctx)
      pmeta.type = cleanTypeText(param.type || '')
      typeMetas.set(param.name, pmeta)
    }
    if (receiver?.name) {
      rawTypes.set(receiver.name, receiver.rawType || receiver.type || '')
      types.set(receiver.name, receiver.type || '')
      typeMetas.set(receiver.name, { type: receiver.type || '', rawType: receiver.rawType || receiver.type || '', importSource: qualifierImport(receiver.rawType || '', ctx) })
    }
    return {
      ...ctx,
      types,
      rawTypes,
      typeMetas,
      valueParts,
      varInits,
      varInitNodes,
      valuePatterns: new Map(ctx.valuePatterns || []),
      topicVars: new Map(ctx.topicVars || []),
      topicLists: new Map(ctx.topicLists || []),
    }
  }

  function ensureFunctionEntity(node, ctx, options = {}) {
    if (nodeEntity.has(nodeKey(node))) return nodeEntity.get(nodeKey(node))
    const line = lineOf(node)
    const nameNode = node.childForFieldName('name')
    let name = options.name || nameNode?.text || ''
    if (!name) name = `anonymous@${line}`
    const parentFunction = ctx.currentFunction || null
    let id = options.id || `func:${relPath}#${name}`
    if (entities.has(id)) id = `${id}@${line}`

    const params = parameterInfo(node.childForFieldName('parameters'))
    const resultNode = node.childForFieldName('result')
    const returnType = resultNode?.text || ''
    const signature = `${name}(${params.map((p) => `${p.name}${p.type ? ` ${p.type}` : ''}`).join(', ')})${returnType ? ` ${returnType}` : ''}`
    const attrs = {
      kind: options.kind || 'function',
      language: 'go',
      signature,
      params,
      returnType,
      isExported: /^[A-Z]/.test(name),
      parentClass: options.parentClass || null,
      parentType: options.parentType || null,
      receiverType: options.receiverType || null,
      receiverName: options.receiverName || null,
      parentFunction,
      complexity: complexityOf(node.childForFieldName('body')),
      summary: commentSummary(node) || (options.summary || ''),
      line,
      endLine: endLineOf(node),
    }
    const entId = addEntity('function', name, node, attrs, id)
    nodeEntity.set(nodeKey(node), entId)
    if (options.parentClass) {
      addEdge({ src: options.parentClass, relation: 'contains', dst: entId, confidence: 'high' })
    }
    if (/^[A-Z]/.test(name) && (options.kind === 'function' || !options.kind)) {
      exportsList.push({ name, local: name, kind: 'go_func' })
    }
    return entId
  }

  function ensureMethodEntity(node, ctx) {
    if (nodeEntity.has(nodeKey(node))) return nodeEntity.get(nodeKey(node))
    const name = node.childForFieldName('name')?.text || `method@${lineOf(node)}`
    const { name: receiverName, type: receiverType } = receiverTypeOf(node)
    const classId = receiverType ? `class:${relPath}#${receiverType}` : null
    const parentClass = classId && entities.has(classId) ? classId : null
    const id = `func:${relPath}#${receiverType ? `${receiverType}.` : ''}${name}`
    const entId = ensureFunctionEntity(node, ctx, {
      name,
      id,
      kind: 'method',
      parentClass,
      parentType: receiverType,
      receiverType,
      receiverName,
    })
    if (name === 'TableName') {
      const ent = entities.get(entId)
      const body = node.childForFieldName('body')
      const ret = collectByType(body, 'return_statement')[0]
      let expr = ret?.namedChildren?.[0]
      if (expr?.type === 'expression_list') expr = expr.namedChildren?.[0]
      const staticVal = staticString(expr, ctx)
      if (staticVal) {
        ent.attrs.tableNameValue = staticVal
      } else if (expr?.type === 'identifier') {
        ent.attrs.tableNameRef = { obj: '', name: expr.text }
      } else if (expr?.type === 'selector_expression') {
        ent.attrs.tableNameRef = {
          obj: expr.childForFieldName('operand')?.text || '',
          name: expr.childForFieldName('field')?.text || '',
        }
      }
    }
    return entId
  }

  function addCallbackEdges(node, args, ctx) {
    for (const rawArg of args) {
      let arg = rawArg
      while (arg && (arg.type === 'variadic_argument' || arg.type === 'parenthesized_expression')) arg = arg.namedChildren?.[0]
      if (arg?.type === 'func_literal') {
        const id = ensureFunctionEntity(arg, ctx, { name: `callback@${lineOf(arg)}`, kind: 'callback' })
        rawCalls.push({ src: ctx.currentFunction, targetId: id, short: '', line: lineOf(node), kind: 'callback', lang: 'go' })
      }
    }
  }


  // ---------- v2 语法事实：结构化调用点 / 参数 / 路径片段（语义判定交给适配器） ----------
  const isUpper = (s) => /^[A-Z]/.test(String(s || ''))

  function qualifierImport(rawType, ctx) {
    const m = /^\*?\s*(?:\[\])?\*?\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*$/.exec(String(rawType || '').trim())
    if (!m) return ''
    return aliasToImport.get(m[1]) || ''
  }

  function qualifyTypeMeta(typeNode, rawText, ctx) {
    const raw = String(rawText || '').trim()
    let cleaned = ''
    if (typeNode && typeNode.type) cleaned = cleanTypeName(typeNode)
    else {
      const m = /([A-Za-z_]\w*)\s*$/.exec(raw.replace(/^\*+/, '').replace(/^\[\]/, ''))
      cleaned = m ? m[1] : ''
    }
    return { type: cleaned || '', rawType: raw, importSource: qualifierImport(raw, ctx) }
  }

  function inferTypeMeta(expr, ctx) {
    if (!expr) return { type: '', rawType: '', importSource: '' }
    if (expr.type === 'parenthesized_expression' || expr.type === 'unary_expression') return inferTypeMeta(expr.namedChildren?.[0], ctx)
    if (expr.type === 'identifier') {
      const meta = ctx.typeMetas?.get(expr.text)
      if (meta) return meta
      const t = ctx.types?.get(expr.text) || ''
      const r = ctx.rawTypes?.get(expr.text) || t
      return { type: t, rawType: r, importSource: qualifierImport(r, ctx) }
    }
    if (expr.type === 'composite_literal') {
      const typeNode = expr.childForFieldName('type')
      return qualifyTypeMeta(typeNode, typeNode?.text || '', ctx)
    }
    if (expr.type === 'selector_expression') {
      const field = expr.childForFieldName('field')?.text || ''
      if (field && isUpper(field)) return { type: field, rawType: field, importSource: '' }
      return { type: '', rawType: '', importSource: '' }
    }
    if (expr.type === 'call_expression') {
      const fn = expr.childForFieldName('function')
      if (fn?.type === 'identifier') {
        if (fn.text === 'new') {
          const arg = expr.childForFieldName('arguments')?.namedChildren?.[0]
          return qualifyTypeMeta(arg?.type === 'type_identifier' ? arg : null, arg?.text || '', ctx)
        }
        if (fn.text.startsWith('New') && fn.text.length > 3) return { type: fn.text.slice(3), rawType: fn.text.slice(3), importSource: '' }
      }
      if (fn?.type === 'selector_expression') {
        const field = fn.childForFieldName('field')?.text || ''
        const operand = fn.childForFieldName('operand')
        const operandText = operand?.text || ''
        if (field === 'TableName') return inferTypeMeta(operand, ctx)
        if (field.startsWith('New') && field.length > 3) {
          const t = field.slice(3)
          const raw = operand?.type === 'identifier' && aliasToImport.has(operandText) ? operandText + '.' + t : t
          return { type: t, rawType: raw, importSource: qualifierImport(raw, ctx) }
        }
        // 链式方法调用：仅接收者是链式表达式时沿用类型（identifier 接收者的普通方法返回类型交给适配器传播）
        if (operand && operand.type !== 'identifier' && operand.type !== 'selector_expression') {
          const meta = inferTypeMeta(operand, ctx)
          if (meta.type) return meta
        }
        if (operand?.type === 'identifier' && aliasToImport.has(operandText)) return { type: '', rawType: '', importSource: aliasToImport.get(operandText) || '' }
      }
      return { type: '', rawType: '', importSource: '' }
    }
    return { type: '', rawType: '', importSource: '' }
  }

  function describeCallee(fn) {
    if (!fn) return null
    if (fn.type === 'parenthesized_expression') return describeCallee(fn.namedChildren?.[0])
    if (fn.type === 'identifier') return { kind: 'func', name: fn.text, text: fn.text }
    if (fn.type === 'selector_expression') {
      const field = fn.childForFieldName('field')?.text || ''
      const operand = fn.childForFieldName('operand')
      const operandText = operand?.text || ''
      if (operand?.type === 'identifier' && aliasToImport.has(operand.text)) {
        return { kind: 'package', obj: operand.text, field, importSource: aliasToImport.get(operand.text) || '', text: operandText + '.' + field }
      }
      return { kind: 'method', obj: operandText, field, text: operandText + '.' + field }
    }
    if (fn.type === 'index_expression') {
      const op = fn.childForFieldName('operand') || fn.namedChildren?.[0]
      return { kind: 'generic', text: fn.text, callee: describeCallee(op) }
    }
    return { kind: 'other', text: fn.text }
  }

  function normalizeParts(parts) {
    const out = []
    for (const p of parts || []) {
      if (!p) continue
      if (p.kind === 'literal' && out.length && out[out.length - 1].kind === 'literal') {
        out[out.length - 1] = { kind: 'literal', value: out[out.length - 1].value + p.value }
      } else {
        out.push(p)
      }
    }
    return out
  }

  function exprParts(node, ctx) {
    if (!node) return [{ kind: 'unknown', text: '' }]
    if (node.type === 'parenthesized_expression') return exprParts(node.namedChildren?.[0], ctx)
    if (isStringNode(node)) return [{ kind: 'literal', value: unquote(node.text) }]
    if (node.type === 'binary_expression') {
      const op = node.children?.find((c) => c.type === '+')?.type
      if (op === '+') {
        const l = exprParts(node.childForFieldName('left') || node.namedChildren?.[0], ctx)
        const r = exprParts(node.childForFieldName('right') || node.namedChildren?.[1], ctx)
        return normalizeParts([...l, ...r])
      }
      return [{ kind: 'unknown', text: truncate(node.text, 120) }]
    }
    if (node.type === 'identifier') {
      const name = node.text
      if (localConsts.has(name)) return [{ kind: 'literal', value: localConsts.get(name) }]
      const vp = ctx.valueParts?.get(name)
      if (vp) return vp
      return [{ kind: 'ref', obj: '', name, importSource: '' }]
    }
    if (node.type === 'selector_expression') {
      const obj = node.childForFieldName('operand')?.text || ''
      const name = node.childForFieldName('field')?.text || ''
      return [{ kind: 'ref', obj, name, importSource: aliasToImport.get(obj) || '' }]
    }
    if (node.type === 'call_expression') {
      const fn = node.childForFieldName('function')
      const field = fn?.type === 'selector_expression' ? fn.childForFieldName('field')?.text : (fn?.type === 'identifier' ? fn.text : '')
      const args = node.childForFieldName('arguments')?.namedChildren || []
      if (field === 'Sprintf' && args.length && isStringNode(args[0])) {
        const fmt = unquote(args[0].text)
        const segs = fmt.split(/%[-+#0-9.]*[a-zA-Z]/)
        const matches = fmt.match(/%[-+#0-9.]*[a-zA-Z]/g) || []
        const parts = []
        for (let i = 0; i < segs.length; i += 1) {
          if (segs[i]) parts.push({ kind: 'literal', value: segs[i] })
          if (i < matches.length) parts.push({ kind: 'unknown', text: args[i + 1]?.text || '%' })
        }
        return normalizeParts(parts)
      }
      return [{ kind: 'unknown', text: truncate(node.text, 120) }]
    }
    return [{ kind: 'unknown', text: truncate(node.text, 120) }]
  }

  function describeSelector(expr, ctx) {
    const objNode = expr.childForFieldName('operand')
    const field = expr.childForFieldName('field')?.text || ''
    const obj = objNode?.text || ''
    const isPkg = objNode?.type === 'identifier' && aliasToImport.has(obj)
    let baseType = ''
    let baseRawType = ''
    let fieldType = ''
    let fieldRawType = ''
    if (objNode?.type === 'identifier') {
      const m = ctx.typeMetas?.get(obj)
      baseType = ctx.types?.get(obj) || m?.type || ''
      baseRawType = ctx.rawTypes?.get(obj) || m?.rawType || ''
    } else if (objNode?.type === 'selector_expression') {
      const inner = describeSelector(objNode, ctx)
      baseType = inner.fieldType || inner.type || ''
      baseRawType = inner.fieldRawType || inner.rawType || ''
    } else if (objNode) {
      const m = inferTypeMeta(objNode, ctx)
      baseType = m.type || ''
      baseRawType = m.rawType || ''
    }
    if (baseType) {
      const fdef = fieldTypes.get(baseType)
      fieldType = fdef?.get(field) || ''
      fieldRawType = fdef?.get(field + ':raw') || ''
    }
    const type = fieldType || (isPkg ? '' : (isUpper(field) ? field : ''))
    const rawType = fieldRawType || (isPkg ? '' : type)
    return {
      kind: 'selector', text: truncate(expr.text, 160), obj, field, isPackage: isPkg,
      importSource: isPkg ? (aliasToImport.get(obj) || '') : '',
      baseType, baseRawType, fieldType, fieldRawType,
      type, rawType,
    }
  }

  /**
   * 局部变量初始化的结构化信息：
   * 调用 → 被调符号（initCallee，外部封装识别用）；复合字面量 → 参数化结构（initArg，map 注册识别用）
   */
  function initInfo(name, ctx, depth = 1) {
    if (depth > 1) return {}
    const node = ctx.varInitNodes?.get(name)
    if (!node) return {}
    if (node.type === 'call_expression') return { initCallee: describeCallee(node.childForFieldName('function')) }
    if (node.type === 'composite_literal') return { initArg: argInfo(node, ctx, 1) }
    return {}
  }

  function describeExpr(expr, ctx) {
    if (!expr) return null
    if (expr.type === 'parenthesized_expression') return describeExpr(expr.namedChildren?.[0], ctx)
    if (expr.type === 'identifier') {
      const meta = ctx.typeMetas?.get(expr.text)
      return {
        kind: 'ident', text: expr.text, name: expr.text,
        type: ctx.types?.get(expr.text) || meta?.type || '',
        rawType: ctx.rawTypes?.get(expr.text) || meta?.rawType || '',
        importSource: meta?.importSource || qualifierImport(ctx.rawTypes?.get(expr.text) || meta?.rawType || '', ctx),
        ...initInfo(expr.text, ctx, 1),
      }
    }
    if (expr.type === 'selector_expression') return describeSelector(expr, ctx)
    if (expr.type === 'call_expression') {
      const meta = inferTypeMeta(expr, ctx)
      return { kind: 'call', text: truncate(expr.text, 160), callee: describeCallee(expr.childForFieldName('function')), type: meta.type, rawType: meta.rawType, importSource: meta.importSource }
    }
    const meta = inferTypeMeta(expr, ctx)
    return { kind: expr.type === 'composite_literal' || expr.type === 'unary_expression' ? 'literal' : 'expr', text: truncate(expr.text, 160), type: meta.type, rawType: meta.rawType, importSource: meta.importSource }
  }

  function argInfo(node, ctx, depth = 0) {
    if (!node) return { kind: 'other', text: '', parts: [] }
    let n = node
    while (n && (n.type === 'variadic_argument' || n.type === 'parenthesized_expression' || n.type === 'literal_element')) n = n.namedChildren?.[0]
    const text = truncate(n?.text || '', 160)
    if (!n) return { kind: 'other', text, parts: [] }
    const parts = depth <= 2 ? exprParts(n, ctx) : []
    const fixed = (obj) => ({ text, parts, ...obj })
    if (isStringNode(n)) return fixed({ kind: 'string', value: unquote(n.text), staticValue: unquote(n.text) })
    if (n.type === 'func_literal') {
      const id = ensureFunctionEntity(n, ctx, { name: 'callback@' + lineOf(n), kind: 'callback' })
      return fixed({ kind: 'func_literal', entityId: id, line: lineOf(n) })
    }
    if (n.type === 'identifier') {
      const meta = ctx.typeMetas?.get(n.text)
      return fixed({
        kind: 'identifier', name: n.text,
        localType: ctx.types?.get(n.text) || meta?.type || '',
        localRawType: ctx.rawTypes?.get(n.text) || meta?.rawType || '',
        localImportSource: meta?.importSource || '',
        localInit: ctx.varInits?.get(n.text) || '',
        ...initInfo(n.text, ctx, depth),
      })
    }
    if (n.type === 'selector_expression') {
      const d = describeSelector(n, ctx)
      return fixed({ kind: 'selector', obj: d.obj, field: d.field, importSource: d.importSource, isPackage: d.isPackage, baseType: d.baseType, baseRawType: d.baseRawType, fieldType: d.fieldType, fieldRawType: d.fieldRawType })
    }
    if (n.type === 'composite_literal' || (n.type === 'unary_expression' && n.namedChildren?.[0]?.type === 'composite_literal')) {
      const lit = n.type === 'composite_literal' ? n : n.namedChildren[0]
      const typeNode = lit.childForFieldName('type')
      const meta = qualifyTypeMeta(typeNode, typeNode?.text || '', ctx)
      const body = lit.childForFieldName('body') || lit.childForFieldName('literal_value') || (lit.namedChildren || []).find((x) => x.type === 'literal_value')
      const keyed = {}
      const values = []
      for (const el of body?.namedChildren || []) {
        if (el.type === 'keyed_element') {
          const elems = el.namedChildren || []
          const key = elems[0]?.text || ''
          if (key) keyed[key] = depth < 2 ? argInfo(elems[1], ctx, depth + 1) : { kind: 'other', text: truncate(elems[1]?.text || '', 120), parts: [] }
        } else {
          values.push(depth < 2 ? argInfo(el, ctx, depth + 1) : { kind: 'other', text: truncate(el?.text || '', 120), parts: [] })
        }
      }
      return fixed({ kind: 'composite', typeName: meta.type, rawType: meta.rawType, importSource: meta.importSource, keyed, values })
    }
    if (n.type === 'call_expression') {
      const callee = describeCallee(n.childForFieldName('function'))
      const callArgs = (n.childForFieldName('arguments')?.namedChildren || []).map((a) => depth < 2 ? argInfo(a, ctx, depth + 1) : { kind: 'other', text: truncate(a?.text || '', 120), parts: [] })
      const meta = inferTypeMeta(n, ctx)
      return fixed({ kind: 'call', callee, args: callArgs, typeName: meta.type, rawType: meta.rawType, importSource: meta.importSource })
    }
    if (n.type === 'unary_expression') {
      const op = n.children?.[0]?.type || ''
      if (op === '&') return fixed({ kind: 'unary', operand: argInfo(n.namedChildren?.[0], ctx, depth + 1) })
      return fixed({ kind: 'other' })
    }
    return fixed({ kind: 'other' })
  }

  function assignedNames(node) {
    let p = node.parent
    if (!p) return []
    if (p.type === 'expression_list') p = p.parent
    if (!p) return []
    if (p.type === 'short_var_declaration' || p.type === 'assignment_statement' || p.type === 'assignment_expression') {
      const leftNode = p.childForFieldName('left')
      const rightNode = p.childForFieldName('right')
      const lefts = leftNode?.type === 'expression_list' ? leftNode.namedChildren || [] : [leftNode].filter(Boolean)
      const rights = rightNode?.type === 'expression_list' ? rightNode.namedChildren || [] : [rightNode].filter(Boolean)
      const idx = rights.findIndex((x) => x && x.startIndex <= node.startIndex && x.endIndex >= node.endIndex)
      return idx >= 0 && lefts[idx]?.type === 'identifier' ? [lefts[idx].text] : []
    }
    if (p.type === 'var_spec') {
      const values = collectByType(p, 'expression_list')[0]?.namedChildren || []
      const idx = values.findIndex((x) => x.startIndex <= node.startIndex && x.endIndex >= node.endIndex)
      const names = (p.namedChildren || []).filter((x) => x.type === 'identifier')
      return idx >= 0 && names[idx] ? [names[idx].text] : []
    }
    return []
  }

  function buildCallSite(node, fn, args, ctx) {
    const line = lineOf(node)
    const col = node.startPosition?.column || 0
    const callee = describeCallee(fn)
    if (!callee) return null
    const describedArgs = args.map((a) => argInfo(a, ctx, 1))
    if (callee.kind === 'func') {
      return {
        id: 'call:' + relPath + ':' + line + ':' + col, file: relPath, line, col,
        enclosingFunction: ctx.currentFunction || null,
        kind: 'func', name: callee.name, field: null, text: truncate(node.text, 200),
        assignedTo: assignedNames(node), callee, receiver: null, root: null,
        chain: [{ field: callee.name, args: describedArgs, line }],
        args: describedArgs,
      }
    }
    if (callee.kind !== 'method' && callee.kind !== 'package') return null
    const chain = []
    let current = node
    let guard = 0
    while (current?.type === 'call_expression' && guard++ < 20) {
      const f = current.childForFieldName('function')
      if (f?.type !== 'selector_expression') break
      chain.push({
        field: f.childForFieldName('field')?.text || '',
        line: lineOf(current),
        args: (current.childForFieldName('arguments')?.namedChildren || []).map((a) => argInfo(a, ctx, 1)),
      })
      current = f.childForFieldName('operand')
    }
    if (!chain.length) return null
    const root = describeExpr(current, ctx)
    const outermostFn = fn?.type === 'selector_expression' ? fn : null
    const receiverNode = outermostFn ? outermostFn.childForFieldName('operand') : fn
    return {
      id: 'call:' + relPath + ':' + line + ':' + col, file: relPath, line, col,
      enclosingFunction: ctx.currentFunction || null,
      kind: callee.kind === 'package' ? 'package' : 'method',
      field: chain[0].field, name: null, text: truncate(node.text, 200),
      assignedTo: assignedNames(node), callee, receiver: describeExpr(receiverNode, ctx), root,
      chain, args: chain[0].args,
    }
  }

  function handleCall(node, ctx) {
    const fn = node.childForFieldName('function')
    const args = node.childForFieldName('arguments')?.namedChildren || []
    if (isOutermostCall(node)) {
      try {
        const site = buildCallSite(node, fn, args, ctx)
        if (site) callSites.push(site)
      } catch (e) { /* ignore single call-site extraction failure */ }
    }
    if (!ctx.currentFunction) return
    if (fn?.type === 'func_literal') {
      const id = ensureFunctionEntity(fn, ctx, { name: 'callback@' + lineOf(fn), kind: 'callback' })
      rawCalls.push({ src: ctx.currentFunction, targetId: id, short: '', line: lineOf(node), kind: 'callback', lang: 'go' })
      return
    }
    let callee = fn
    while (callee?.type === 'parenthesized_expression') callee = callee.namedChildren?.[0]
    if (!callee) return
    addCallbackEdges(node, args, ctx)
    if (callee.type === 'identifier') {
      const name = callee.text
      if (BUILTINS.has(name) || name === 'append') return
      rawCalls.push({ src: ctx.currentFunction, raw: name, short: name, line: lineOf(node), kind: 'func', lang: 'go' })
      return
    }
    if (callee.type === 'index_expression') {
      const generic = callee.childForFieldName('operand') || callee.namedChildren?.[0]
      if (generic?.type === 'identifier') {
        rawCalls.push({ src: ctx.currentFunction, raw: generic.text, short: generic.text, line: lineOf(node), kind: 'func', lang: 'go' })
      }
      return
    }
    if (callee.type !== 'selector_expression') return
    const field = callee.childForFieldName('field')?.text || ''
    if (!field || SKIP_CALL_FIELDS.has(field)) return
    if (handleRedis(node, callee, args, ctx)) return
    handleCacheWrapper(node, callee, args, ctx)
    const operand = callee.childForFieldName('operand')
    const operandText = operand?.text || ''
    if (operand?.type === 'identifier') {
      if (aliasToImport.has(operandText)) {
        if (!isLocalAlias(operandText)) return
        rawCalls.push({ src: ctx.currentFunction, raw: operandText + '.' + field, short: field, obj: operandText, importSource: aliasToImport.get(operandText), line: lineOf(node), kind: 'package', lang: 'go' })
        return
      }
      const receiverType = ctx.types?.get(operandText) || ''
      if (BUILTINS.has(field) || field === 'Error' || field === 'String') return
      rawCalls.push({ src: ctx.currentFunction, raw: operandText + '.' + field, short: field, obj: operandText, receiverVar: operandText, receiverType, receiverRawType: ctx.rawTypes?.get(operandText) || receiverType, line: lineOf(node), kind: 'method', lang: 'go' })
      return
    }
    if (operand?.type === 'selector_expression') {
      const base = operand.childForFieldName('operand')?.text || ''
      const fieldName = operand.childForFieldName('field')?.text || ''
      const baseType = base ? (ctx.types?.get(base) || '') : ''
      const structFields = baseType ? fieldTypes.get(baseType) : null
      const receiverType = structFields?.get(fieldName) || ''
      if (BUILTINS.has(field)) return
      rawCalls.push({ src: ctx.currentFunction, raw: operandText + '.' + field, short: field, obj: operandText, receiverVar: base, receiverType, receiverRawType: structFields?.get(fieldName + ':raw') || receiverType, line: lineOf(node), kind: 'method', lang: 'go' })
    }
  }

  function walk(node, ctx) {
    if (!node) return
    if (node.type === 'function_declaration') {
      const id = ensureFunctionEntity(node, ctx)
      const scope = enterScope(node, ctx)
      walkChildren(node, { ...scope, currentFunction: id })
      return
    }
    if (node.type === 'method_declaration') {
      const id = ensureMethodEntity(node, ctx)
      const receiver = receiverTypeOf(node)
      const scope = enterScope(node, ctx, receiver)
      walkChildren(node, { ...scope, currentFunction: id })
      return
    }
    if (node.type === 'func_literal') {
      const scope = enterScope(node, ctx)
      if (nodeEntity.has(nodeKey(node))) {
        const id = nodeEntity.get(nodeKey(node))
        walkChildren(node, { ...scope, currentFunction: id })
        return
      }
      const name = `callback@${lineOf(node)}`
      const id = ensureFunctionEntity(node, ctx, { name, kind: 'callback' })
      walkChildren(node, { ...scope, currentFunction: id })
      return
    }
    if (node.type === 'short_var_declaration' || node.type === 'var_declaration') {
      updateTypes(node, ctx)
      updatePatterns(node, ctx)
      updateValueParts(node, ctx)
    } else if (node.type === 'assignment_expression' || node.type === 'assignment_statement') {
      updatePatterns(node, ctx)
      updateValueParts(node, ctx)
      updateAssignTypes(node, ctx)
    } else if (node.type === 'call_expression') {
      handleCall(node, ctx)
    } else if (isStringNode(node)) {
      handleSql(unquote(node.text), { ...ctx, line: lineOf(node) })
    }
    walkChildren(node, ctx)
  }

  function walkChildren(node, ctx) {
    for (const child of node.namedChildren || []) {
      if (child.type === 'import_declaration' || child.type === 'type_declaration') continue
      walk(child, ctx)
    }
  }

  if (collectOnly) {
    if (tree) tree.delete()
    return {
      relPath,
      language: 'go',
      packageName,
      packageDir: path.posix.dirname(relPath),
      decls,
      parseError,
      file: null,
      entities: [],
      edges: [],
      rawCalls: [],
      callSites: [],
      rawTriggers: [],
      rawResources: [],
      rawExtends: [],
      imports,
      exports: [],
    }
  }

  if (root) {
    const rootTypes = new Map()
    const rootRawTypes = new Map()
    const rootTypeMetas = new Map()
    for (const [name, v] of sharedPkgVars) {
      if (v.type) rootTypes.set(name, v.type)
      if (v.rawType || v.type) rootRawTypes.set(name, v.rawType || v.type)
      const raw = v.rawType || v.type || ''
      const m = /^\*?\s*(?:\[\])?\*?\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)$/.exec(raw.trim())
      rootTypeMetas.set(name, { type: v.type || '', rawType: raw, importSource: m ? (aliasToImport.get(m[1]) || '') : '' })
    }
    walk(root, {
      currentFunction: null,
      types: rootTypes,
      rawTypes: rootRawTypes,
      typeMetas: rootTypeMetas,
      valueParts: new Map(),
      varInits: new Map(),
      varInitNodes: new Map(),
      valuePatterns: new Map(),
      topicVars: new Map(),
      topicLists: new Map(),
    })
    if (root.hasError?.()) parseError = parseError || 'syntax error'
    tree.delete()
  }

  const fileEntity = {
    id: fileId,
    type: 'file',
    name: relPath,
    file_path: relPath,
    start_line: 1,
    end_line: lines.length,
    attrs: {
      ext,
      language: 'go',
      package: packageName,
      packageDir: path.posix.dirname(relPath),
      lines: lines.length,
      size: Buffer.byteLength(source),
      isTest: relPath.endsWith('_test.go'),
      isGenerated: /Code generated .* DO NOT EDIT/.test(source.slice(0, 3000)) ||
        /(^|\/)(kitex_gen|generated)(\/|$)/.test(relPath) ||
        /\.pb\.go$/.test(relPath),
      parseError: parseError || null,
      imports: imports.map((i) => ({ source: i.source, kind: i.kind })),
      exports: exportsList,
    },
    summary: '',
    confidence: 'high',
    source: 'ast',
    updated_at: now,
  }

  return {
    relPath,
    language: 'go',
    packageName,
    packageDir: path.posix.dirname(relPath),
    file: fileEntity,
    entities: [...entities.values()],
    edges,
    rawCalls,
    callSites,
    rawTriggers,
    rawResources,
    rawExtends: [],
    imports,
    exports: exportsList,
    decls,
    parseError,
  }
}
