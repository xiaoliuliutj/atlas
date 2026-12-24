#!/usr/bin/env node
/**
 * 星图 Atlas · Go 外部语言适配器
 *
 * 协议：stdout 每行一个 JSON：{"type":"...","data":{...}}
 *   file / service / entity / edge / constant / component / resource / entry
 * 运行：项目根目录执行（env ATLAS_PROJECT 指向项目根），不需要参数。
 * 纯静态分析：tree-sitter 解析 AST + 规则抽取，不调用任何模型。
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

function svcOfPath(p) {
  const m = /(?:^|\/)(?:app|apps|service|services|svc|internal)\/([^/]+)\//.exec('/' + String(p || '').toLowerCase());
  return m ? m[1] : '';
}

function kitexServiceOfDir(dir) {
  if (!dir) return '';
  const segs = String(dir).split('/');
  const i = segs.indexOf('kitex_gen');
  if (i < 0) return '';
  const after = segs.slice(i + 1);
  if (!after.length) return '';
  if (after[0] === 'model' || after[0] === 'base') return after[1] || '';
  return after[0];
}

function locLine(e) {
  const i = String(e?.location || '').lastIndexOf(':');
  const n = i > 0 ? parseInt(String(e.location).slice(i + 1), 10) : 0;
  return Number.isFinite(n) ? n : 0;
}

// ---------- 1) 两遍解析：第一遍收集包级声明（常量/结构体字段/包级变量） ----------
const modulePath = readGoModule();
const service = modulePath ? modulePath.split('/').pop() : (path.basename(ROOT) || 'go-project');
const files = walk(ROOT, []).sort();

const sources = new Map();
for (const rel of files) {
  try { sources.set(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8')); } catch { /* skip unreadable */ }
}

const filesByDir = new Map();
for (const rel of sources.keys()) {
  const dir = path.posix.dirname(rel);
  if (!filesByDir.has(dir)) filesByDir.set(dir, []);
  filesByDir.get(dir).push(rel);
}

const declsByDir = new Map();
for (const [dir, rels] of filesByDir) {
  const d = { consts: new Map(), fields: new Map(), pkgVars: new Map() };
  for (const rel of rels) {
    let r;
    try { r = parseGoSource({ relPath: rel, source: sources.get(rel), modulePath, collectOnly: true }); } catch { continue; }
    for (const [n, v] of r.decls?.consts || []) d.consts.set(n, v);
    for (const [t, fields] of r.decls?.fields || []) {
      if (!d.fields.has(t)) d.fields.set(t, new Map());
      const fm = d.fields.get(t);
      for (const [k, v] of fields) if (!fm.has(k)) fm.set(k, v);
    }
    for (const [n, v] of r.decls?.pkgVars || []) if (!d.pkgVars.has(n)) d.pkgVars.set(n, v);
  }
  declsByDir.set(dir, d);
}
const globalConsts = new Map();
for (const [dir, d] of declsByDir) {
  for (const [n, v] of d.consts) globalConsts.set(dir + '|' + n, v);
}

const results = [];
for (const rel of [...sources.keys()].sort()) {
  const dir = path.posix.dirname(rel);
  const d = declsByDir.get(dir) || { consts: new Map(), fields: new Map(), pkgVars: new Map() };
  try {
    results.push(parseGoSource({
      relPath: rel,
      source: sources.get(rel),
      modulePath,
      shared: { consts: d.consts, fieldTypes: d.fields, pkgVars: d.pkgVars, globalConsts },
    }));
  } catch (e) {
    console.error(`[atlas-go] parse failed: ${rel} -> ${e?.message || e}`);
  }
}

emit('service', service);
for (const r of results) {
  emit('file', { path: r.relPath, lang: 'go', parsed: !r.parseError, reason: r.parseError || '' });
}

// ---------- 2) 实体 ----------
const entities = [];
const byId = new Map();
const fnByDirName = new Map();     // dir|name → [id]（函数）
const fnByNameGlobal = new Map();  // name → [id]（函数+方法）
const methodByName = new Map();    // name → [id]
const methodByType = new Map();    // recvType|name → [id]
const methodByDirName = new Map(); // dir|name → [id]（方法）
const methodByDirType = new Map(); // dir|recvType|name → [id]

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
      flowRole: kind === 'method' || kind === 'function' ? 'callable' : (kind === 'struct' || kind === 'interface' ? 'type' : 'value'),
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
      addTo(methodByDirName, dir + '|' + e.name, id);
      addTo(methodByDirType, dir + '|' + recv + '|' + e.name, id);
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

