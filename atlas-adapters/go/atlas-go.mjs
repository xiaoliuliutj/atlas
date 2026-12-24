#!/usr/bin/env node
/**
 * 星图 Atlas · Go 外部语言适配器（demo）
 *
 * 协议：stdout 每行一个 JSON：{"type":"...","data":{...}}
 *   file / service / entity / edge / constant / component / resource / entry
 * 运行：项目根目录执行（env ATLAS_PROJECT 指向项目根），不需要参数。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseGoSource } from './parsers/go.mjs';

const ROOT = process.env.ATLAS_PROJECT || process.cwd();
const SKIP_DIRS = new Set(['vendor', '.git', 'node_modules', '.atlas', 'kitex_gen', 'testdata']);
const emit = (type, data) => process.stdout.write(JSON.stringify({ type, data }) + '\n');
const hash8 = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 8);
const addTo = (map, key, val) => { if (!map.has(key)) map.set(key, []); map.get(key).push(val); };

function walk(dir, out) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const ent of entries) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walk(p, out);
    } else if (ent.isFile() && ent.name.endsWith('.go') && !ent.name.endsWith('_test.go')) {
      out.push(path.relative(ROOT, p).split(path.sep).join('/'));
    }
  }
  return out;
}

function readGoModule() {
  try {
    const text = fs.readFileSync(path.join(ROOT, 'go.mod'), 'utf8');
    const m = text.match(/^\s*module\s+(\S+)/m);
    return m ? m[1] : '';
  } catch {
    return '';
  }
}

/** 按目录约定给出层级（与 Java 规则解耦，Go 由适配器自己定 layer） */
function guessLayer(rel) {
  const p = '/' + rel.toLowerCase();
  if (/\/(handler|handlers|controller|controllers|router|routers)\//.test(p)) return 'ENTRY';
  if (p.includes('/domain/')) return 'DOMAIN';
  if (/\/(usecase|usecases|application|service|services|logic)\//.test(p)) return 'APPLICATION';
  if (/\/(infrastructure|repository|repositories|dao|db|cache|mq|rpc|client)\//.test(p)) return 'INFRASTRUCTURE';
  if (p.startsWith('/pkg/') || /\/(pkg|common|config|constants|errno|util|utils)\//.test(p)) return 'SUPPORT';
  return 'UNCLASSIFIED';
}

// ---------- 1) 解析全部 .go ----------
const modulePath = readGoModule();
const service = modulePath ? modulePath.split('/').pop() : (path.basename(ROOT) || 'go-project');
const files = walk(ROOT, []).sort();
const results = [];
for (const rel of files) {
  let source;
  try { source = fs.readFileSync(path.join(ROOT, rel), 'utf8'); } catch { continue; }
  results.push(parseGoSource({ relPath: rel, source, ext: '.go', modulePath }));
}

emit('service', service);
for (const r of results) {
  emit('file', { path: r.relPath, lang: 'go', parsed: !r.parseError, reason: r.parseError || '' });
}

// ---------- 2) 实体 ----------
const entities = [];
const byId = new Map();
const fnByDirName = new Map();     // dir|name → [id]
const fnByNameGlobal = new Map();  // name → [id]
const methodByName = new Map();    // name → [id]
const methodByType = new Map();    // recvType|name → [id]

for (const r of results) {
  const pkg = r.packageName || '';
  const dir = r.packageDir || '.';
  for (const e of r.entities || []) {
    if (e.type === 'endpoint') continue; // 端点 → 走 rawTriggers 生成 http_endpoint 组件
    if (!e.file_path || !e.file_path.endsWith('.go')) continue;
    const attrs = e.attrs || {};
    const id = 'go:' + e.id;
    if (byId.has(id)) continue;

    let kind;
    if (e.type === 'class') kind = attrs.kind === 'interface' ? 'interface' : 'struct';
    else if (e.type === 'function') kind = attrs.kind === 'method' ? 'method' : 'function';
    else if (e.type === 'constant' || e.type === 'const') kind = 'constant';
    else kind = e.type || 'entity';

    const recv = String(attrs.receiverType || attrs.parentType || '').replace(/^\*/, '');
    let qn = pkg ? `${pkg}.${e.name}` : e.name;
    if (kind === 'method' && recv) qn = `${pkg}.${recv}.${e.name}`;
    const layer = guessLayer(e.file_path);
    const ent = {
      id,
      kind,
      name: e.name,
      qualifiedName: qn,
      parentId: null,
      service,
      module: dir,
      lang: 'go',
      layer,
      role: kind === 'method' ? 'go_method' : (kind === 'function' ? 'go_function' : `go_${kind}`),
      location: `${e.file_path}:${e.start_line || 1}`,
      annotations: [],
      evidence: [{ file: e.file_path, line: e.start_line || 1, rule: 'go:parse', detail: e.type }],
      confidence: 0.7,
      tags: ['go'],
      doc: attrs.summary || e.summary || null,
      returnType: attrs.returnType || null,
      arity: Array.isArray(attrs.params) ? attrs.params.length : 0,
    };
    entities.push(ent);
    byId.set(id, ent);
    if (kind === 'function') {
      addTo(fnByDirName, dir + '|' + e.name, id);
      addTo(fnByNameGlobal, e.name, id);
    } else if (kind === 'method') {
      addTo(methodByName, e.name, id);
      addTo(methodByType, recv + '|' + e.name, id);
      addTo(fnByNameGlobal, e.name, id);
    }
  }
}
for (const en of entities) emit('entity', en);

// ---------- 3) 文件内 contains 边 ----------
for (const r of results) {
  for (const e of r.edges || []) {
    if (e.relation !== 'contains') continue;
    const from = 'go:' + e.src;
    const to = 'go:' + e.dst;
    if (byId.has(from) && byId.has(to)) emit('edge', { from, to, kind: 'contains', confidence: 0.9 });
  }
}

// ---------- 4) 调用边 ----------
const importsByFile = new Map();
for (const r of results) {
  const m = new Map();
  for (const imp of r.imports || []) {
    const src = imp.source || '';
    let dir = null;
    if (modulePath && src === modulePath) dir = '.';
    else if (modulePath && src.startsWith(modulePath + '/')) dir = src.slice(modulePath.length + 1);
    if (dir && imp.alias) m.set(imp.alias, dir);
  }
  importsByFile.set(r.relPath, m);
}

for (const r of results) {
  const dir = r.packageDir || '.';
  const aliasMap = importsByFile.get(r.relPath) || new Map();
  const seen = new Set();
  for (const c of r.rawCalls || []) {
    if (!c.src) continue;
    const from = 'go:' + c.src;
    if (!byId.has(from)) continue;
    let to = null;
    let conf = 0.75;
    if (c.kind === 'method') {
      const rt = String(c.receiverType || '').replace(/^\*/, '');
      if (rt) {
        const ids = methodByType.get(rt + '|' + c.short);
        if (ids && ids.length) to = ids[0];
      }
      if (!to) {
        // 接口方法（CartCasePort.AddGoodsIntoCart）→ 找同名实现方法（排除自己）
        const ids = (methodByName.get(c.short) || []).filter((id) => id !== from);
        if (ids.length) { to = ids[0]; conf = 0.55; }
      }
    } else if (c.kind === 'package') {
      let targetDir = null;
      if (c.importSource) {
        const s = c.importSource;
        if (modulePath && s === modulePath) targetDir = '.';
        else if (modulePath && s.startsWith(modulePath + '/')) targetDir = s.slice(modulePath.length + 1);
      }
      if (!targetDir && c.obj) targetDir = aliasMap.get(c.obj) || null;
      if (targetDir) {
        const ids = fnByDirName.get(targetDir + '|' + c.short);
        if (ids && ids.length) to = ids[0];
      }
    } else {
      const ids = fnByDirName.get(dir + '|' + c.short);
      if (ids && ids.length) to = ids[0];
    }
    if (!to) {
      const ids = fnByNameGlobal.get(c.short);
      if (ids && ids.length) { to = ids[0]; conf = 0.4; }
    }
    if (to && to !== from && seen.add(from + '>' + to)) {
      emit('edge', { from, to, kind: 'calls', confidence: conf, evidenceFile: r.relPath, evidenceLine: c.line || 0, rule: 'go:call' });
    }
  }
}

// ---------- 5) 通用组件 ----------
const seenComp = new Set();
function addComponent(comp) {
  if (seenComp.has(comp.id)) return;
  seenComp.add(comp.id);
  emit('component', comp);
}

// 5.1 HTTP 路由 → http_endpoint（入口）
for (const r of results) {
  const aliasMap = importsByFile.get(r.relPath) || new Map();
  for (const t of r.rawTriggers || []) {
    const m = /#([A-Z]+)\s+(.+)$/.exec(t.endpoint || '');
    if (!m) continue;
    const httpMethod = m[1];
    const routePath = m[2];
    let handlerId = null;
    if (t.name) {
      const dir = t.obj ? aliasMap.get(t.obj) : null;
      if (dir) {
        const ids = fnByDirName.get(dir + '|' + t.name);
        if (ids && ids.length) handlerId = ids[0];
      }
      if (!handlerId) {
        const ids = fnByNameGlobal.get(t.name) || [];
        handlerId = ids.find((id) => String(byId.get(id)?.location || '').includes('/handler')) || ids[0] || null;
      }
    }
    const comp = {
      id: 'go-http-' + hash8(service + '|' + t.endpoint),
      kind: 'http_endpoint',
      framework: 'go',
      name: `${httpMethod} ${routePath}`,
      service,
      attributes: {
        httpMethod,
        path: routePath,
        handler: t.name ? `${t.obj ? t.obj + '.' : ''}${t.name}` : '',
        handlerEntityId: handlerId,
        source: 'go',
      },
      implRefs: handlerId ? [handlerId] : [],
      evidence: [{ file: t.file, line: t.line || 0, rule: 'go:route', detail: `${httpMethod} ${routePath}` }],
      location: `${t.file}:${t.line || 0}`,
      confidence: 0.85,
    };
    addComponent(comp);
    emit('entry', comp.id);
  }
}

// 5.1b RPC 服务入口（Kitex 等：controllers/rpc 下的导出方法）→ rpc 组件（入口）
for (const r of results) {
  const rel = (r.relPath || '').toLowerCase();
  if (!/\/controllers?\/rpc\//.test('/' + rel)) continue;
  for (const e of r.entities || []) {
    if (e.type !== 'function' || !e.attrs || e.attrs.kind !== 'method') continue;
    if (!/^[A-Z]/.test(e.name || '')) continue; // 只取导出方法
    if (['New', 'NewHandler'].includes(e.name)) continue;
    const id = 'go:' + e.id;
    if (!byId.has(id)) continue;
    const recv = e.attrs.receiverType || '';
    const comp = {
      id: 'go-rpc-' + hash8(id),
      kind: 'rpc',
      framework: 'go',
      name: `rpc ${recv ? recv + '.' : ''}${e.name}`,
      service,
      attributes: { protocol: 'kitex', handlerEntityId: id, service },
      implRefs: [id],
      evidence: [{ file: e.file_path, line: e.start_line || 0, rule: 'go:rpc', detail: `${recv}.${e.name}` }],
      location: `${e.file_path}:${e.start_line || 1}`,
      confidence: 0.7,
    };
    addComponent(comp);
    emit('entry', comp.id);
  }
}

// 5.2 GORM / SQL 表读写 → db 组件 + table 资源
const dbByKey = new Map();
const tableOps = new Map();
for (const r of results) {
  for (const res of r.rawResources || []) {
    if (res.kind !== 'table') continue;
    const srcId = 'go:' + res.src;
    if (!byId.has(srcId)) continue;
    const ref = res.ref || {};
    const table = ref.model || ref.name || ref.table || '';
    if (!table) continue;
    const op = /write|insert|update|delete|create|save/i.test(res.relation || '') ? 'write' : 'read';
    const key = srcId + '|' + table;
    let rec = dbByKey.get(key);
    if (!rec) {
      rec = { srcId, table, ops: new Set(), file: res.file, line: res.line || 0 };
      dbByKey.set(key, rec);
    }
    rec.ops.add(op);
    if (!tableOps.has(table)) tableOps.set(table, new Set());
    tableOps.get(table).add(op);
  }
}
for (const rec of dbByKey.values()) {
  const ent = byId.get(rec.srcId);
  const ops = [...rec.ops];
  addComponent({
    id: 'go-db-' + hash8(rec.srcId + '|' + rec.table),
    kind: 'db',
    framework: 'go',
    name: `${ent ? ent.name : '?'} · ${rec.table}`,
    service,
    attributes: { tables: [rec.table], operation: ops.includes('write') ? 'write' : 'read', sqlSource: 'gorm' },
    implRefs: [rec.srcId],
    evidence: [{ file: rec.file, line: rec.line, rule: 'go:db', detail: `${rec.table} ${ops.join('/')}` }],
    location: `${rec.file}:${rec.line}`,
    confidence: 0.6,
  });
}
for (const [table, ops] of tableOps.entries()) {
  emit('resource', { id: 'table:' + table, kind: 'table', name: table, service, operations: [...ops], evidence: [] });
}

// 5.3 Kafka topic → mq 组件（produce 折叠 / consume 入口）+ topic 资源
const mqSeen = new Set();
const topicOps = new Map();
for (const r of results) {
  for (const res of r.rawResources || []) {
    if (res.kind !== 'topic') continue;
    const srcId = 'go:' + res.src;
    if (!byId.has(srcId)) continue;
    const refs = res.ref && res.ref.refs;
    const topic = Array.isArray(refs) && refs.length ? (refs[refs.length - 1].name || '') : '';
    if (!topic) continue;
    const rel = res.relation || '';
    if (rel === 'creates') continue;
    const key = srcId + '|' + topic + '|' + rel;
    if (mqSeen.has(key)) continue;
    mqSeen.add(key);
    if (!topicOps.has(topic)) topicOps.set(topic, new Set());
    topicOps.get(topic).add(rel === 'produces' ? 'produce' : 'consume');
    if (rel === 'produces') {
      addComponent({
        id: 'go-mq-' + hash8(key),
        kind: 'mq',
        framework: 'go',
        name: `produce ${topic}`,
        service,
        attributes: { topic, direction: 'produce', mq: 'kafka' },
        implRefs: [srcId],
        evidence: [{ file: res.file, line: res.line || 0, rule: 'go:mq', detail: `produce ${topic}` }],
        location: `${res.file}:${res.line || 0}`,
        confidence: 0.6,
      });
    } else if (rel === 'consumes') {
      const comp = {
        id: 'go-mq-' + hash8(key),
        kind: 'mq',
        framework: 'go',
        name: `consume ${topic}`,
        service,
        attributes: { topic, direction: 'consume', mq: 'kafka', handlerEntityId: srcId },
        implRefs: [srcId],
        evidence: [{ file: res.file, line: res.line || 0, rule: 'go:mq', detail: `consume ${topic}` }],
        location: `${res.file}:${res.line || 0}`,
        confidence: 0.6,
      };
      addComponent(comp);
      emit('entry', comp.id);
    }
  }
}
for (const [topic, ops] of topicOps.entries()) {
  emit('resource', { id: 'topic:' + topic, kind: 'topic', name: topic, service, operations: [...ops], evidence: [] });
}

console.error(`[atlas-go] files=${files.length} entities=${entities.length}`);
