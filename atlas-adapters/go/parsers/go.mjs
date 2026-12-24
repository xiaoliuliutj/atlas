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

const ROUTE_FIELDS = new Set([...HTTP_VERBS.keys(), 'Handle', 'HandleFunc', 'Method', 'AddRoute'])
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

const GORM_READ = new Set([
  'Find', 'First', 'Take', 'Last', 'Scan', 'ScanRows', 'Count', 'Pluck', 'Row', 'Rows',
  'FirstOrCreate', 'FirstOrInit', 'FindInBatches',
])
const GORM_WRITE = new Set([
  'Create', 'CreateInBatches', 'Save', 'Update', 'Updates', 'UpdateColumn', 'UpdateColumns',
  'Delete', 'DeleteInBatches', 'Exec',
])
const GORM_CHAIN = new Set([
  ...GORM_READ, ...GORM_WRITE, 'Table', 'Model', 'Where', 'Or', 'Not', 'WithContext', 'Joins',
  'Preload', 'Select', 'Omit', 'Limit', 'Offset', 'Order', 'Group', 'Having', 'Raw', 'Unscoped',
  'Debug', 'Session', 'Transaction', 'Begin', 'Commit', 'Rollback', 'Attrs', 'Assign', 'Clauses',
  'Distinct', 'Scopes', 'Error', 'Association', 'SavePoint', 'RollbackTo',
])

