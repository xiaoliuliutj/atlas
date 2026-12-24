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

const GORM_READ = new Set(['Find', 'First', 'Take', 'Last', 'Scan', 'Count', 'Pluck', 'Row', 'Rows'])
const GORM_WRITE = new Set(['Create', 'CreateInBatches', 'Save', 'Update', 'Updates', 'Delete', 'DeleteInBatches', 'Exec'])
const GORM_CHAIN = new Set([
  ...GORM_READ, ...GORM_WRITE, 'Table', 'Model', 'Where', 'Or', 'Not', 'WithContext', 'Joins',
  'Preload', 'Select', 'Omit', 'Limit', 'Offset', 'Order', 'Group', 'Having', 'Raw', 'Unscoped',
  'Debug', 'Session', 'Transaction', 'Begin', 'Commit', 'Rollback', 'Attrs', 'Assign', 'Clauses',
  'Distinct', 'Scopes', 'Error', 'Association',
])

const KAFKA_PRODUCE = new Set(['WriteMessages', 'SendMessage', 'SendMessages', 'Produce'])
const KAFKA_CONSUME = new Set(['ReadMessage', 'FetchMessage', 'SubscribeTopics', 'Consume', 'ReadMessageContext'])
const KAFKA_ADMIN = new Set(['CreateTopic', 'CreateTopics', 'SetWriter', 'CreatePartitions'])
const MQ_RECEIVER_RE = /(^|\.)(mq|kafka|producer|consumer|writer|reader|broker|messagebus|message_bus)$/i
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
  const a = String(prefix || '').replace(/\/+$/, '')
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

