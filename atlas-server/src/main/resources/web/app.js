'use strict';
/* 星图 Atlas 看板：原生 JS，零构建。数据全部来自 /api/v0（与 CLI / MCP 同源）。 */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shortPath = (p) => {
  if (!p) return '';
  const clean = String(p).replace(/:\d+$/, '');
  const parts = clean.split('/');
  return parts.length <= 2 ? clean : parts.slice(-2).join('/');
};
async function api(u, opt) {
  const r = await fetch('/api/v0' + u, opt);
  const j = await r.json().catch(() => ({ error: 'bad json' }));
  if (j.error) throw new Error(j.error);
  return j.data;
}

const S = {
  view: 'overview',
  ov: null, changes: null, flows: null, cards: null, virtual: null,
  flowId: null, flowKind: '', flowQuery: '',
  file: null, fileQuery: '',
};
const VIEW_TITLES = { overview: '总览', flows: '业务流', files: '文件卡', changes: '变更', virtual: '虚索引' };

/* ---------------- boot ---------------- */
async function boot() {
  bind();
  try {
    S.ov = await api('/overview');
    S.changes = await api('/changes');
    S.flows = await api('/flows');
    S.cards = await api('/cards');
    S.virtual = await api('/virtual');
    refreshSidebar();
    render();
  } catch (e) {
    $('#view').innerHTML = `<div class="empty">加载失败：${esc(e.message)}<br>先在项目根目录运行 <code>atlas scan</code></div>`;
  }
}

function refreshSidebar() {
  const ov = S.ov;
  $('#projName').textContent = ov.project || 'project';
  $('#projMeta').textContent = `${ov.entities} 实体 · ${ov.flows} 业务流 · ${S.changes.commitCount} 提交`;
  $('#navFlows').textContent = ov.flows;
  $('#navFiles').textContent = S.cards.length;
  $('#navCommits').textContent = S.changes.commitCount;
  $('#navVirtual').textContent = S.virtual.length;
  $('#genAt').textContent = '生成于 ' + String(ov.generatedAt || '').slice(0, 19).replace('T', ' ');
}

function bind() {
  $('#nav').addEventListener('click', e => {
    const a = e.target.closest('a[data-view]');
    if (a) setView(a.dataset.view);
  });
  $('#rescan').addEventListener('click', doRescan);
  bindSearch();
  window.addEventListener('resize', () => {
    clearTimeout(window.__fitT);
    window.__fitT = setTimeout(() => fitGraphs($('#flowDetail')), 150);
  });
  document.addEventListener('click', e => {
    const tl = e.target.closest('[data-toggle-list]');
    if (tl) { toggleFlowList(); return; }
    const n = e.target.closest('[data-node]');
    if (n) { openNode(n.dataset.node); return; }
    const a = e.target.closest('[data-act]');
    if (a) { e.preventDefault(); handleAct(a); return; }
  });
}

function setView(v) {
  S.view = v;
  render();
}

function render() {
  const v = S.view;
  $$('#nav a').forEach(a => a.classList.toggle('active', a.dataset.view === v));
  $('#viewTitle').textContent = VIEW_TITLES[v] || v;
  if (v === 'overview') renderOverview();
  else if (v === 'flows') renderFlows();
  else if (v === 'files') renderFiles();
  else if (v === 'changes') renderChanges();
  else if (v === 'virtual') renderVirtual();
}

function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3400);
}

async function doRescan() {
  const btn = $('#rescan');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '扫描中…';
  try {
    const r = await api('/rescan', { method: 'POST' });
    S.ov = await api('/overview');
    S.changes = await api('/changes');
    S.flows = await api('/flows');
    S.cards = await api('/cards');
    S.virtual = await api('/virtual');
    S.flowId = null;
    S.file = null;
    refreshSidebar();
    toast(`✓ 重扫完成 ${r.durationMs}ms · 业务流 ${r.flows} · 提交 ${r.commits}`);
    render();
  } catch (e) {
    toast('重扫失败：' + e.message);
  }
  btn.disabled = false;
  btn.textContent = old || '↻ 重扫';
}

/* ---------------- overview ---------------- */
function tile(n, l) {
  return `<div class="tile"><b>${esc(n)}</b><span>${esc(l)}</span></div>`;
}