const KAFKA_PRODUCE = new Set([
  'WriteMessages', 'SendMessage', 'SendMessages', 'SendMessageSync', 'Produce', 'Send', 'SendSync',
  'SendAsync', 'Publish', 'Push', 'ProduceSync', 'ProduceAsync', 'Enqueue', 'SyncSend',
])
const KAFKA_CONSUME = new Set([
  'ReadMessage', 'ReadMessageContext', 'ReadBatch', 'FetchMessage', 'SubscribeTopics', 'Subscribe',
  'SubscribeTopic', 'Consume', 'ConsumeClaim', 'ConsumeMessage', 'ConsumeTopic', 'Poll', 'PollFetches',
  'Receive', 'ReceiveMessage', 'Listen',
])
const KAFKA_ADMIN = new Set(['CreateTopic', 'CreateTopics', 'SetWriter', 'SetProducer', 'CreatePartitions'])
const MQ_NAME_RE = /kafka|sarama|pulsar|rocketmq|messagebus|message_bus|eventbus|event_bus|producer|consumer|broker|writer|reader|mq/i
const CACHE_RECEIVER_RE = /cache|redis|rdb/i
const CRON_FIELDS = new Set(['AddFunc', 'AddJob', 'Schedule', 'CronJob', 'Do'])
const CRON_BUILDERS = /(^|\.)(Every|Cron|Every1|CronJob)\b/i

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
    } else if (node.type === 'assignment_expression') {
      pairs.push([node.childForFieldName('left'), node.childForFieldName('right')])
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

  function gormModelFromArg(arg, ctx) {
    const typeNode = arg?.type === 'unary_expression'
      ? collectByType(arg, 'composite_literal')[0]?.childForFieldName('type')
      : arg?.type === 'composite_literal' ? arg.childForFieldName('type') : null
    if (typeNode) {
      const expr = typeNode.text || ''
      const model = typeNode.type === 'qualified_type'
        ? typeNode.childForFieldName('name')?.text || lastSegment(expr)
        : lastSegment(expr)
      const qualifier = typeNode.type === 'qualified_type'
        ? typeNode.childForFieldName('package')?.text || ''
        : ''
      if (model && !PRIMITIVE_TYPES.has(model)) return { model, qualifier, expr }
    }
    const base = arg?.type === 'identifier'
      ? arg.text
      : (arg?.type === 'unary_expression' ? arg.namedChildren?.[0]?.text : '')
    if (base) {
      const t = ctx.types?.get(base) || ''
      if (t && !PRIMITIVE_TYPES.has(t)) return { model: t, qualifier: '', expr: base }
    }
    if (arg?.type === 'call_expression') {
      const inferred = inferType(arg, ctx)
      if (inferred && !PRIMITIVE_TYPES.has(inferred)) return { model: inferred, qualifier: '', expr: arg.text }
    }
    return null
  }

  function gormTableFromCall(tableCall, ctx) {
    const tableArgs = tableCall.call.childForFieldName('arguments')?.namedChildren || []
    const arg = tableArgs[0]
    if (!arg) return null
    const lit = staticString(arg, ctx)
    if (lit) return { table: lit }
    if (arg.type === 'call_expression') {
      const fn = arg.childForFieldName('function')
      const fnField = fn?.type === 'selector_expression' ? fn.childForFieldName('field')?.text : ''
      if (fnField === 'TableName') {
        const receiver = fn.childForFieldName('operand')
        let receiverType = ''
        if (receiver?.type === 'identifier') receiverType = ctx.types?.get(receiver.text) || ''
        else if (receiver?.type === 'unary_expression') receiverType = inferType(receiver, ctx)
        if (receiverType && !PRIMITIVE_TYPES.has(receiverType)) return { model: receiverType, expr: arg.text }
      }
      return { expr: arg.text, low: true }
    }
    if (arg.type === 'identifier' || arg.type === 'selector_expression') {
      return {
        constRef: {
          obj: arg.type === 'selector_expression' ? arg.childForFieldName('operand')?.text || '' : '',
          name: arg.type === 'selector_expression' ? arg.childForFieldName('field')?.text || '' : arg.text,
        },
      }
    }
    return null
  }

  /** 记录 GORM 链式变量（q := db.Model(&X{}) / q := db.Table("t")），后续 q.Where(...).Updates(...) 可继承表/模型 */
  function rememberGormVars(node, ctx) {
    if (!ctx.gormVars) return
    for (const [nameNode, value] of declPairs(node)) {
      if (nameNode?.type !== 'identifier' || value?.type !== 'call_expression') continue
      const chain = chainCalls(value)
      if (!chain.length) continue
      const fields = chain.map((c) => c.field)
      if (fields.some((f) => GORM_READ.has(f) || GORM_WRITE.has(f))) continue
      const tableCall = chain.find((c) => c.field === 'Table')
      const modelCall = chain.find((c) => c.field === 'Model')
      if (tableCall) {
        const t = gormTableFromCall(tableCall, ctx)
        if (t) ctx.gormVars.set(nameNode.text, t)
        continue
      }
      if (modelCall) {
        const modelArgs = modelCall.call.childForFieldName('arguments')?.namedChildren || []
        const m = gormModelFromArg(modelArgs[0], ctx)
        if (m) ctx.gormVars.set(nameNode.text, m)
        continue
      }
      const innermost = chain[chain.length - 1]
      const rootOp = innermost.call.childForFieldName('function')?.childForFieldName('operand')
      if (rootOp?.type === 'identifier' && ctx.gormVars.has(rootOp.text)) {
        ctx.gormVars.set(nameNode.text, ctx.gormVars.get(rootOp.text))
      }
    }
  }

  function emitStoredGormTarget(info, relation, line, ctx) {
    if (!info) return
    if (info.table) addRawResource('table', relation, ctx.currentFunction, { type: 'literal', pattern: info.table }, { source: 'gorm' }, line, 'high')
    else if (info.model) addRawResource('table', relation, ctx.currentFunction, { type: 'tableModel', model: info.model, qualifier: info.qualifier || '', expr: info.expr || '' }, { source: 'gorm' }, line, 'medium')
    else if (info.constRef) addRawResource('table', relation, ctx.currentFunction, { type: 'const', ...info.constRef }, { source: 'gorm' }, line, 'medium')
    else if (info.expr) addRawResource('table', relation, ctx.currentFunction, { type: 'expr', expr: info.expr }, { source: 'gorm' }, line, 'low')
  }

  function handleGorm(node, callee, args, ctx) {
    if (callee.type !== 'selector_expression') return false
    const field = callee.childForFieldName('field')?.text || ''
    if (!GORM_CHAIN.has(field)) return false
    if (!isOutermostCall(node)) return true
    const chain = chainCalls(node)
    const fields = chain.map((item) => item.field)
    const tableCall = chain.find((item) => item.field === 'Table')
    const modelCall = chain.find((item) => item.field === 'Model')
    const relation = fields.some((name) => GORM_WRITE.has(name)) ? 'writes' : 'reads'
    const srcLine = lineOf(node)

    if (!tableCall && !modelCall) {
      if (!(GORM_READ.has(fields[0]) || GORM_WRITE.has(fields[0]))) return false
      const innermost = chain[chain.length - 1]
      const rootOp = innermost?.call.childForFieldName('function')?.childForFieldName('operand')
      if (rootOp?.type === 'identifier' && ctx.gormVars?.has(rootOp.text)) {
        emitStoredGormTarget(ctx.gormVars.get(rootOp.text), relation, srcLine, ctx)
        return true
      }
      for (const arg of args) {
        const m = gormModelFromArg(arg, ctx)
        if (m) addRawResource('table', relation, ctx.currentFunction, { type: 'tableModel', ...m }, { source: 'gorm' }, srcLine, 'medium')
      }
      return true
    }
    if (tableCall) {
      const t = gormTableFromCall(tableCall, ctx)
      if (t?.table) addRawResource('table', relation, ctx.currentFunction, { type: 'literal', pattern: t.table }, { source: 'gorm' }, srcLine, 'high')
      else if (t?.model) addRawResource('table', relation, ctx.currentFunction, { type: 'tableMethod', model: t.model, expr: t.expr }, { source: 'gorm' }, srcLine, 'medium')
      else if (t?.constRef) addRawResource('table', relation, ctx.currentFunction, { type: 'const', ...t.constRef }, { source: 'gorm' }, srcLine, 'medium')
      else if (t?.expr) addRawResource('table', relation, ctx.currentFunction, { type: 'expr', expr: t.expr }, { source: 'gorm' }, srcLine, 'low')
    }
    if (modelCall) {
      const modelArgs = modelCall.call.childForFieldName('arguments')?.namedChildren || []
      const m = gormModelFromArg(modelArgs[0], ctx)
      if (m) addRawResource('table', relation, ctx.currentFunction, { type: 'tableModel', ...m }, { source: 'gorm' }, srcLine, 'medium')
    }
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

  function handleKafka(node, callee, args, ctx) {
    if (callee.type !== 'selector_expression') return false
    const field = callee.childForFieldName('field')?.text || ''
    const info = receiverInfo(callee, ctx)
    const mqReceiver = MQ_NAME_RE.test(info.name || '') || MQ_NAME_RE.test(info.rawType || '') || MQ_NAME_RE.test(info.type || '')
    if (!mqReceiver) return false

    let relation = ''
    if (KAFKA_ADMIN.has(field)) relation = 'creates'
    else if (KAFKA_PRODUCE.has(field)) relation = 'produces'
    else if (KAFKA_CONSUME.has(field)) relation = 'consumes'
    else return false
    if (relation === 'creates') return true

    const topics = []
    const topicSeen = new Set()
    const pushPattern = (p) => {
      if (!p) return
      const key = p.template || `${p.pattern}|${p.ref ? `${p.ref.obj}.${p.ref.name}` : ''}|${(p.refs || []).map((r) => `${r.obj}.${r.name}`).join(',')}`
      if (topicSeen.has(key)) return
      topicSeen.add(key)
      topics.push(p)
    }
    if (ctx.topicLists?.has(info.name)) for (const p of ctx.topicLists.get(info.name)) pushPattern(p)
    for (const arg of args) {
      const fromKeyed = topicsFromNode(arg, ctx)
      if (fromKeyed.length) { for (const p of fromKeyed) pushPattern(p); continue }
      if (arg?.type === 'identifier' && ctx.topicLists?.has(arg.text)) {
        for (const p of ctx.topicLists.get(arg.text)) pushPattern(p)
        continue
      }
      if (arg?.type === 'composite_literal') {
        for (const p of patternsOfValue(arg, ctx)) pushPattern(p)
      }
    }
    if (!topics.length) {
      for (const arg of args) {
        const p = patternOf(arg, ctx)
        if (!p || !p.pattern || p.pattern === '*' || p.pattern.includes('*') || p.template) continue
        // 排除 group id / 并发数 / 分区数 / 超时等配置参数，只取第一个 topic 名
        const argName = arg?.type === 'identifier'
          ? arg.text
          : (arg?.type === 'selector_expression' ? (arg.childForFieldName('field')?.text || '') : '')
        if (argName && /(group|consumer_?num|partition|chan_?cap|timeout|retry|backoff|interval|batch|buffer)/i.test(argName)) continue
        pushPattern(p)
        break
      }
    }
    if (!topics.length) return true

    let handlerTargetId = null
    let handlerReceiverType = ''
    let handlerRef = null
    if (relation === 'consumes') {
      for (const rawArg of args) {
        let arg = rawArg
        while (arg && (arg.type === 'variadic_argument' || arg.type === 'parenthesized_expression')) arg = arg.namedChildren?.[0]
        if (!arg) continue
        if (arg.type === 'func_literal') {
          handlerTargetId = ensureFunctionEntity(arg, ctx, { name: `callback@${lineOf(arg)}`, kind: 'callback' })
        } else if (arg.type === 'composite_literal' || arg.type === 'unary_expression') {
          const lit = arg.type === 'composite_literal' ? arg : collectByType(arg, 'composite_literal')[0]
          if (lit) handlerReceiverType = cleanTypeName(lit.childForFieldName('type')) || handlerReceiverType
        } else if (arg.type === 'selector_expression') {
          const f = arg.childForFieldName('field')?.text || ''
          const op = arg.childForFieldName('operand')
          if (op?.type === 'identifier' && aliasToImport.has(op.text)) handlerRef = { obj: op.text, name: f, kind: 'package' }
          else if (op?.type === 'identifier' && ctx.types?.get(op.text)) {
            handlerRef = { obj: op.text, name: f, kind: 'method', receiverType: ctx.types.get(op.text) }
          }
        } else if (arg.type === 'identifier' && /handler|consumer|listener|processor/i.test(arg.text)) {
          handlerRef = { obj: '', name: arg.text, kind: 'func' }
        }
      }
    }
    const attrs = { source: 'kafka', method: field }
    if (handlerTargetId) attrs.handlerTargetId = handlerTargetId
    if (handlerReceiverType) attrs.handlerReceiverType = handlerReceiverType
    if (handlerRef) attrs.handlerRef = handlerRef
    for (const p of topics) {
      addRawResource('topic', relation, ctx.currentFunction, {
        type: p.template ? 'template' : (p.ref ? 'ref' : 'literal'),
        pattern: p.pattern,
        template: p.template,
        refs: p.refs,
        ref: p.ref,
      }, attrs, lineOf(node), 'medium')
    }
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
              const fieldName = field.childForFieldName('name')?.text || ''
              const fieldType = field.childForFieldName('type')?.text || ''
              if (!fieldName) continue
              fields += 1
              map.set(fieldName, cleanTypeName(field.childForFieldName('type')))
              if (fieldType) map.set(`${fieldName}:raw`, fieldType)
            }
            if (map.size) {
              fieldTypes.set(name, map)
              decls.fields.push([name, map])
            }
          } else if (typeNode?.type === 'interface_type') {
            kind = 'interface'
            fields = collectByType(typeNode, 'method_elem').length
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
            if (type || rawType) decls.pkgVars.push([names[i], { type: type || rawType, rawType: rawType || type }])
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
    if (!types) return
    if (node.type === 'short_var_declaration') {
      const left = node.childForFieldName('left')
      const right = node.childForFieldName('right')
      const names = left?.namedChildren || []
      const values = right?.namedChildren || []
      for (let i = 0; i < names.length; i += 1) {
        if (names[i]?.type !== 'identifier') continue
        const inferred = inferType(values[i], ctx)
        if (inferred) {
          types.set(names[i].text, inferred)
          if (rawTypes) rawTypes.set(names[i].text, inferred)
        }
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
          const type = declared ? cleanTypeName(declared) : inferType(values[i], ctx)
          if (type) {
            types.set(names[i], type)
            if (rawTypes) rawTypes.set(names[i], rawDeclared || type)
          }
        }
      }
    }
  }

  function enterScope(node, ctx, receiver = null) {
    const types = new Map(ctx.types || [])
    const rawTypes = new Map(ctx.rawTypes || [])
    for (const param of parameterInfo(node.childForFieldName('parameters'))) {
      if (!param.name) continue
      rawTypes.set(param.name, param.type)
      types.set(param.name, cleanTypeText(param.type))
    }
    if (receiver?.name) {
      rawTypes.set(receiver.name, receiver.rawType || receiver.type || '')
      types.set(receiver.name, receiver.type || '')
    }
    return {
      ...ctx,
      types,
      rawTypes,
      valuePatterns: new Map(ctx.valuePatterns || []),
      topicVars: new Map(ctx.topicVars || []),
      topicLists: new Map(ctx.topicLists || []),
      gormVars: new Map(ctx.gormVars || []),
    }
  }

  function groupPrefixFrom(expr, ctx) {
    if (!expr || expr.type !== 'call_expression') return ''
    const fn = expr.childForFieldName('function')
    if (fn?.type !== 'selector_expression') return ''
    const field = fn.childForFieldName('field')?.text || ''
    const operand = fn.childForFieldName('operand')
    const args = expr.childForFieldName('arguments')?.namedChildren || []
    if (['Default', 'New', 'NewRouter', 'NewServer', 'NewEngine'].includes(field)) return ''
    if (field !== 'Group' && field !== 'Route') {
      // 链式中间件：x.Group("/info").Use(mw) 仍是同一分组，继续向内层解析
      if (operand?.type === 'call_expression') return groupPrefixFrom(operand, ctx)
      return ''
    }
    const seg = staticString(args[0], ctx)
    if (!seg) return ''
    let prefix = groups.get(operand?.text || '')
    if (prefix === undefined && operand?.type === 'call_expression') {
      prefix = groupPrefixFrom(operand, ctx)
    }
    return joinRoutePath(prefix || '', seg)
  }

  function rememberGroupAssign(name, expr, ctx) {
    if (!name || !expr) return
    const prefix = groupPrefixFrom(expr, ctx)
    if (prefix) groups.set(name, prefix)
  }

  function rememberGroups(node, ctx) {
    if (node.type === 'short_var_declaration') {
      const left = node.childForFieldName('left')?.namedChildren || []
      const right = node.childForFieldName('right')?.namedChildren || []
      if (left.length === 1 && left[0].type === 'identifier') {
        rememberGroupAssign(left[0].text, right[0], ctx)
      }
      return
    }
    if (node.type === 'assignment_expression') {
      const left = node.childForFieldName('left')
      const right = node.childForFieldName('right')
      if (left?.type === 'identifier') rememberGroupAssign(left.text, right, ctx)
      return
    }
    if (node.type === 'var_declaration') {
      for (const spec of collectByType(node, 'var_spec')) {
        const names = (spec.namedChildren || []).filter((n) => n.type === 'identifier')
        const values = collectByType(spec, 'expression_list')[0]?.namedChildren || []
        for (let i = 0; i < names.length && i < values.length; i += 1) {
          rememberGroupAssign(names[i].text, values[i], ctx)
        }
      }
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

  function handlerInfo(argNode, ctx, method, routePath) {
    let node = argNode
    while (node) {
      if (node.type === 'parenthesized_expression' || node.type === 'variadic_argument') {
        node = node.namedChildren?.[0]
        continue
      }
      if (node.type === 'call_expression') {
        const fn = node.childForFieldName('function')
        const fnName = fn?.type === 'identifier' ? fn.text : fn?.type === 'selector_expression'
          ? fn.childForFieldName('field')?.text
          : ''
        const args = node.childForFieldName('arguments')?.namedChildren || []
        if (fnName === 'append') {
          node = args[args.length - 1]
          continue
        }
        if (fnName === 'HandlerFunc') {
          node = args[0]
          continue
        }
        if (args.length) {
          node = args[args.length - 1]
          continue
        }
      }
      break
    }
    if (!node) return null
    if (node.type === 'func_literal') {
      const name = `handler ${method} ${routePath}`
      return { node, name }
    }
    if (node.type === 'identifier') return { name: node.text, kind: 'func' }
    if (node.type === 'selector_expression') {
      const field = node.childForFieldName('field')?.text || ''
      const operand = node.childForFieldName('operand')
      if (!field) return null
      if (operand?.type === 'identifier' && aliasToImport.has(operand.text)) {
        return { name: field, obj: operand.text, kind: 'package' }
      }
      if (operand?.type === 'identifier') {
        return {
          name: field,
          obj: operand.text,
          kind: 'method',
          receiverType: ctx.types?.get(operand.text) || '',
          receiverRawType: ctx.rawTypes?.get(operand.text) || '',
        }
      }
      if (operand?.type === 'selector_expression') {
        const base = operand.childForFieldName('operand')?.text || ''
        const f = operand.childForFieldName('field')?.text || ''
        const baseType = base ? (ctx.types?.get(base) || '') : ''
        const rt = baseType ? (fieldTypes.get(baseType)?.get(f) || '') : ''
        return { name: field, obj: operand.text, kind: 'method', receiverType: rt }
      }
      return { name: field, obj: operand?.text || '', kind: 'method', receiverType: '' }
    }
    if (node.type === 'composite_literal' || node.type === 'unary_expression') {
      const lit = node.type === 'composite_literal' ? node : collectByType(node, 'composite_literal')[0]
      if (lit) {
        const typeName = cleanTypeName(lit.childForFieldName('type'))
        if (typeName) return { name: 'Run', obj: typeName, kind: 'method', receiverType: typeName }
      }
    }
    return null
  }

  function handleRoute(node, fn, args, ctx) {
    if (fn?.type !== 'selector_expression') return false
    const field = fn.childForFieldName('field')?.text || ''
    if (!ROUTE_FIELDS.has(field)) return false
    const operandNode = fn.childForFieldName('operand')
    const operandText = operandNode?.text || ''

    let method = ''
    let pathText = ''
    let handlerArgs = []
    const arg0 = args[0] ? staticString(args[0], ctx) : ''
    const arg1 = args[1] ? staticString(args[1], ctx) : ''
    // gin 等框架的分组路由允许相对路径（如 group.GET("register", handler)）；仅当接收者像路由/分组时才放宽，避免误判 zap.Any("x", ...) 之类
    const pathLike = (s) => !!s && !/\s/.test(s) && (s.startsWith('/') || /^[A-Za-z0-9_\-.$\{\}:*]+(\/[A-Za-z0-9_\-.$\{\}:*]+)*$/.test(s))
    const routerLike = groups.has(operandText)
      || (operandNode?.type === 'call_expression' && !!groupPrefixFrom(operandNode, ctx))
      || /^(r|h|g|mux|router|routers|engine|group|groups|server|app|api|v\d+)$/i.test(operandText)
      || /(router|group|engine|mux|hertz)/i.test(operandText)
    const routed = (s) => pathLike(s) && (s.startsWith('/') || routerLike)
    if (HTTP_VERBS.has(field) && routed(arg0)) {
      method = HTTP_VERBS.get(field)
      pathText = arg0
      handlerArgs = args.slice(1)
    } else if (field === 'Handle' && args[0] && HTTP_VERBS.has(arg0.toUpperCase()) && routed(arg1)) {
      method = arg0.toUpperCase()
      pathText = arg1
      handlerArgs = args.slice(2)
    } else if (field === 'HandleFunc' && routed(arg0)) {
      method = 'ANY'
      pathText = arg0
      handlerArgs = args.slice(1)
    } else if (field === 'Method' && args[0] && HTTP_VERBS.has(arg0.toUpperCase()) && routed(arg1)) {
      method = arg0.toUpperCase()
      pathText = arg1
      handlerArgs = args.slice(2)
    } else if (field === 'AddRoute' && args[0] && routed(arg1)) {
      method = arg0.toUpperCase()
      pathText = arg1
      handlerArgs = args.slice(2)
    } else if (field === 'Handle' && !args[1] && routed(arg0)) {
      method = 'ANY'
      pathText = arg0
      handlerArgs = args.slice(1)
    } else {
      return false
    }

    let prefix = groups.get(operandText)
    if (prefix === undefined && operandNode?.type === 'call_expression') {
      prefix = groupPrefixFrom(operandNode, ctx)
    }
    const routePath = joinRoutePath(prefix || '', pathText)
    const line = lineOf(node)
    let endpointId = `endpoint:${relPath}#${method} ${routePath}`
    if (entities.has(endpointId)) endpointId = `${endpointId}@${line}`
    const handler = handlerArgs.length ? handlerInfo(handlerArgs[handlerArgs.length - 1], ctx, method, routePath) : null
    addEntity('endpoint', `${method} ${routePath}`, node, {
      method,
      path: routePath,
      framework: 'go',
      handlerName: handler?.name || null,
      line,
      confidence: 'medium',
      summary: `${method} ${routePath}`,
    }, endpointId)

    const trig = {
      endpoint: endpointId,
      name: handler?.name || '',
      obj: handler?.obj || '',
      kind: handler?.kind || 'func',
      receiverType: handler?.receiverType || '',
      file: relPath,
      line,
      lang: 'go',
      via: 'route',
    }
    if (handler?.node) {
      const handlerId = ensureFunctionEntity(handler.node, ctx, { name: handler.name, kind: 'handler' })
      addEdge({ src: endpointId, relation: 'biz_route', dst: handlerId, attrs: { line, via: 'route' }, confidence: 'medium' })
      trig.name = handler.name
      trig.targetId = handlerId
    }
    if (trig.name) rawTriggers.push(trig)
    return true
  }

  /** cron 注册（robfig/cron: AddFunc/AddJob/Schedule；gocron: Every(...).Do(fn)）→ 调度入口 */
  function handleCron(node, callee, args, ctx) {
    if (callee?.type !== 'selector_expression') return false
    const field = callee.childForFieldName('field')?.text || ''
    if (!CRON_FIELDS.has(field)) return false
    const operand = callee.childForFieldName('operand')
    const operandText = operand?.text || ''
    if (field === 'Do' && !CRON_BUILDERS.test(operandText) && !/gocron/i.test(operandText)) return false
    if (field !== 'Do' && !/cron|schedul|task/i.test(operandText) && !CRON_FIELDS.has(field)) return false

    let schedule = ''
    let fnArg = null
    if (field === 'Do') {
      schedule = 'gocron'
      fnArg = args[0] || null
    } else if (field === 'AddFunc' || field === 'AddJob' || field === 'Schedule') {
      if (args.length >= 2) {
        schedule = staticString(args[0], ctx) || 'cron'
        fnArg = args[args.length - 1]
      } else {
        schedule = 'cron'
        fnArg = args[0] || null
      }
    }
    if (!fnArg) return false
    const handler = handlerInfo(fnArg, ctx, 'CRON', schedule)
    if (!handler) return false
    if (handler.node) handler.name = 'cronJob'
    const line = lineOf(node)
    const trig = {
      endpoint: `cron:${relPath}#${schedule}#${handler.name || 'job'}@${line}`,
      schedule,
      name: handler.name || '',
      obj: handler.obj || '',
      kind: handler.kind || 'func',
      receiverType: handler.receiverType || '',
      file: relPath,
      line,
      lang: 'go',
      via: 'cron',
    }
    if (handler.node) {
      const handlerId = ensureFunctionEntity(handler.node, ctx, { name: handler.name, kind: 'job' })
      trig.targetId = handlerId
    }
    rawTriggers.push(trig)
    return true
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

  function handleCall(node, ctx) {
    const fn = node.childForFieldName('function')
    const args = node.childForFieldName('arguments')?.namedChildren || []
    const route = handleRoute(node, fn, args, ctx)
    if (!ctx.currentFunction) return
    if (fn?.type === 'func_literal') {
      const id = ensureFunctionEntity(fn, ctx, { name: `callback@${lineOf(fn)}`, kind: 'callback' })
      rawCalls.push({ src: ctx.currentFunction, targetId: id, short: '', line: lineOf(node), kind: 'callback', lang: 'go' })
      return
    }
    if (route) return

    let callee = fn
    while (callee?.type === 'parenthesized_expression') callee = callee.namedChildren?.[0]
    if (!callee) return
    if (callee.type === 'selector_expression' && handleCron(node, callee, args, ctx)) return
    addCallbackEdges(node, args, ctx)
    if (callee.type === 'identifier') {
      const name = callee.text
      if (BUILTINS.has(name) || name === 'append') return
      rawCalls.push({
        src: ctx.currentFunction,
        raw: name,
        short: name,
        line: lineOf(node),
        kind: 'func',
        lang: 'go',
      })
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
    if (!field || route || SKIP_CALL_FIELDS.has(field)) return

    if (handleGorm(node, callee, args, ctx)) return
    if (handleRedis(node, callee, args, ctx)) return
    const kafkaHandled = handleKafka(node, callee, args, ctx)
    handleCacheWrapper(node, callee, args, ctx)
    if (kafkaHandled && ['WriteMessages', 'SendMessage', 'SendMessages', 'Produce', 'ReadMessage', 'FetchMessage', 'SubscribeTopics'].includes(field)) return

    const operand = callee.childForFieldName('operand')
    const operandText = operand?.text || ''
    if (operand?.type === 'identifier') {
      if (aliasToImport.has(operandText)) {
        if (!isLocalAlias(operandText)) return
        rawCalls.push({
          src: ctx.currentFunction,
          raw: `${operandText}.${field}`,
          short: field,
          obj: operandText,
          importSource: aliasToImport.get(operandText),
          line: lineOf(node),
          kind: 'package',
          lang: 'go',
        })
        return
      }
      const receiverType = ctx.types?.get(operandText) || ''
      if (BUILTINS.has(field) || field === 'Error' || field === 'String') return
      rawCalls.push({
        src: ctx.currentFunction,
        raw: `${operandText}.${field}`,
        short: field,
        obj: operandText,
        receiverVar: operandText,
        receiverType,
        receiverRawType: ctx.rawTypes?.get(operandText) || receiverType,
        line: lineOf(node),
        kind: 'method',
        lang: 'go',
      })
      return
    }
    if (operand?.type === 'selector_expression') {
      const base = operand.childForFieldName('operand')?.text || ''
      const fieldName = operand.childForFieldName('field')?.text || ''
      const baseType = base ? (ctx.types?.get(base) || '') : ''
      const structFields = baseType ? fieldTypes.get(baseType) : null
      const receiverType = structFields?.get(fieldName) || ''
      if (BUILTINS.has(field)) return
      rawCalls.push({
        src: ctx.currentFunction,
        raw: `${operandText}.${field}`,
        short: field,
        obj: operandText,
        receiverVar: base,
        receiverType,
        receiverRawType: structFields?.get(`${fieldName}:raw`) || receiverType,
        line: lineOf(node),
        kind: 'method',
        lang: 'go',
      })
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
      rememberGroups(node, ctx)
      rememberGormVars(node, ctx)
    } else if (node.type === 'assignment_expression') {
      updatePatterns(node, ctx)
      rememberGroups(node, ctx)
      rememberGormVars(node, ctx)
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
    for (const [name, v] of sharedPkgVars) {
      if (v.type) rootTypes.set(name, v.type)
      if (v.rawType || v.type) rootRawTypes.set(name, v.rawType || v.type)
    }
    walk(root, {
      currentFunction: null,
      types: rootTypes,
      rawTypes: rootRawTypes,
      valuePatterns: new Map(),
      topicVars: new Map(),
      topicLists: new Map(),
      gormVars: new Map(),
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
    rawTriggers,
    rawResources,
    rawExtends: [],
    imports,
    exports: exportsList,
    parseError,
  }
}