export function parseGoSource({ relPath, source, ext = '.go', modulePath = '' }) {
  const now = nowIso()
  const entities = new Map()
  const edges = []
  const rawCalls = []
  const rawTriggers = []
  const imports = []
  const exportsList = []
  const edgeSeen = new Set()
  const nodeEntity = new WeakMap()
  const groups = new Map()
  const fieldTypes = new Map()
  const localConsts = new Map()
  const rawResources = []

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

  function findTopicNode(node) {
    if (!node) return null
    if (node.type === 'keyed_element') {
      const elems = node.namedChildren || []
      if (elems[0]?.text === 'Topic') {
        const value = elems[1]
        return value?.namedChildren?.[0] || value
      }
    }
    for (const child of node.namedChildren || []) {
      const found = findTopicNode(child)
      if (found) return found
    }
    return null
  }

  function topicOfNode(node, ctx) {
    const topicNode = findTopicNode(node)
    return topicNode ? patternOf(topicNode, ctx) : null
  }

  function updatePatterns(node, ctx) {
    if (!ctx.valuePatterns) return
    if (node.type !== 'short_var_declaration' && node.type !== 'assignment_expression') return
    const names = node.type === 'short_var_declaration'
      ? (node.childForFieldName('left')?.namedChildren || [])
      : [node.childForFieldName('left')]
    const values = node.type === 'short_var_declaration'
      ? (node.childForFieldName('right')?.namedChildren || [])
      : [node.childForFieldName('right')]
    for (let i = 0; i < names.length; i += 1) {
      if (names[i]?.type !== 'identifier' || !values[i]) continue
      const p = patternOf(values[i], ctx)
      if (p.pattern !== '*' || p.ref) ctx.valuePatterns.set(names[i].text, p)
      if (ctx.topicVars) {
        const topic = topicOfNode(values[i], ctx)
        if (topic) ctx.topicVars.set(names[i].text, topic)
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
    if (!tableCall && !modelCall) {
      if (!(GORM_READ.has(fields[0]) || GORM_WRITE.has(fields[0]))) return false
      const callArgs = node.childForFieldName('arguments')?.namedChildren || []
      for (const arg of callArgs) {
        const typeNode = arg?.type === 'unary_expression'
          ? collectByType(arg, 'composite_literal')[0]?.childForFieldName('type')
          : arg?.type === 'composite_literal' ? arg.childForFieldName('type') : null
        let model = ''
        let qualifier = ''
        let expr = ''
        if (typeNode) {
          expr = typeNode.text || ''
          model = typeNode.type === 'qualified_type'
            ? typeNode.childForFieldName('name')?.text || lastSegment(expr)
            : lastSegment(expr)
          qualifier = typeNode.type === 'qualified_type'
            ? typeNode.childForFieldName('package')?.text || ''
            : ''
        } else {
          const base = arg?.type === 'identifier'
            ? arg.text
            : (arg?.type === 'unary_expression' ? arg.namedChildren?.[0]?.text : '')
          if (base) {
            model = ctx.types?.get(base) || ''
            expr = base
          }
        }
        if (model && !PRIMITIVE_TYPES.has(model)) {
          addRawResource('table', relation, ctx.currentFunction, {
            type: 'tableModel',
            model,
            qualifier,
            expr,
          }, { source: 'gorm' }, lineOf(node), 'medium')
        }
      }
      return true
    }
    if (tableCall) {
      const tableArgs = tableCall.call.childForFieldName('arguments')?.namedChildren || []
      const arg = tableArgs[0]
      if (isStringNode(arg)) {
        addResource('table', unquote(arg.text), relation, ctx.currentFunction, { source: 'gorm' }, lineOf(node), 'high')
      } else if (arg?.type === 'call_expression') {
        const fn = arg.childForFieldName('function')
        const fnField = fn?.type === 'selector_expression' ? fn.childForFieldName('field')?.text : ''
        if (fnField === 'TableName') {
          const receiver = fn.childForFieldName('operand')
          const receiverType = receiver?.type === 'identifier'
            ? (ctx.types?.get(receiver.text) || '')
            : ''
          if (receiverType && !PRIMITIVE_TYPES.has(receiverType)) {
            addRawResource('table', relation, ctx.currentFunction, {
              type: 'tableMethod',
              model: receiverType,
              expr: arg.text,
            }, { source: 'gorm' }, lineOf(node), 'medium')
          }
        } else {
          addRawResource('table', relation, ctx.currentFunction, {
            type: 'expr',
            expr: arg.text,
          }, { source: 'gorm' }, lineOf(node), 'low')
        }
      } else if (arg?.type === 'identifier' || arg?.type === 'selector_expression') {
        addRawResource('table', relation, ctx.currentFunction, {
          type: 'const',
          obj: arg.type === 'selector_expression' ? arg.childForFieldName('operand')?.text || '' : '',
          name: arg.type === 'selector_expression' ? arg.childForFieldName('field')?.text || '' : arg.text,
        }, { source: 'gorm' }, lineOf(node), 'medium')
      }
    }
    if (modelCall) {
      const modelArgs = modelCall.call.childForFieldName('arguments')?.namedChildren || []
      const arg = modelArgs[0]
      const typeNode = arg?.type === 'unary_expression'
        ? collectByType(arg, 'composite_literal')[0]?.childForFieldName('type')
        : arg?.type === 'composite_literal' ? arg.childForFieldName('type') : null
      let model = ''
      let qualifier = ''
      let expr = ''
      if (typeNode) {
        expr = typeNode.text || ''
        model = typeNode.type === 'qualified_type'
          ? typeNode.childForFieldName('name')?.text || lastSegment(expr)
          : lastSegment(expr)
        qualifier = typeNode.type === 'qualified_type'
          ? typeNode.childForFieldName('package')?.text || ''
          : ''
      } else if (arg?.type === 'identifier') {
        model = ctx.types?.get(arg.text) || ''
        expr = arg.text
      }
      if (model && !PRIMITIVE_TYPES.has(model)) {
        addRawResource('table', relation, ctx.currentFunction, {
          type: 'tableModel',
          model,
          qualifier,
          expr,
        }, { source: 'gorm' }, lineOf(node), 'medium')
      }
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
    const mqReceiver = MQ_RECEIVER_RE.test(info.name) || MQ_RECEIVER_RE.test(info.rawType) ||
      /kafka/i.test(info.rawType)

    if (!mqReceiver) return false

    let topic = null
    let relation = ''
    if (KAFKA_ADMIN.has(field)) {
      relation = 'creates'
    } else if (KAFKA_PRODUCE.has(field) || field === 'Send' || field === 'SendSyncMsg' || field === 'SetWriter') {
      relation = field === 'SetWriter' ? 'creates' : 'produces'
    } else if (KAFKA_CONSUME.has(field) || field === 'Subscribe' || field === 'SubscribeTopic') {
      relation = 'consumes'
    } else {
      return false
    }

    if (ctx.topicVars?.has(info.name)) topic = ctx.topicVars.get(info.name)
    for (const arg of args) {
      const found = topicOfNode(arg, ctx)
      if (found) { topic = found; break }
    }
    if (!topic) {
      for (const arg of args) {
        const p = patternOf(arg, ctx)
        if (p.pattern !== '*' || p.ref) { topic = p; break }
      }
    }
    if (!topic) return true
    emitPattern('topic', relation, topic, { source: 'kafka', method: field }, lineOf(node), ctx)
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
            if (map.size) fieldTypes.set(name, map)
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
    if (field !== 'Group' && field !== 'Route') return ''
    const first = args[0]
    if (!isStringNode(first)) return ''
    const prefix = groups.get(operand?.text || '') || ''
    return joinRoutePath(prefix, unquote(first.text))
  }

  function rememberGroups(node, ctx) {
    if (node.type === 'short_var_declaration') {
      const left = node.childForFieldName('left')?.namedChildren || []
      const right = node.childForFieldName('right')?.namedChildren || []
      if (left.length === 1 && left[0].type === 'identifier') {
        const prefix = groupPrefixFrom(right[0], ctx)
        if (prefix) groups.set(left[0].text, prefix)
      }
      return
    }
    if (node.type === 'assignment_expression') {
      const left = node.childForFieldName('left')
      const right = node.childForFieldName('right')
      if (left?.type === 'identifier') {
        const prefix = groupPrefixFrom(right, ctx)
        if (prefix) groups.set(left.text, prefix)
      }
    }
  }

  function ensureFunctionEntity(node, ctx, options = {}) {
    if (nodeEntity.has(node)) return nodeEntity.get(node)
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
    nodeEntity.set(node, entId)
    if (options.parentClass) {
      addEdge({ src: options.parentClass, relation: 'contains', dst: entId, confidence: 'high' })
    }
    if (/^[A-Z]/.test(name) && (options.kind === 'function' || !options.kind)) {
      exportsList.push({ name, local: name, kind: 'go_func' })
    }
    return entId
  }

  function ensureMethodEntity(node, ctx) {
    if (nodeEntity.has(node)) return nodeEntity.get(node)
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
      if (isStringNode(expr)) {
        ent.attrs.tableNameValue = unquote(expr.text)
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
      return { name: field, obj: operand?.text || '', kind: 'method' }
    }
    return null
  }

  function handleRoute(node, fn, args, ctx) {
    if (fn?.type !== 'selector_expression') return false
    const field = fn.childForFieldName('field')?.text || ''
    if (!ROUTE_FIELDS.has(field)) return false
    const operandText = fn.childForFieldName('operand')?.text || ''

    let method = ''
    let pathNode = null
    let handlerArgs = []
    if (HTTP_VERBS.has(field) && isStringNode(args[0]) && unquote(args[0].text).startsWith('/')) {
      method = HTTP_VERBS.get(field)
      pathNode = args[0]
      handlerArgs = args.slice(1)
    } else if (field === 'Handle' && isStringNode(args[0]) && HTTP_VERBS.has(unquote(args[0].text).toUpperCase()) && isStringNode(args[1])) {
      method = unquote(args[0].text).toUpperCase()
      pathNode = args[1]
      handlerArgs = args.slice(2)
    } else if (field === 'HandleFunc' && isStringNode(args[0]) && unquote(args[0].text).startsWith('/')) {
      method = 'ANY'
      pathNode = args[0]
      handlerArgs = args.slice(1)
    } else if (field === 'Method' && isStringNode(args[0]) && HTTP_VERBS.has(unquote(args[0].text).toUpperCase()) && isStringNode(args[1])) {
      method = unquote(args[0].text).toUpperCase()
      pathNode = args[1]
      handlerArgs = args.slice(2)
    } else if (field === 'AddRoute' && isStringNode(args[0]) && isStringNode(args[1])) {
      method = unquote(args[0].text).toUpperCase()
      pathNode = args[1]
      handlerArgs = args.slice(2)
    } else {
      return false
    }

    const prefix = groups.get(operandText) || ''
    const routePath = joinRoutePath(prefix, unquote(pathNode.text))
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

    if (handler?.node) {
      const handlerId = ensureFunctionEntity(handler.node, ctx, { name: handler.name, kind: 'handler' })
      addEdge({ src: endpointId, relation: 'biz_route', dst: handlerId, attrs: { line, via: 'route' }, confidence: 'medium' })
      return true
    }
    if (handler?.name) {
      rawTriggers.push({
        endpoint: endpointId,
        name: handler.name,
        obj: handler.obj || '',
        kind: handler.kind || 'func',
        file: relPath,
        line,
        lang: 'go',
        via: 'route',
      })
    }
    return true
  }

  function handleCall(node, ctx) {
    const fn = node.childForFieldName('function')
    const args = node.childForFieldName('arguments')?.namedChildren || []
    const route = handleRoute(node, fn, args, ctx)
    if (!ctx.currentFunction) return

    let callee = fn
    while (callee?.type === 'parenthesized_expression') callee = callee.namedChildren?.[0]
    if (!callee) return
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
      if (nodeEntity.has(node)) {
        const id = nodeEntity.get(node)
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
    } else if (node.type === 'assignment_expression') {
      updatePatterns(node, ctx)
      rememberGroups(node, ctx)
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

  if (root) {
    walk(root, {
      currentFunction: null,
      types: new Map(),
      rawTypes: new Map(),
      valuePatterns: new Map(),
      topicVars: new Map(),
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
