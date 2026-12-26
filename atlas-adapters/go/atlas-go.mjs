#!/usr/bin/env node
/**
 * 星图 Atlas · Go 外部语言适配器（v2）
 *
 * 架构：解析层（语法事实 callSites）→ 索引层（模块图/符号/类型/常量）→ 符号解析器 →
 *       可插拔适配器分析器（路由 / 数据访问 / 消息 / 入口）→ 组件/资源/入口 + unresolved 队列。
 *
 * 协议：stdout 每行一个 JSON：{"type":"...","data":{...}}
 *   file / service / entity / edge / component / resource / entry / unresolved
 * 纯静态分析：tree-sitter 解析 AST + 符号解析，不调用任何模型。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseGoSource } from './parsers/go.mjs';
import { buildIndex } from './index.mjs';
import { createResolver } from './resolver.mjs';
import { loadAdapters } from './adapters/registry.mjs';
import { analyzeRoutes } from './analyzers/routes.mjs';
import { analyzeDataAccess } from './analyzers/dataaccess.mjs';
import { analyzeMessaging } from './analyzers/messaging.mjs';
import { analyzeEntries } from './analyzers/entries.mjs';
import { analyzeExternals } from './analyzers/externals.mjs';
import { analyzeCandidates } from './analyzers/candidates.mjs';
import { analyzeRecon } from './analyzers/recon.mjs';
import { CONVENTIONS_FILE, createCoverage, layerPrior, loadConventions, symbolRuleFor } from './conventions.mjs';
import { consumerMatchers, dataAccessAdapters, facadesOf, producerAdapters, schedulerAdapters, wrappersOf } from './adapters/conventions.mjs';
import { createDeltaRunner, loadDeltaScripts } from './deltas.mjs';
import { detectNamingConfig } from './naming.mjs';

const ROOT = process.env.ATLAS_PROJECT || process.cwd();
const SKIP_DIRS = new Set(['vendor', '.git', 'node_modules', '.atlas', 'kitex_gen', 'testdata']);
const emit = (type, data) => process.stdout.write(JSON.stringify({ type, data }) + '\n');
const hash8 = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 8);
const addTo = (map, key, val) => { if (!map.has(key)) map.set(key, []); map.get(key).push(val); };

function envJson(name) {
  try {
    const raw = process.env[name];
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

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

// ---------- 1) 两遍解析：第一遍收集包级声明（常量/结构体字段/包级变量） ----------
const modulePath = readGoModule();
const service = modulePath ? modulePath.split('/').pop() : (path.basename(ROOT) || 'go-project');

// 约定：AI 层的输出、代码层的输入。有项目约定时目录分层以约定为准（未覆盖的目录不再套内置规则）
const conv = loadConventions(ROOT);
const conventions = conv.conventions;
const coverage = createCoverage(conventions, conv.exists ? CONVENTIONS_FILE : '');
for (const w of conv.warnings) console.error(`[atlas-go] 约定告警: ${w}`);

function layerOf(rel, name, recv) {
  const rule = symbolRuleFor(conventions, { name, receiverType: recv });
  if (rule && rule.layer) return { layer: rule.layer, role: rule.role || '' };
  if (conventions.layers.length) {
    const p = layerPrior(conventions, rel);
    return p ? { layer: p.layer, role: p.role } : { layer: 'UNCLASSIFIED', role: '' };
  }
  return { layer: guessLayer(rel), role: '' };
}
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
    if (e.type === 'endpoint') continue;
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
    const L = layerOf(e.file_path, e.name, recv);
    const ent = {
      id,
      kind,
      name: e.name,
      qualifiedName: qn,
      parentId: null,
      service,
      module: dir,
      lang: 'go',
      layer: L.layer,
      role: L.role || (kind === 'method' ? 'go_method' : (kind === 'function' ? 'go_function' : `go_${kind}`)),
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

// ---------- 4) 导入表 / RPC 服务端入口 ----------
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
    if (!/^[A-Z]/.test(e.name || '')) continue;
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

// ---------- 5) 调用边（调用图解析保持确定性打分；入口/handler 绑定走符号解析器） ----------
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

// ---------- 5b) 外部库调用：包级函数调用指向模块外的第三方 / 内部库 → 外部实体 + 调用边 ----------
// 解析器只记录项目内的包级调用；外部符号没有源码，用一个外部实体表示，不参与业务流展示
const externalEntities = new Map();
const externalEdges = new Set();
const isThirdParty = (src) => String(src).split('/')[0].includes('.');
const isInternal = (src) => !!modulePath && (src === modulePath || src.startsWith(modulePath + '/'));
function externalEntity(importSource, name, file, line) {
  const id = `go:ext:${importSource}.${name}`;
  if (externalEntities.has(id)) return id;
  externalEntities.set(id, true);
  emit('entity', {
    id,
    kind: 'external',
    name,
    qualifiedName: `${importSource}.${name}`,
    parentId: null,
    service,
    module: importSource,
    lang: 'go',
    layer: 'INFRASTRUCTURE',
    role: 'external_library',
    flowRole: 'value',
    location: `${file}:${line}`,
    annotations: [],
    evidence: [{ file, line, rule: 'go:external', detail: importSource }],
    confidence: 0.8,
    tags: ['go', 'external', 'library'],
    doc: null,
    returnType: null,
    arity: 0,
  });
  return id;
}
for (const r of results) {
  for (const site of r.callSites || []) {
    if (site.kind !== 'package' || !site.enclosingFunction || !site.field) continue;
    const imp = site.callee?.importSource || site.root?.importSource || '';
    if (!imp || isInternal(imp) || !isThirdParty(imp)) continue;
    const from = 'go:' + site.enclosingFunction;
    if (!byId.has(from)) continue;
    const to = externalEntity(imp, site.field, r.relPath, site.line || 0);
    if (from !== to && externalEdges.add(from + '>' + to)) {
      emit('edge', { from, to, kind: 'calls', confidence: 0.8, evidenceFile: r.relPath, evidenceLine: site.line || 0, rule: 'go:external' });
    }
  }
}

// ---------- 6) 索引 / 符号解析 / 可插拔分析器 ----------
const extraRoots = envJson('ATLAS_EXTRA_ROOTS') || [];
const externalConstants = envJson('ATLAS_EXTERNAL_CONSTANTS') || {};
const aiAnn = readJsonFile(path.join(ROOT, '.atlas/ai/annotations.json'));
const rules = Array.isArray(aiAnn?.rules) ? aiAnn.rules : [];

const index = buildIndex(ROOT, results, entities, { extraRoots, externalConstants });
// 项目差异脚本：约定表达不了的转换（只做归一化），在只读沙箱里执行
const deltaLoad = loadDeltaScripts(ROOT);
for (const w of deltaLoad.warnings) console.error(`[atlas-go] 差异脚本告警: ${w}`);
const scriptErrors = new Map();
const deltas = createDeltaRunner(deltaLoad.scripts, {
  coverage,
  onError: (script, hook, e) => {
    const key = `${script.id}|${hook}`
    if (!scriptErrors.has(key)) scriptErrors.set(key, { script, hook, message: e?.message || String(e) })
  },
});

const resolver = createResolver(index, { wrappers: wrappersOf(conventions), facades: facadesOf(conventions), coverage, deltas });
const adapters = await loadAdapters();
// 约定生成的适配器与插件适配器走同一条路：约定优先，同 id 时约定覆盖内置插件
const withConventions = (plugins, convAdapters) => {
  const ids = new Set(convAdapters.map((a) => a.id));
  return [...convAdapters, ...plugins.filter((p) => !ids.has(p.id))];
};
adapters.dataaccess = withConventions(adapters.dataaccess, dataAccessAdapters(conventions, coverage));
adapters.messaging = withConventions(adapters.messaging, producerAdapters(conventions, coverage));
adapters.entry = withConventions(adapters.entry, schedulerAdapters(conventions, coverage));

const outComponents = new Map();
const outEntries = [];
const outResources = new Map();
const outUnresolved = new Map();
function addComponent(comp) {
  if (!comp || !comp.id || outComponents.has(comp.id)) return;
  outComponents.set(comp.id, comp);
}
function addEntry(id) {
  if (id && !outEntries.includes(id)) outEntries.push(id);
}
function addResource(res) {
  if (!res || !res.id) return;
  const ex = outResources.get(res.id);
  if (!ex) {
    outResources.set(res.id, { ...res, operations: [...(res.operations || [])], evidence: [...(res.evidence || [])] });
    return;
  }
  for (const op of res.operations || []) if (!ex.operations.includes(op)) ex.operations.push(op);
  for (const ev of res.evidence || []) ex.evidence.push(ev);
}
function addUnresolved(u) {
  if (!u) return;
  const key = [u.kind, u.file, u.line, u.expression, u.componentId || ''].join('|');
  if (!outUnresolved.has(key)) outUnresolved.set(key, u);
}

// 6.0 跨服务 RPC 调用组件（非入口；随调用边折叠进流，并定向到目标 rpc 入口）
for (const comp of rpcClientComps.values()) addComponent(comp);

// 6.0b RPC 服务入口（Kitex 等：controllers/rpc 下的导出方法）→ rpc 组件（入口）
for (const h of rpcHandlers) {
  const compId = 'go-rpc-' + hash8(h.id);
  addComponent({
    id: compId,
    kind: 'rpc',
    framework: 'go',
    name: `rpc ${h.recv ? h.recv + '.' : ''}${h.name}`,
    service,
    attributes: { protocol: 'kitex', handlerEntityId: h.id, service, rpcMethod: h.name, svc: svcOfPath(h.rel) },
    implRefs: [h.id],
    evidence: [{ file: h.rel, line: h.line, rule: 'go:rpc', detail: `${h.recv}.${h.name}` }],
    location: `${h.rel}:${h.line}`,
    confidence: 0.7,
  });
  addEntry(compId);
}

// 已被约定 / 插件 / 脚本认领的调用点：候选聚类只看没被认领的
const claimed = { routes: new Set(), dataaccess: new Set(), messaging: new Set(), entries: new Set(), externals: new Set() };
// 调用点 id → 数据访问分析器解析出的接收者类型
const resolvedReceivers = new Map();

const analyzerCtx = {
  results, index, resolver, adapters, service, hash8, rules,
  entityById: index.entityById,
  reverseCallers,
  claimed,
  resolvedReceivers,
  addComponent, addEntry, addResource, addUnresolved,
  conventions,
  coverage,
  deltas,
  naming: detectNamingConfig(sources.values()),
  conventionConsumers: consumerMatchers(conventions, coverage),
};

analyzeRoutes(analyzerCtx);
analyzeDataAccess(analyzerCtx);
analyzeMessaging(analyzerCtx);
analyzeEntries(analyzerCtx);
analyzeExternals(analyzerCtx);
analyzeCandidates(analyzerCtx);

// 侦察：只在 atlas recon 时输出（ATLAS_RECON=1），scan 的输出不含这些行
if (process.env.ATLAS_RECON) {
  for (const cluster of analyzeRecon(analyzerCtx)) emit('recon', cluster);
}

// 6.3b 差异脚本执行出错（抛异常 / 超时）：进未解决项，不阻断扫描
for (const { script, hook, message } of scriptErrors.values()) {
  addUnresolved({
    kind: 'script_error',
    file: script.file,
    line: 0,
    expression: hook,
    detail: `差异脚本 ${script.id} 的 ${hook} 执行失败: ${message}`,
  });
}

// 6.4 约定里的显式入口（规则表达不了的入口，由 AI 层逐个列出）
for (const e of conventions.entries || []) {
  // handler 写法：完整实体 id（go:func:path#Recv.name）、path#Recv.name 或 path#name
  const rawHandler = String(e.handler || '');
  const handlerId = [rawHandler, 'go:' + rawHandler, 'go:func:' + rawHandler].find((id) => byId.has(id)) || 'go:func:' + rawHandler;
  const ent = byId.get(handlerId);
  if (!ent) {
    addUnresolved({
      kind: 'entry_binding',
      file: String(e.handler || '').split('#')[0],
      line: 0,
      expression: String(e.handler || ''),
      detail: '约定 entries 里的 handler 不存在（可能已重命名或删除）',
    });
    continue;
  }
  const kind = e.kind === 'mq' ? 'mq' : (e.kind === 'http' ? 'http_endpoint' : 'scheduler');
  const attrs = { handlerEntityId: handlerId, source: 'go', conventionEntry: true };
  if (kind === 'scheduler') Object.assign(attrs, { schedule: e.schedule || 'cron', cron: e.schedule || 'cron' });
  if (kind === 'mq') Object.assign(attrs, { topic: e.topic || '?', direction: 'consume' });
  if (kind === 'http_endpoint') Object.assign(attrs, { httpMethod: e.method || 'ANY', path: e.path || '/' });
  const compId = 'go-entry-' + hash8(service + '|' + kind + '|' + handlerId);
  addComponent({
    id: compId,
    kind,
    framework: 'go',
    name: e.name || ent.name,
    service,
    attributes: attrs,
    implRefs: [handlerId],
    evidence: [{ file: ent.location.split(':')[0], line: Number(ent.location.split(':')[1]) || 0, rule: 'go:convention-entry', detail: e.name || ent.name }],
    location: ent.location,
    confidence: 0.7,
  });
  addEntry(compId);
  coverage.bump('entries', e.name || ent.name);
}

for (const comp of outComponents.values()) emit('component', comp);
for (const id of outEntries) emit('entry', id);
for (const res of outResources.values()) emit('resource', res);
for (const u of outUnresolved.values()) emit('unresolved', u);
if (conv.exists || deltaLoad.scripts.length) emit('coverage', coverage.snapshot());

console.error(`[atlas-go] files=${results.length} entities=${entities.length} components=${outComponents.size} entries=${outEntries.length} unresolved=${outUnresolved.size} conventions=${conv.exists ? 'project' : 'builtin'} scripts=${deltaLoad.scripts.length}`);