function renderOverview() {
  const ov = S.ov;
  const ch = S.changes;
  const kinds = Object.entries(ov.componentsByKind || {}).sort((a, b) => b[1] - a[1]);
  const domains = Object.entries(ov.flowsByDomain || {}).sort((a, b) => b[1] - a[1]).slice(0, 12);
  const maxK = Math.max(1, ...kinds.map(x => x[1]));
  const maxD = Math.max(1, ...domains.map(x => x[1]));
  const langRows = (ov.languages || []).map(l => {
    const pct = Math.round(100 * (l.parsed || 0) / Math.max(1, l.files || 1));
    return `<div class="bar"><label>${esc(l.lang)}</label><div class="track"><div class="fill" style="width:${pct}%"></div></div><b>${l.files}</b></div>`;
  }).join('');
  const langsNote = (ov.languages || []).map(l => `${l.lang} 已解析 ${l.parsed}${l.unparsed ? ' / 未解析 ' + l.unparsed : ''}`).join(' · ');
  $('#view').innerHTML = `
  <div class="tiles">
    ${tile(ov.entities, '实体 ENTITIES')}
    ${tile(ov.flows, '业务流 FLOWS')}
    ${tile(ov.components, '通用组件 COMPONENTS')}
    ${tile(ov.resources, '资源 RESOURCES')}
    ${tile(ch.commitCount, 'GIT 提交 COMMITS')}
    ${tile(S.virtual.length, '虚索引 VIRTUAL')}
  </div>
  <div class="grid2">
    <div class="card"><h3>语言覆盖 <small>${esc(langsNote)}</small></h3>${langRows || '<div class="muted">无</div>'}</div>
    <div class="card">
      <h3>服务 <small>${(ov.services || []).length}</small></h3>
      <div class="chips">${(ov.services || []).map(s => `<span class="pill g">${esc(s)}</span>`).join('') || '<span class="muted">—</span>'}</div>
      <h3 style="margin-top:14px">业务流类型</h3>
      <div class="chips">${Object.entries(ov.flowsByKind || {}).map(([k, v]) => `<span class="badge k-${esc(k)}">${esc(k)} ×${v}</span>`).join(' ') || '<span class="muted">—</span>'}</div>
    </div>
    <div class="card"><h3>通用组件分布 <small>gateway / http_endpoint / rpc / db / mq / scheduler …</small></h3>
      <div class="bars">${kinds.map(([k, v]) => `<div class="bar"><label>${esc(k)}</label><div class="track"><div class="fill" style="width:${Math.round(100 * v / maxK)}%"></div></div><b>${v}</b></div>`).join('')}</div>
    </div>
    <div class="card"><h3>业务域 Top ${domains.length} <small>按写资源指纹（主表）</small></h3>
      <div class="bars">${domains.map(([k, v]) => `<div class="bar"><label>${esc(k)}</label><div class="track"><div class="fill" style="width:${Math.round(100 * v / maxD)}%"></div></div><b>${v}</b></div>`).join('')}</div>
    </div>
  </div>
  <div class="card"><h3>最近提交 <small>实现级变更 · 来自 git log</small></h3>
    ${(ch.commits || []).slice(0, 8).map(c => `<div class="row"><div class="r1"><span class="badge">${esc((c.hash || '').slice(0, 7))}</span><b>${esc(c.subject)}</b><span class="muted" style="margin-left:auto;font-size:10.5px">${esc((c.date || '').slice(0, 10))} · ${esc(c.author)}</span></div></div>`).join('') || '<div class="muted">没有 Git 提交</div>'}
  </div>`;
}