// ---------- 4) 导入表 / RPC 服务端入口 / TableName 映射 ----------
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
const pkgImportsByDir = new Map();
for (const r of results) {
  const dir = r.packageDir || '.';
  if (!pkgImportsByDir.has(dir)) pkgImportsByDir.set(dir, new Map());
  const pm = pkgImportsByDir.get(dir);
  for (const [a, d] of importsByFile.get(r.relPath) || []) if (!pm.has(a)) pm.set(a, d);
}

const rpcHandlers = [];
for (const r of results) {
  const rel = (r.relPath || '').toLowerCase();
  if (!/\/controllers?\/rpc\//.test('/' + rel)) continue;
  for (const e of r.entities || []) {
    if (e.type !== 'function' || !e.attrs || e.attrs.kind !== 'method') continue;
    if (!/^[A-Z]/.test(e.name || '')) continue; // 只取导出方法
    if (['New', 'NewHandler'].includes(e.name)) continue;
    const id = 'go:' + e.id;
    if (!byId.has(id)) continue;
    rpcHandlers.push({
      id,
      name: e.name,
      recv: String(e.attrs.receiverType || '').replace(/^\*/, ''),
      rel: r.relPath,
      dir: r.packageDir || '.',
      line: e.start_line || 1,
    });
  }
}

const modelTableName = new Map();
for (const r of results) {
  for (const e of r.entities || []) {
    if (e.type !== 'function' || e.attrs?.kind !== 'method' || e.name !== 'TableName') continue;
    const recv = String(e.attrs.receiverType || '').replace(/^\*/, '');
    if (!recv) continue;
    let val = e.attrs.tableNameValue || '';
    if (!val && e.attrs.tableNameRef) {
      const ref = e.attrs.tableNameRef;
      if (ref.obj) {
        const am = importsByFile.get(r.relPath);
        const d = am?.get(ref.obj);
        if (d && globalConsts.has(d + '|' + ref.name)) val = globalConsts.get(d + '|' + ref.name);
      } else {
        const dcl = declsByDir.get(r.packageDir);
        if (dcl?.consts.has(ref.name)) val = dcl.consts.get(ref.name);
      }
    }
    if (val) modelTableName.set(recv, val);
  }
}

function pickCandidate(ids, fromFile, opts = {}) {
  if (!ids || !ids.length) return null;
  if (ids.length === 1) return ids[0];
  let best = null;
  let bestScore = -Infinity;
  const svcB = svcOfPath(fromFile || '');
  for (const id of ids) {
    const e = byId.get(id);
    if (!e) continue;
    let s = 0;
    const loc = e.location || '';
    if (opts.receiverType && String(e.qualifiedName || '').split('.').includes(opts.receiverType)) s += 3;
    const svcA = svcOfPath(loc);
    if (svcA && svcB && svcA === svcB) s += 2;
    if (opts.preferHandler && /\/(handler|handlers|controller|controllers|api)\//.test('/' + loc.toLowerCase())) s += 3;
    if (e.layer === 'ENTRY' && !opts.allowEntry) s -= 1;
    if (s > bestScore) { bestScore = s; best = id; }
  }
  return best || ids[0];
}

// ---------- 5) 调用边 ----------
const reverseCallers = new Map(); // to → Set<from>
const rpcClientComps = new Map();
function ensureRpcClientComp(target, callerFile, callerLine) {
  if (rpcClientComps.has(target.id)) return;
  const svc = svcOfPath(target.rel) || svcOfPath(target.dir);
  rpcClientComps.set(target.id, {
    id: 'go-rpc-client-' + hash8(target.id),
    kind: 'rpc',
    framework: 'go',
    name: `rpc call ${svc ? svc + '.' : ''}${target.name}`,
    service,
    attributes: { protocol: 'kitex', targetService: svc, targetHandlerEntityId: target.id },
    implRefs: [target.id],
    evidence: [{ file: callerFile, line: callerLine, rule: 'go:rpc_call', detail: `${svc}.${target.name}` }],
    location: `${callerFile}:${callerLine}`,
    confidence: 0.7,
  });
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
    let rule = 'go:call';
    if (c.kind === 'callback') {
      const id = c.targetId ? 'go:' + c.targetId : null;
      if (id && byId.has(id)) { to = id; conf = 0.9; rule = 'go:closure'; }
    } else if (c.kind === 'method') {
      const rt = String(c.receiverType || '').replace(/^\*/, '');
      if (rt) {
        const ids = methodByType.get(rt + '|' + c.short);
        if (ids && ids.length) to = pickCandidate(ids, r.relPath, { receiverType: rt });
      }
      if (!to && c.receiverRawType) {
        // Kitex 客户端：cartservice.Client.AddGoodsIntoCart → 目标服务的 rpc handler
        const m = /^([A-Za-z_]\w*)\.(\w+)$/.exec(String(c.receiverRawType).replace(/^\*/, '').trim());
        if (m) {
          const pkgAlias = pkgImportsByDir.get(dir) || aliasMap;
          const importDir = aliasMap.get(m[1]) || pkgAlias.get(m[1]) || null;
          let svc = kitexServiceOfDir(importDir);
          if (!svc) {
            const q = m[1].replace(/service$/i, '').toLowerCase();
            if (q && rpcHandlers.some((h) => svcOfPath(h.rel) === q)) svc = q;
          }
          if (svc) {
            const cands = rpcHandlers.filter((h) => h.name === c.short && (svcOfPath(h.rel) === svc || h.rel.includes('/' + svc + '/')));
            const pref = cands.find((h) => svcOfPath(h.rel) === svc) || cands[0];
            if (pref) {
              to = pref.id;
              conf = 0.7;
              rule = 'go:rpc_call';
              ensureRpcClientComp(pref, r.relPath, c.line || 0);
            }
          }
        }
      }
      if (!to) {
        // 接口方法（如 h.useCase.AddGoodsIntoCart / svc.MQ.ConsumeAddGoods）→ 按同名实现方法找
        const ids = (methodByName.get(c.short) || []).filter((id) => id !== from);
        if (ids.length) { to = pickCandidate(ids, r.relPath, { receiverType: rt }); conf = 0.5; }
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
        if (ids && ids.length) to = pickCandidate(ids, r.relPath);
        if (!to) {
          const md = methodByDirName.get(targetDir + '|' + c.short);
          if (md && md.length) to = pickCandidate(md, r.relPath, { preferHandler: true, allowEntry: true });
        }
      }
    } else {
      const ids = fnByDirName.get(dir + '|' + c.short);
      if (ids && ids.length) to = pickCandidate(ids, r.relPath);
    }
    if (!to) {
      // 全局同名兜底：打分选择（同服务 + 业务层优先），置信度低
      const ids = (fnByNameGlobal.get(c.short) || []).filter((id) => id !== from);
      if (ids.length) { to = pickCandidate(ids, r.relPath, { receiverType: String(c.receiverType || '').replace(/^\*/, '') }); conf = 0.4; }
    }
    if (to && to !== from && seen.add(from + '>' + to)) {
      emit('edge', { from, to, kind: 'calls', confidence: conf, evidenceFile: r.relPath, evidenceLine: c.line || 0, rule });
      if (!reverseCallers.has(to)) reverseCallers.set(to, new Set());
      reverseCallers.get(to).add(from);
    }
  }
}

// ---------- 6) 通用组件 ----------
const seenComp = new Set();
function addComponent(comp) {
  if (seenComp.has(comp.id)) return;
  seenComp.add(comp.id);
  emit('component', comp);
}

// 6.0 跨服务 RPC 调用组件（非入口；随调用边折叠进流，并定向到目标 rpc 入口）
for (const comp of rpcClientComps.values()) addComponent(comp);

function resolveTriggerHandler(t, aliasMap) {
  if (t.targetId) {
    const id = 'go:' + t.targetId;
    if (byId.has(id)) return id;
  }
  if (!t.name) return null;
  if (t.receiverType) {
    const ids = methodByType.get(t.receiverType + '|' + t.name);
    if (ids && ids.length) return pickCandidate(ids, t.file, { receiverType: t.receiverType, allowEntry: true });
  }
  if (t.kind === 'package' && t.obj) {
    const dir = aliasMap.get(t.obj);
    if (dir) {
      const f = fnByDirName.get(dir + '|' + t.name);
      if (f && f.length) return pickCandidate(f, t.file);
      const md = methodByDirName.get(dir + '|' + t.name);
      if (md && md.length) return pickCandidate(md, t.file, { preferHandler: true, allowEntry: true });
    }
  }
  const cands = [...new Set([...(methodByName.get(t.name) || []), ...(fnByNameGlobal.get(t.name) || [])])];
  if (!cands.length) return null;
  return pickCandidate(cands, t.file, { receiverType: t.receiverType, preferHandler: true, allowEntry: true });
}

// 6.1 HTTP 路由 → http_endpoint（入口）
for (const r of results) {
  const aliasMap = importsByFile.get(r.relPath) || new Map();
  for (const t of r.rawTriggers || []) {
    if (t.schedule !== undefined) continue; // cron 单独处理
    const m = /#([A-Z]+)\s+(.+)$/.exec(t.endpoint || '');
    if (!m) continue;
    const httpMethod = m[1];
    const routePath = m[2];
    const handlerId = resolveTriggerHandler(t, aliasMap);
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

// 6.1b cron 注册 → scheduler（入口）
for (const r of results) {
  const aliasMap = importsByFile.get(r.relPath) || new Map();
  for (const t of r.rawTriggers || []) {
    if (t.schedule === undefined) continue;
    const handlerId = resolveTriggerHandler(t, aliasMap);
    const comp = {
      id: 'go-cron-' + hash8(service + '|' + t.endpoint),
      kind: 'scheduler',
      framework: 'go',
      name: `cron ${t.name || 'job'} [${t.schedule}]`,
      service,
      attributes: {
        schedule: t.schedule,
        cron: t.schedule,
        handler: t.name ? `${t.obj ? t.obj + '.' : ''}${t.name}` : '',
        handlerEntityId: handlerId,
        source: 'go',
      },
      implRefs: handlerId ? [handlerId] : [],
      evidence: [{ file: t.file, line: t.line || 0, rule: 'go:cron', detail: `${t.name || ''} ${t.schedule}`.trim() }],
      location: `${t.file}:${t.line || 0}`,
      confidence: 0.6,
    };
    addComponent(comp);
    emit('entry', comp.id);
  }
}

// 6.1c RPC 服务入口（Kitex 等：controllers/rpc 下的导出方法）→ rpc 组件（入口）
for (const h of rpcHandlers) {
  const comp = {
    id: 'go-rpc-' + hash8(h.id),
    kind: 'rpc',
    framework: 'go',
    name: `rpc ${h.recv ? h.recv + '.' : ''}${h.name}`,
    service,
    attributes: { protocol: 'kitex', handlerEntityId: h.id, service, rpcMethod: h.name, svc: svcOfPath(h.rel) },
    implRefs: [h.id],
    evidence: [{ file: h.rel, line: h.line, rule: 'go:rpc', detail: `${h.recv}.${h.name}` }],
    location: `${h.rel}:${h.line}`,
    confidence: 0.7,
  };
  addComponent(comp);
  emit('entry', comp.id);
}

// 6.2 GORM / SQL 表读写 → db 组件 + table 资源
function resolveTableRef(res) {
  const ref = res.ref || {};
  if (ref.type === 'literal' && ref.pattern) return ref.pattern;
  if (ref.model) return modelTableName.get(ref.model) || ref.model;
  if (ref.type === 'const' && ref.name) {
    const am = importsByFile.get(res.file);
    const dir = ref.obj ? am?.get(ref.obj) : path.posix.dirname(res.file);
    if (dir && globalConsts.has(dir + '|' + ref.name)) return globalConsts.get(dir + '|' + ref.name);
    return ref.name;
  }
  if (ref.pattern) return ref.pattern;
  if (ref.name) return ref.name;
  if (ref.table) return ref.table;
  return '';
}

const dbByKey = new Map();
const tableOps = new Map();
for (const r of results) {
  for (const res of r.rawResources || []) {
    if (res.kind !== 'table') continue;
    const srcId = 'go:' + res.src;
    if (!byId.has(srcId)) continue;
    const table = resolveTableRef(res);
    if (!table) continue;
    const op = /write|insert|update|delete|create|save/i.test(res.relation || '') ? 'write' : 'read';
    const key = srcId + '|' + table;
    let rec = dbByKey.get(key);
    if (!rec) {
      rec = { srcId, table, ops: new Set(), file: res.file, line: res.line || 0, sqlSource: res.attrs?.source || 'gorm' };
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
    attributes: { tables: [rec.table], operation: ops.includes('write') ? 'write' : 'read', sqlSource: rec.sqlSource },
    implRefs: [rec.srcId],
    evidence: [{ file: rec.file, line: rec.line, rule: 'go:db', detail: `${rec.table} ${ops.join('/')}` }],
    location: `${rec.file}:${rec.line}`,
    confidence: 0.6,
  });
}
for (const [table, ops] of tableOps.entries()) {
  emit('resource', { id: 'table:' + table, kind: 'table', name: table, service, operations: [...ops], evidence: [] });
}

// 6.3 Kafka topic → mq 组件（produce 折叠 / consume 入口）+ topic 资源
function resolveTopicRef(res) {
  const ref = res.ref || {};
  if (ref.pattern && ref.pattern !== '*') return ref.pattern;
  const refs = Array.isArray(ref.refs) ? ref.refs : [];
  if (refs.length) {
    const r0 = refs[refs.length - 1];
    if (r0.obj) {
      const am = importsByFile.get(res.file);
      const d = am?.get(r0.obj);
      if (d && globalConsts.has(d + '|' + r0.name)) return globalConsts.get(d + '|' + r0.name);
    }
    return r0.name || '';
  }
  if (ref.ref?.name) return ref.ref.name;
  return '';
}

function resolveConsumeHandler(attrs, srcId, aliasMap, file) {
  if (attrs?.handlerTargetId) {
    const id = 'go:' + attrs.handlerTargetId;
    if (byId.has(id)) return id;
  }
  if (attrs?.handlerReceiverType) {
    for (const meth of ['ConsumeClaim', 'Consume', 'ConsumeMessage', 'ConsumeTopic', 'HandleMessage', 'OnMessage']) {
      const ids = methodByType.get(attrs.handlerReceiverType + '|' + meth);
      if (ids && ids.length) return ids[0];
    }
  }
  if (attrs?.handlerRef) {
    const ref = attrs.handlerRef;
    if (ref.receiverType) {
      const ids = methodByType.get(ref.receiverType + '|' + ref.name);
      if (ids && ids.length) return ids[0];
    }
    const cands = [...new Set([...(methodByName.get(ref.name) || []), ...(fnByNameGlobal.get(ref.name) || [])])];
    if (cands.length) {
      const picked = pickCandidate(cands, file || '', { receiverType: ref.receiverType || '', preferHandler: true, allowEntry: true });
      if (picked && picked !== srcId) return picked;
    }
  }
  return srcId;
}

const mqSeen = new Set();
const topicOps = new Map();
for (const r of results) {
  const aliasMap = importsByFile.get(r.relPath) || new Map();
  for (const res of r.rawResources || []) {
    if (res.kind !== 'topic') continue;
    const srcId = 'go:' + res.src;
    if (!byId.has(srcId)) continue;
    const topic = resolveTopicRef(res);
    if (!topic) continue;
    const rel = res.relation || '';
    if (rel === 'creates') continue;
    const key = srcId + '|' + topic + '|' + rel;
    if (mqSeen.has(key)) continue;
    mqSeen.add(key);
    if (!topicOps.has(topic)) topicOps.set(topic, new Set());
    topicOps.get(topic).add(rel === 'produces' ? 'produce' : 'consume');
    const evidence = { file: res.file, line: res.line || 0, rule: 'go:mq', detail: `${rel === 'produces' ? 'produce' : 'consume'} ${topic}` };
    if (rel === 'produces') {
      addComponent({
        id: 'go-mq-' + hash8(key),
        kind: 'mq',
        framework: 'go',
        name: `produce ${topic}`,
        service,
        attributes: { topic, direction: 'produce', mq: 'kafka' },
        implRefs: [srcId],
        evidence: [evidence],
        location: `${res.file}:${res.line || 0}`,
        confidence: 0.6,
      });
    } else if (rel === 'consumes') {
      let handlerId = resolveConsumeHandler(res.attrs || {}, srcId, aliasMap, res.file);
      if (handlerId === srcId) {
        // 包装器模式：infra 薄封装只返回消息 channel，真正处理消息的是唯一业务调用方（如 domain/service 里的消费循环）
        const srcEnt = byId.get(srcId);
        const callers = [...(reverseCallers.get(srcId) || [])];
        if (srcEnt && ['INFRASTRUCTURE', 'SUPPORT', 'UNCLASSIFIED'].includes(srcEnt.layer) && callers.length === 1) {
          const callerEnt = byId.get(callers[0]);
          if (callerEnt && (callerEnt.layer === 'APPLICATION' || callerEnt.layer === 'DOMAIN')) handlerId = callers[0];
        }
      }
      const comp = {
        id: 'go-mq-' + hash8(key),
        kind: 'mq',
        framework: 'go',
        name: `consume ${topic}`,
        service,
        attributes: { topic, direction: 'consume', mq: 'kafka', handlerEntityId: handlerId },
        implRefs: [handlerId],
        evidence: [evidence],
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

console.error(`[atlas-go] files=${results.length} entities=${entities.length}`);