/* ---------------- flows ---------------- */
function filterFlows() {
  const q = S.flowQuery.trim().toLowerCase();
  return (S.flows || []).filter(f => {
    if (S.flowKind && f.kind !== S.flowKind) return false;
    if (!q) return true;
    return [f.name, f.trigger, f.domain, f.service, f.id].some(x => String(x || '').toLowerCase().includes(q));
  });
}
function flowRow(f) {
  return `<div class="frow ${S.flowId === f.id ? 'active' : ''}" data-flow="${esc(f.id)}">
    <div class="t1"><span class="name">${esc(f.name)}</span></div>
    <div class="t2"><span class="badge k-${esc(f.kind)}">${esc(f.kind)}</span> <span class="badge rw-${esc(f.readWrite)}">${esc(f.readWrite)}</span> ${esc(f.trigger || '')} · ${esc(f.domain || '')}</div>
  </div>`;
}
function renderFlows() {
  const kinds = [...new Set((S.flows || []).map(f => f.kind))].filter(Boolean);
  const list = filterFlows();
  const left = `<div class="pane">
    <div class="pane-head">
      <input id="flowQ" placeholder="筛选业务流…" value="${esc(S.flowQuery)}">
      <select id="flowKind"><option value="">全部</option>${kinds.map(k => `<option value="${esc(k)}" ${S.flowKind === k ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select>
    </div>
    <div class="list" id="flowList">${list.map(flowRow).join('') || '<div class="empty">没有匹配的业务流</div>'}</div>
  </div>`;
  const detail = S.flowId && S.flowDetail ? flowDetailHtml(S.flowDetail) : '<div class="empty">从左侧选择一条业务流</div>';
  $('#view').innerHTML = `<div class="split${S.flowListCollapsed ? ' collapsed' : ''}">${left}<div class="pane"><div class="detail" id="flowDetail">${detail}</div></div></div>`;
  fitGraphs($('#flowDetail'));
  const refreshList = () => {
    $('#flowList').innerHTML = filterFlows().map(flowRow).join('') || '<div class="empty">没有匹配的业务流</div>';
  };
  $('#flowQ').oninput = e => { S.flowQuery = e.target.value; refreshList(); };
  $('#flowKind').onchange = e => { S.flowKind = e.target.value; refreshList(); };
  $('#flowList').onclick = e => {
    const row = e.target.closest('[data-flow]');
    if (row) selectFlow(row.dataset.flow);
  };
}
function flowDetailHtml(d) {
  const f = d.flow;
  const entById = {};
  (d.entities || []).forEach(e => { entById[e.id] = e; });
  const compById = {};
  (d.components || []).forEach(c => { compById[c.id] = c; });
  const steps = (f.businessNodes || []).map((nid, i) => {
    const e = entById[nid];
    return `<div class="row click" data-node="${esc(nid)}"><div class="r1"><span class="step-idx">${i + 1}</span><b>${esc(e ? e.name : nid)}</b>${e ? `<span class="badge">${esc(e.layer)}</span>` : ''}</div>
      <div class="r2">${esc(e ? e.qualifiedName : '')} <span class="loc">${esc(e ? e.location : '')}</span>${e && e.doc ? ' · ' + esc(e.doc) : ''}</div></div>`;
  }).join('') || '<div class="muted">—</div>';
  const comps = (f.collapsedComponents || []).map(cid => {
    const c = compById[cid];
    if (!c) return `<div class="row"><div class="r1"><b>${esc(cid)}</b></div></div>`;
    const attr = c.attributes ? Object.entries(c.attributes).filter(([, v]) => v !== null && v !== '' && !(Array.isArray(v) && !v.length)).slice(0, 4).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(',') : v}`).join('　') : '';
    return `<div class="row click" data-node="${esc(c.id)}"><div class="r1"><span class="badge">${esc(c.kind)}</span><b>${esc(c.name)}</b></div><div class="r2">${esc(attr).slice(0, 220)}</div></div>`;
  }).join('') || '<div class="muted">—</div>';
  const ev = (f.evidence || []).slice(0, 8).map(e => `<div class="xrow" style="font-size:11px">${esc(e.file)}:${e.line} <span class="muted">${esc(e.rule || '')}</span> ${esc(e.detail || '')}</div>`).join('') || '<span class="muted">—</span>';
  return `<div class="detail-tools"><button class="btn sm" data-toggle-list>${S.flowListCollapsed ? '展开列表' : '收起列表'}</button></div>
  <h2>${esc(f.name)}</h2>
  <div class="kv">
    <span>id <b>${esc(f.id)}</b></span>
    <span>类型 <span class="badge k-${esc(f.kind)}">${esc(f.kind)}</span></span>
    <span>读写 <span class="badge rw-${esc(f.readWrite)}">${esc(f.readWrite)}</span></span>
    <span>域 <b>${esc(f.domain || '—')}</b></span>
    <span>服务 <b>${esc(f.service || '—')}</b></span>
    <span>置信度 <b>${f.confidence ?? '—'}</b></span>
    <span>边 <b>${(d.edges || []).length}</b></span>
  </div>
  <div class="doc">触发：<code>${esc(f.trigger || '')}</code>${f.aliases && f.aliases.length ? '　别名：' + f.aliases.map(a => `<code>${esc(a)}</code>`).join(' ') : ''}${f.subflows && f.subflows.length ? '　跨服务子流：' + f.subflows.map(a => `<code>${esc(a)}</code>`).join(' ') : ''}</div>
  <h4>业务流图 <small class="muted" style="font-weight:400">实线=业务调用 · 虚线=通用组件 · 点节点看详情</small></h4>
  ${flowGraphHtml(d)}
  <h4>业务节点（${(f.businessNodes || []).length}）</h4>${steps}
  <h4>折叠组件（${(f.collapsedComponents || []).length}）</h4>${comps}
  <h4>证据</h4>${ev}`;
}

/* 业务流程图形视图：入口 → 业务节点（实线）→ 通用组件（虚线），按层从左到右排版 */
function flowGraphHtml(d) {
  const f = d.flow;
  const ids = [...new Set(f.nodeIds || [])];
  if (!ids.length) return '';
  const entById = {}, compById = {};
  (d.entities || []).forEach(e => { entById[e.id] = e; });
  (d.components || []).forEach(c => { compById[c.id] = c; });
  const edges = (d.edges || []).filter(e => ids.includes(e.from) && ids.includes(e.to));
  const entrySet = new Set(f.entryIds || []);
  const isFolded = id => compById[id] && compById[id].kind !== 'http_endpoint' && !entrySet.has(id);
  const bizIds = ids.filter(id => !isFolded(id));
  // 层次只沿业务调用 / 入口边走；折叠组件统一放最后一列
  const layerEdges = edges.filter(e => e.kind !== 'uses_component' && bizIds.includes(e.from) && bizIds.includes(e.to));
  const adj = {};
  bizIds.forEach(i => { adj[i] = []; });
  layerEdges.forEach(e => { adj[e.from].push(e.to); });
  const level = {};
  let roots = (f.entryIds || []).filter(i => bizIds.includes(i));
  if (!roots.length) roots = bizIds.filter(i => !layerEdges.some(e => e.to === i));
  if (!roots.length && bizIds.length) roots = [bizIds[0]];
  const q = [...roots];
  roots.forEach(r => { level[r] = 0; });
  while (q.length) {
    const u = q.shift();
    for (const v of (adj[u] || [])) {
      if (level[v] === undefined) { level[v] = level[u] + 1; q.push(v); }
    }
  }
  let maxL = 0;
  Object.values(level).forEach(v => { if (v > maxL) maxL = v; });
  bizIds.forEach(i => { if (level[i] === undefined) level[i] = maxL; });
  const compCol = maxL + 1;
  ids.filter(isFolded).forEach(i => { level[i] = compCol; });
  const nCols = compCol + 1;
  const cols = Array.from({ length: nCols }, () => []);
  ids.forEach(i => cols[level[i]].push(i));
  for (let l = 1; l < compCol; l++) {
    const prevIdx = {};
    cols[l - 1].forEach((id, i) => { prevIdx[id] = i; });
    cols[l].sort((a, b) => {
      const sc = id => {
        const ins = layerEdges.filter(e => e.to === id && prevIdx[e.from] !== undefined).map(e => prevIdx[e.from]);
        return ins.length ? ins.reduce((x, y) => x + y, 0) / ins.length : 1e6;
      };
      return sc(a) - sc(b);
    });
  }
  const W = 188, H = 50, CG = 30, RG = 14, PAD = 14;
  const maxRows = Math.max(...cols.map(c => c.length));
  const width = PAD * 2 + nCols * W + (nCols - 1) * CG;
  const height = PAD * 2 + maxRows * H + (maxRows - 1) * RG;
  const pos = {};
  cols.forEach((col, l) => col.forEach((id, i) => { pos[id] = { x: PAD + l * (W + CG), y: PAD + i * (H + RG) }; }));
  const paths = [];
  const seen = new Set();
  edges.forEach(e => {
    const key = e.from + '>' + e.to;
    if (seen.has(key)) return;
    seen.add(key);
    const a = pos[e.from], b = pos[e.to];
    if (!a || !b) return;
    const dashed = e.kind === 'uses_component' || isFolded(e.from) || isFolded(e.to);
    const stroke = dashed ? '#8a9188' : '#2f6b4f';
    const marker = dashed ? 'arrc' : 'arr';
    if (b.x > a.x) {
      const sx = a.x + W, sy = a.y + H / 2, tx = b.x, ty = b.y + H / 2;
      const mx = (sx + tx) / 2;
      paths.push(`<path d="M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}" fill="none" stroke="${stroke}" stroke-width="1.5" ${dashed ? 'stroke-dasharray="4 3"' : ''} marker-end="url(#${marker})"/>`);
    } else {
      const sx = a.x + W / 2, sy = a.y + H, tx = b.x + W / 2, ty = b.y + H;
      const dip = Math.max(sy, ty) + 24;
      paths.push(`<path d="M ${sx} ${sy} C ${sx} ${dip}, ${tx} ${dip}, ${tx} ${ty}" fill="none" stroke="${stroke}" stroke-width="1.5" ${dashed ? 'stroke-dasharray="4 3"' : ''} marker-end="url(#${marker})"/>`);
    }
  });
  const svg = `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs>
    <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#2f6b4f"/></marker>
    <marker id="arrc" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#8a9188"/></marker>
  </defs>${paths.join('')}</svg>`;
  const nodesHtml = ids.map(id => {
    const e = entById[id], c = compById[id];
    let cls = 'gnode', badge = '', name = id, sub = '';
    if (e) {
      const entryLayer = e.layer === 'ENTRY';
      cls += entryLayer ? ' entry' : ' biz';
      badge = `<span class="gb">${esc(entryLayer ? '入口' : e.layer)}</span>`;
      name = esc(e.name);
      const parts = String(e.qualifiedName || '').split('.');
      sub = esc(parts.length > 1 ? parts.slice(-2).join('.') : (e.qualifiedName || ''));
    } else if (c) {
      const entryComp = c.kind === 'http_endpoint' || entrySet.has(id);
      cls += entryComp ? ' entry' : ' comp';
      badge = `<span class="gb">${esc(entryComp ? '入口' : c.kind)}</span>`;
      name = esc(c.name);
      const at = c.attributes || {};
      if (c.kind === 'db') sub = esc(`${(at.tables || []).join(', ') || at.mapper || ''} · ${at.operation || ''}`.trim());
      else sub = esc(Object.entries(at).slice(0, 2).map(([k, v]) => `${k}=${v}`).join(' '));
    }
    const p = pos[id];
    return `<div class="${cls}" data-node="${esc(id)}" title="${esc(name)}" style="left:${p.x}px;top:${p.y}px;width:${W}px;height:${H}px"><div class="gn">${badge}${name}</div><div class="gs">${sub}</div></div>`;
  }).join('');
  return `<div class="graph-wrap"><div class="flowgraph" style="width:${width}px;height:${height}px">${svg}${nodesHtml}</div></div>`;
}

function fitGraphs(rootEl) {
  if (!rootEl) return;
  rootEl.querySelectorAll('.graph-wrap').forEach(wrap => {
    const inner = wrap.querySelector('.flowgraph');
    if (!inner) return;
    const W = parseFloat(inner.style.width) || 1;
    const H = parseFloat(inner.style.height) || 1;
    const avail = wrap.clientWidth || 700;
    const s = Math.min(1, avail / W);
    inner.style.transform = `scale(${s})`;
    inner.style.transformOrigin = 'top left';
    wrap.style.height = Math.round(H * s) + 'px';
  });
}

function toggleFlowList() {
  S.flowListCollapsed = !S.flowListCollapsed;
  const sp = $('#view .split');
  if (sp) sp.classList.toggle('collapsed', !!S.flowListCollapsed);
  $$('[data-toggle-list]').forEach(b => { b.textContent = S.flowListCollapsed ? '展开列表' : '收起列表'; });
  fitGraphs($('#flowDetail'));
}
async function selectFlow(id) {
  S.flowId = id;
  if (S.view !== 'flows') { S.view = 'flows'; render(); }
  $$('#flowList .frow').forEach(r => r.classList.toggle('active', r.dataset.flow === id));
  const host = $('#flowDetail');
  if (!host) return;
  host.innerHTML = '<div class="muted" style="padding:10px">加载中…</div>';
  try {
    S.flowDetail = await api('/flows/' + encodeURIComponent(id));
    host.innerHTML = flowDetailHtml(S.flowDetail);
    fitGraphs(host);
  } catch (e) {
    host.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

/* ---------------- files / cards ---------------- */
function filterFiles() {
  const q = S.fileQuery.trim().toLowerCase();
  let list = S.cards || [];
  if (q) list = list.filter(c => c.file.toLowerCase().includes(q) || String(c.purpose || '').toLowerCase().includes(q) || String(c.service || '').toLowerCase().includes(q));
  return list.slice(0, 600);
}
function fileRow(c) {
  const base = c.file.split('/').pop();
  return `<div class="frow ${S.file === c.file ? 'active' : ''}" data-file="${esc(c.file)}">
    <div class="t1"><span class="name">${esc(base)}</span></div>
    <div class="t2">${esc(c.service || '')} · 函数 ${c.functions} · 类 ${c.classes}${c.purpose ? ' · ' + esc(c.purpose.slice(0, 30)) : ''}</div>
  </div>`;
}
function renderFiles() {
  const list = filterFiles();
  $('#view').innerHTML = `<div class="split">
    <div class="pane">
      <div class="pane-head"><input id="fileQ" placeholder="筛选文件卡（路径 / 名称 / 摘要）…" value="${esc(S.fileQuery)}"></div>
      <div class="list" id="fileList">${list.map(fileRow).join('') || '<div class="empty">没有匹配的文件</div>'}</div>
    </div>
    <div class="pane"><div class="detail" id="cardDetail">${S.card ? cardHtml(S.card) : '<div class="empty">从左侧选择一张文件卡<br>（文件卡 = 职责摘要 + 入口 + 依赖 + 涉及表 + 函数子卡 + 变更历史）</div>'}</div></div>
  </div>`;
  $('#fileQ').oninput = e => {
    S.fileQuery = e.target.value;
    $('#fileList').innerHTML = filterFiles().map(fileRow).join('') || '<div class="empty">没有匹配的文件</div>';
  };
  $('#fileList').onclick = e => {
    const row = e.target.closest('[data-file]');
    if (row) selectFile(row.dataset.file);
  };
}
function cardHtml(c) {
  const base = c.file.split('/').pop();
  const eps = (c.endpoints || []).map(e => `<span class="pill b">${esc(e.name || ((e.httpMethod || '') + ' ' + (e.path || '')))}</span>`).join(' ');
  const tabs = (c.tables || []).map(t => `<span class="pill a">${esc(t.name)} <span class="muted">${esc((t.operations || []).join('/'))}</span></span>`).join(' ');
  const deps = (c.dependencies || []).map(d => `<div class="xrow" style="font-size:11px">${esc(shortPath(d.file))} <span class="muted">×${d.count}</span></div>`).join('') || '<span class="muted">—</span>';
  const depsBy = (c.dependents || []).map(d => `<div class="xrow" style="font-size:11px">${esc(shortPath(d.file))} <span class="muted">×${d.count}</span></div>`).join('') || '<span class="muted">—</span>';
  const fns = (c.functions || []).map(f => {
    const anns = (f.annotations || []).map(a => `<span class="badge">@${esc(a)}</span>`).join(' ');
    const calls = (f.calls || []).slice(0, 10).map(x => `<div class="xrow">→ ${esc(x.name)} <span class="muted">${esc(shortPath(x.location || ''))}</span></div>`).join('') || '<span class="muted">—</span>';
    const calledBy = (f.calledBy || []).slice(0, 10).map(x => `<div class="xrow">← ${esc(x.name)} <span class="muted">${esc(shortPath(x.location || ''))}</span></div>`).join('') || '<span class="muted">—</span>';
    return `<details class="fn">
      <summary><span class="fname">${esc(f.name)}</span><span class="sig">${esc(f.signature)}</span>${anns}<span class="cnt">L${f.line} · 调用 ×${f.callCount} · 被调用 ×${f.calledByCount}</span></summary>
      <div class="fn-body">
        ${f.doc ? `<div class="doc">${esc(f.doc)}</div>` : ''}
        <div class="kv"><span>qualifiedName <b>${esc(f.qualifiedName)}</b></span>${f.layer ? `<span>层 <b>${esc(f.layer)}</b></span>` : ''}</div>
        <div style="font-size:11px"><b>调用（${(f.calls || []).length}）</b>${calls}</div>
        <div style="font-size:11px;margin-top:6px"><b>被调用（${(f.calledBy || []).length}）</b>${calledBy}</div>
        <div class="act"><button class="btn sm" data-act="impact" data-id="${esc(f.id)}">影响面</button><button class="btn sm" data-act="history" data-id="${esc(f.id)}">变更历史</button><button class="btn sm" data-act="related" data-id="${esc(f.id)}">关联</button></div>
      </div>
    </details>`;
  }).join('') || '<div class="muted">无函数</div>';
  const commits = (c.commits || []).slice(0, 6).map(ci => `<div class="row"><div class="r1"><span class="badge">${esc((ci.hash || '').slice(0, 7))}</span><b>${esc(ci.subject)}</b><span class="muted" style="margin-left:auto;font-size:10.5px">${esc((ci.date || '').slice(0, 10))} · ${esc(ci.author)}</span></div></div>`).join('') || '<div class="muted">该文件暂无 Git 提交</div>';
  const fchanges = (c.changes || []).map(x => `<div class="row"><div class="r1"><span class="badge" style="background:var(--accent);color:#fff;border-color:var(--accent)">功能变更</span><b>${esc(x.title)}</b></div>${x.intent ? `<div class="r2">${esc(x.intent)}</div>` : ''}</div>`).join('');
  return `<h2>${esc(base)}</h2>
  <div class="mono muted" style="font-size:11px">${esc(c.file)}</div>
  <div class="doc">${esc(c.purpose || '（暂无摘要）')}</div>
  <div class="kv"><span>服务 <b>${esc(c.service || '—')}</b></span><span>类 <b>${(c.types || []).length}</b></span><span>函数 <b>${(c.functions || []).length}</b></span><span>入口 <b>${(c.endpoints || []).length}</b></span><span>涉及表 <b>${(c.tables || []).length}</b></span></div>
  ${eps ? `<h4>入口</h4><div class="chips">${eps}</div>` : ''}
  ${tabs ? `<h4>涉及表</h4><div class="chips">${tabs}</div>` : ''}
  <div class="grid2" style="margin:4px 0 0">
    <div><h4>依赖文件</h4>${deps}</div>
    <div><h4>被依赖</h4>${depsBy}</div>
  </div>
  <h4>函数子卡（${(c.functions || []).length}）</h4>${fns}
  <h4>变更历史 · Git 提交（${(c.commits || []).length}）</h4>${commits}${fchanges}`;
}
async function selectFile(file) {
  S.file = file;
  if (S.view !== 'files') { S.view = 'files'; render(); }
  $$('#fileList .frow').forEach(r => r.classList.toggle('active', r.dataset.file === file));
  const host = $('#cardDetail');
  if (!host) return;
  host.innerHTML = '<div class="muted" style="padding:10px">加载中…</div>';
  try {
    const c = await api('/card?file=' + encodeURIComponent(file));
    S.card = c;
    host.innerHTML = cardHtml(c);
  } catch (e) {
    host.innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

/* ---------------- changes ---------------- */
function renderChanges() {
  const ch = S.changes;
  const funcHtml = (ch.functional || []).map(c => `<div class="row">
      <div class="r1"><span class="badge" style="background:var(--accent);color:#fff;border-color:var(--accent)">${esc(c.id)}</span><b>${esc(c.title)}</b></div>
      ${c.intent ? `<div class="r2">${esc(c.intent)}</div>` : ''}
      ${(c.files || []).length ? `<div class="r2">文件：${c.files.map(f => `<code>${esc(shortPath(f))}</code>`).join(' ')}</div>` : ''}
      ${(c.commits || []).length ? `<div class="r2">关联提交：${c.commits.map(h => `<span class="badge">${esc(String(h).slice(0, 7))}</span>`).join(' ')}</div>` : ''}
      <div class="r2">${esc(String(c.createdAt || '').slice(0, 19).replace('T', ' '))} · 来源 ${esc(c.source || 'manual')}</div>
    </div>`).join('');
  const commitHtml = (ch.commits || []).slice(0, 120).map(c => `<details class="commit">
      <summary><span class="hash">${esc((c.hash || '').slice(0, 7))}</span><span class="sub">${esc(c.subject)}</span><span class="who">${esc((c.date || '').slice(0, 10))} · ${esc(c.author)}</span></summary>
      <div class="files">${(c.files || []).map(f => `<div class="f"><span class="st st-${esc(f.status)}">${esc(f.status)}</span>${esc(f.path)}${f.oldPath ? ` <span class="muted">← ${esc(f.oldPath)}</span>` : ''}</div>`).join('')}</div>
    </details>`).join('');
  $('#view').innerHTML = `<div class="split">
    <div class="pane"><div class="pane-head"><b>功能级变更</b><span class="muted" style="margin-left:auto">${(ch.functional || []).length} 条 · 人工/AI 补记</span></div>
      <div class="list" style="padding:10px">${funcHtml || `<div class="empty">还没有功能级变更<br>用 CLI 补记：<code>atlas change add --title … --intent … --files … --commits …</code></div>`}</div></div>
    <div class="pane"><div class="pane-head"><b>实现级变更 · Git 提交</b><span class="muted" style="margin-left:auto">${ch.commitCount} 个提交（显示最近 ${Math.min(120, ch.commitCount)}）</span></div>
      <div class="list" style="padding:10px">${commitHtml || '<div class="empty">该目录不是 Git 仓库，或没有提交</div>'}</div></div>
  </div>`;
}

/* ---------------- virtual ---------------- */
function renderVirtual() {
  const refs = S.virtual || [];
  const kb = k => (k === 'concept' ? 'p' : k === 'note' ? 'a' : 'g');
  const html = refs.map(r => `<div class="row">
      <div class="r1"><span class="badge">${esc(r.id)}</span><span class="pill ${kb(r.kind)}">${esc(r.kind)}</span><b>${esc(r.label || '')}</b><span class="muted" style="margin-left:auto;font-size:10.5px">${esc(String(r.createdAt || '').slice(0, 10))}</span></div>
      <div class="r2">${esc(r.from)} ↔ ${esc(r.to)}</div>
      ${r.note ? `<div class="r2" style="color:#39413a">${esc(r.note)}</div>` : ''}
    </div>`).join('');
  $('#view').innerHTML = `<div class="card"><h3>虚索引 <small>一跳软引用 · 真相源 .atlas/virtual_refs.yml</small></h3>
    ${html || `<div class="empty">还没有虚索引<br>用 CLI 添加：<code>atlas link &lt;from&gt; &lt;to&gt; --kind concept --label … --note …</code></div>`}</div>`;
}

/* ---------------- node drawer ---------------- */
async function openNode(id) {
  const panel = $('#panel');
  panel.classList.remove('hidden');
  panel.innerHTML = `<div class="p-head"><b>节点详情</b><button class="x" data-close>关闭 ✕</button></div><div class="p-body"><span class="muted">加载中…</span></div>`;
  panel.querySelector('[data-close]').onclick = () => panel.classList.add('hidden');
  try {
    const d = await api('/nodes/' + encodeURIComponent(id));
    const e = d.entity, c = d.component;
    let head = '';
    if (e) {
      head = `<h2 style="margin:0 0 4px;font-size:15px">${esc(e.name)}</h2>
        <div class="mono muted" style="font-size:11px">${esc(e.qualifiedName)}</div>
        <div class="kv"><span>类型 <b>${esc(e.kind)}</b></span><span>层 <b>${esc(e.layer)}</b></span><span>角色 <b>${esc(e.role || '—')}</b></span><span>服务 <b>${esc(e.service || '—')}</b></span></div>
        <div class="kv"><span>位置 <b>${esc(e.location)}</b></span></div>
        ${e.doc ? `<div class="doc">${esc(e.doc)}</div>` : ''}
        <div class="chips">${(e.annotations || []).map(a => `<span class="badge">@${esc(a.name)}</span>`).join(' ')}</div>`;
    } else if (c) {
      head = `<h2 style="margin:0 0 4px;font-size:15px">${esc(c.name)}</h2>
        <div class="kv"><span>组件 <b>${esc(c.kind)}</b></span><span>框架 <b>${esc(c.framework || '—')}</b></span><span>服务 <b>${esc(c.service || '—')}</b></span></div>
        <pre>${esc(JSON.stringify(c.attributes || {}, null, 2))}</pre>`;
    }
    const flows = (d.flows || []).map(f => `<div class="xrow" style="font-size:11px">${esc(f.name)} <span class="muted">${esc(f.kind)} · ${esc(f.domain || '')}</span></div>`).join('') || '<span class="muted">—</span>';
    const ev = (e ? e.evidence : c ? c.evidence : []) || [];
    panel.querySelector('.p-body').innerHTML = `${head}
      <h4 style="margin:14px 0 6px;font-size:12px;color:var(--green)">所属业务流（${(d.flows || []).length}）</h4>${flows}
      <h4 style="margin:14px 0 6px;font-size:12px;color:var(--green)">证据（${ev.length}）</h4>
      ${ev.slice(0, 6).map(x => `<div class="xrow" style="font-size:11px">${esc(x.file)}:${x.line} · ${esc(x.rule || '')} ${esc(x.detail || '')}</div>`).join('') || '<span class="muted">—</span>'}
      <div class="act"><button class="btn sm" data-act="impact" data-id="${esc(id)}">影响面</button><button class="btn sm" data-act="history" data-id="${esc(id)}">变更历史</button><button class="btn sm" data-act="related" data-id="${esc(id)}">关联</button></div>`;
  } catch (err) {
    panel.querySelector('.p-body').innerHTML = `<div class="empty">加载失败：${esc(err.message)}</div>`;
  }
}

/* ---------------- history / impact / related actions ---------------- */
async function handleAct(btn) {
  const act = btn.dataset.act, id = btn.dataset.id;
  const parent = btn.parentElement;
  let host = null;
  let anchor = parent.nextElementSibling;
  let last = parent;
  while (anchor && anchor.classList && anchor.classList.contains('act-out')) {
    if (anchor.dataset.act === act) { host = anchor; break; }
    last = anchor;
    anchor = anchor.nextElementSibling;
  }
  if (!host) {
    host = document.createElement('div');
    host.className = 'extra act-out';
    host.dataset.act = act;
    last.after(host);
  }
  host.innerHTML = '<span class="muted">加载中…</span>';
  try {
    if (act === 'history') {
      const h = await api('/history/' + encodeURIComponent(id));
      host.innerHTML = `<b>变更历史</b> · 文件 <code>${esc(shortPath(h.file || '—'))}</code> · 提交 ${(h.commits || []).length} · 功能变更 ${(h.changes || []).length}` +
        (h.commits || []).slice(0, 5).map(c => `<div class="xrow"><span class="badge">${esc((c.hash || '').slice(0, 7))}</span> ${esc(c.subject)} <span class="muted">${esc((c.date || '').slice(0, 10))}</span></div>`).join('') +
        (h.changes || []).map(c => `<div class="xrow">【功能】${esc(c.title)}${c.intent ? ' — ' + esc(c.intent) : ''}</div>`).join('');
    } else if (act === 'impact') {
      const m = await api('/impact/' + encodeURIComponent(id) + '?depth=3');
      host.innerHTML = `<b>影响面</b> · 波及节点 ${m.nodeCount} · 业务流 ${m.flowCount}` +
        (m.nodes || []).slice(0, 8).map(n => `<div class="xrow">[d${n.depth}] ${esc(n.name)} <span class="muted">${esc(n.kind || '')} · ${esc(shortPath(n.location || ''))}</span></div>`).join('') +
        (m.flows || []).slice(0, 4).map(f => `<div class="xrow">flow · ${esc(f.name)}</div>`).join('');
    } else if (act === 'related') {
      const m = await api('/related/' + encodeURIComponent(id));
      host.innerHTML = `<b>关联</b> · 虚索引 ${(m.refs || []).length} · 业务流 ${(m.flows || []).length}` +
        (m.refs || []).map(r => `<div class="xrow">[${esc(r.kind)}] ${esc(r.label || '')} ${esc(r.from)} ↔ ${esc(r.to)}</div>`).join('') +
        (m.flows || []).slice(0, 4).map(f => `<div class="xrow">flow · ${esc(f.name)}</div>`).join('');
    }
  } catch (e) {
    host.innerHTML = `<span class="muted">加载失败：${esc(e.message)}</span>`;
  }
}

/* ---------------- search ---------------- */
let searchTimer = null;
function bindSearch() {
  const q = $('#q'), hits = $('#hits');
  q.addEventListener('input', () => {
    clearTimeout(searchTimer);
    const v = q.value.trim();
    if (!v) { hits.classList.add('hidden'); return; }
    searchTimer = setTimeout(() => doSearch(v), 220);
  });
  q.addEventListener('keydown', e => {
    if (e.key === 'Enter') doSearch(q.value.trim());
    if (e.key === 'Escape') hits.classList.add('hidden');
  });
  document.addEventListener('click', e => {
    if (!e.target.closest('.search')) hits.classList.add('hidden');
  });
}
async function doSearch(v) {
  if (!v) return;
  const hits = $('#hits');
  try {
    const list = await api('/search?q=' + encodeURIComponent(v));
    hits.innerHTML = '';
    if (!list.length) {
      hits.innerHTML = '<div class="hit"><span class="muted">没有结果</span></div>';
      hits.classList.remove('hidden');
      return;
    }
    list.slice(0, 30).forEach(h => {
      const d = document.createElement('div');
      d.className = 'hit';
      d.innerHTML = `<span class="t">${esc(h.type)}</span><span class="n">${esc(h.name)}</span><span class="s">${esc(h.subtitle || '')}</span>`;
      d.onclick = () => { hits.classList.add('hidden'); $('#q').value = ''; gotoHit(h); };
      hits.appendChild(d);
    });
    hits.classList.remove('hidden');
  } catch (e) { /* ignore */ }
}
async function gotoHit(h) {
  if (h.type === 'flow') {
    setView('flows');
    await selectFlow(h.id);
    return;
  }
  if (h.type === 'entity') {
    try {
      const d = await api('/nodes/' + encodeURIComponent(h.id));
      const loc = d.entity && d.entity.location || '';
      const file = loc.replace(/:\d+$/, '');
      if (file) { setView('files'); await selectFile(file); }
    } catch (e) { /* ignore */ }
    openNode(h.id);
    return;
  }
  openNode(h.id);
}

boot();
