'use strict';
/* 星图 Atlas · 业务流看板
   数据只读 view-model（AI 已划定的业务分组 / 入口 / 步骤 / 资源），不再消费旧扫描器的 flows / domains。 */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const S = {
  vm: null,
  isSample: false,
  groupId: null,
  entryId: null,
  q: '',
  sel: null,
  chain: null,
};

/* ---------- 枚举与配色 ---------- */
const STATUS = {
  verified: { cls: 'ok', text: '已核实', tag: 'tag-ok' },
  unverified: { cls: 'warn', text: '待确认', tag: 'tag-warn' },
  refuted: { cls: 'low', text: '已驳回', tag: 'tag-low' },
};
const LINK_COLORS = {
  http: '#2a7f52',
  schedule: '#5b8c3a',
  flow: '#8a9c93',
  rpc: '#0e7490',
  kafka_produce: '#b7791f',
  kafka_consume: '#6b46c1',
  db: '#2b6cb0',
  redis: '#c53030',
};
const LINK_LABEL = {
  http: 'HTTP 入口',
  schedule: '定时入口',
  flow: '步骤流转',
  rpc: 'RPC 调用',
  kafka_produce: 'Kafka 生产',
  kafka_consume: 'Kafka 消费',
  db: '数据库',
  redis: 'Redis',
};
const LEGEND_LINKS = ['http', 'schedule', 'flow', 'kafka_produce', 'kafka_consume', 'rpc'];
const ATT_TYPE = {
  db: { tag: '数据库', cls: 'tag-db' },
  redis: { tag: 'Redis', cls: 'tag-redis' },
  kafka: { tag: 'Kafka', cls: 'tag-kafka' },
  dao: { tag: 'DAO', cls: 'tag-dao' },
};
const FIELD_LABEL = {
  method: '方法',
  path: '路径',
  cron: 'Cron 表达式',
  handler: '入口方法',
  service: '服务',
  topic: 'Topic',
  role: '角色',
  group: '消费组',
  note: '备注',
  table: '表名',
  operation: '操作',
  className: '类名',
  key: 'Key',
  structure: '结构',
  ttl: 'TTL',
  description: '说明',
  methods: '方法',
};
const ROW_KEYS = ['method', 'path', 'cron', 'handler', 'service', 'topic', 'role', 'group', 'table', 'operation', 'className', 'key', 'structure', 'ttl', 'description', 'note'];

function statusOf(st) { return STATUS[st] || null; }
function statusDot(st) {
  const m = statusOf(st);
  return m ? `<i class="status-dot dot-${m.cls}" title="${m.text}"></i>` : '';
}
function statusPill(st) {
  const m = statusOf(st);
  return m ? `<span class="tag ${m.tag}">${m.text}</span>` : '';
}

/* ---------- 工具 ---------- */
let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2200);
}
function copyBtn(text) {
  return `<button class="copy-btn" type="button" data-copy="${esc(text)}" title="复制">复制</button>`;
}
function cssEsc(s) {
  return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&');
}
async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg || ('已复制：' + text));
  } catch (e) {
    toast('复制失败');
  }
}
function fmtTime(t) {
  return String(t || '').slice(0, 19).replace('T', ' ');
}
function entryKindMeta(kind) {
  if (kind === 'schedule') return { tag: '定时', cls: 'tag-schedule' };
  if (kind === 'mq') return { tag: 'MQ', cls: 'tag-mq' };
  if (kind === 'rpc') return { tag: 'RPC', cls: 'tag-rpc' };
  return { tag: 'HTTP', cls: 'tag-http' };
}
function entrySub(e) {
  if (e.kind === 'schedule') return `cron ${e.cron || ''}`.trim();
  if (e.kind === 'mq') return e.topic ? `topic ${e.topic}` : '';
  return `${e.method || ''} ${e.path || ''}`.trim();
}
function entryDetailSub(n) {
  const d = n.detail || {};
  if (n.kind === 'entry') {
    if (d.cron) return `cron ${d.cron}`;
    if (d.path) return `${d.method || ''} ${d.path}`.trim();
  }
  if (n.kind === 'step') return d.method || '';
  if (n.kind === 'kafka') return d.topic ? `topic ${d.topic}` : '';
  return '';
}
function kafkaRole(d) {
  const role = (d && d.role) || 'produce';
  return role === 'consume' ? '消费' : '生产';
}

/* ---------- 加载与路由 ---------- */
async function loadVM() {
  try {
    const r = await fetch('/api/v0/view-model');
    if (r.ok) {
      const j = await r.json();
      if (j && Array.isArray(j.groups)) return { vm: j, sample: false };
    }
  } catch (e) { /* 回退到示例视图 */ }
  const r2 = await fetch('/sample-view-model.json');
  if (!r2.ok) throw new Error('无法加载 view-model');
  return { vm: await r2.json(), sample: true };
}

function parseHash() {
  const m = location.hash.match(/^#\/group\/([^/]+)(?:\/([^/]+))?$/);
  if (!m) return { groupId: null, entryId: null };
  return { groupId: decodeURIComponent(m[1]), entryId: m[2] ? decodeURIComponent(m[2]) : null };
}

function groupById(id) {
  return S.vm && S.vm.groups ? S.vm.groups.find(g => g.id === id) || null : null;
}
function entryById(g, id) {
  return g && g.entries ? g.entries.find(e => e.id === id) || null : null;
}

async function boot() {
  bindGlobal();
  try {
    const { vm, sample } = await loadVM();
    S.vm = vm;
    S.isSample = sample;
    renderSidebar();
    route();
  } catch (e) {
    $('#view').innerHTML = `<div class="empty">加载失败：${esc(e.message)}</div>`;
  }
}

function route() {
  const { groupId, entryId } = parseHash();
  const g = groupById(groupId);
  if (!g) {
    S.groupId = null;
    S.entryId = null;
    S.chain = null;
    closeDrawer();
    $('#back').classList.add('hidden');
    $('#searchWrap').classList.remove('hidden');
    $('#viewTitle').textContent = '业务分组';
    renderSidebar();
    renderHome();
    return;
  }
  S.groupId = g.id;
  const picked = entryById(g, entryId);
  S.entryId = picked ? picked.id : (g.entries && g.entries[0] ? g.entries[0].id : null);
  S.chain = null;
  closeDrawer();
  $('#back').classList.remove('hidden');
  $('#searchWrap').classList.add('hidden');
  $('#viewTitle').textContent = g.title || '业务分组';
  renderSidebar();
  renderGroup();
}

function goHome() {
  if (location.hash !== '#/' && location.hash !== '') location.hash = '#/';
  else route();
}
function openEntry(groupId, entryId) {
  let h = '#/group/' + encodeURIComponent(groupId);
  if (entryId) h += '/' + encodeURIComponent(entryId);
  if (location.hash !== h) location.hash = h;
  else route();
}

function bindGlobal() {
  $('#groups').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-group]');
    if (btn) openEntry(btn.dataset.group, null);
  });
  $('#back').addEventListener('click', goHome);
  $('#reload').addEventListener('click', async () => {
    try {
      const { vm, sample } = await loadVM();
      S.vm = vm;
      S.isSample = sample;
      route();
      toast('已重新加载视图');
    } catch (e) {
      toast('加载失败：' + e.message);
    }
  });
  $('#q').addEventListener('input', (e) => {
    S.q = e.target.value.trim().toLowerCase();
    if (!S.groupId) renderHome();
  });
  $('#view').addEventListener('click', onViewClick);
  $('#drawer').addEventListener('click', onDrawerClick);
  window.addEventListener('hashchange', route);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
  window.addEventListener('resize', () => { if (S.chain) drawEdgesDebounced(); });
}

/* ---------- 侧边栏 ---------- */
function renderSidebar() {
  const vm = S.vm || {};
  const proj = vm.project || {};
  const groups = vm.groups || [];
  const entryCount = groups.reduce((n, g) => n + (g.entries ? g.entries.length : 0), 0);
  $('#projName').textContent = proj.name || 'project';
  $('#projMeta').textContent = `${groups.length} 个业务分组 · ${entryCount} 个业务入口`;
  $('#groupTotal').textContent = `${groups.length} 组`;

  $('#groups').innerHTML = groups.map(g => `
    <button class="group-btn ${S.groupId === g.id ? 'active' : ''}" data-group="${esc(g.id)}" title="${esc(g.summary || g.title || '')}">
      <span>${esc(g.title || g.id)}</span><em>${(g.entries || []).length}</em>
    </button>`).join('') || `<div class="data-source">暂无业务分组</div>`;

  const ds = $('#dataSource');
  ds.textContent = S.isSample ? '数据源：示例 view-model' : '数据源：.atlas/flow/view-model.json';
  ds.classList.toggle('sample', S.isSample);
  $('#genAt').textContent = vm.generatedAt ? '生成于 ' + fmtTime(vm.generatedAt) : '';
}

/* ---------- 首页：业务分组 ---------- */
function matchGroup(g, q) {
  if (!q) return g;
  const hay = `${g.title || ''} ${g.summary || ''}`.toLowerCase();
  if (hay.includes(q)) return g;
  const entries = (g.entries || []).filter(e => `${e.title || ''} ${e.method || ''} ${e.path || ''} ${e.cron || ''}`.toLowerCase().includes(q));
  return entries.length ? { ...g, entries } : null;
}

function renderHome() {
  const groups = (S.vm.groups || []).map(g => matchGroup(g, S.q)).filter(Boolean);
  const note = S.isSample
    ? `<span class="sample-flag">示例视图</span><span>这是给前端演示用的示例 view-model；AI 流水线接入后自动读取 <code>.atlas/flow/view-model.json</code></span>`
    : `<b>业务流视图</b><span>业务分组、入口与步骤均由 AI 划定并命名，数据来自 <code>.atlas/flow/view-model.json</code></span>`;

  const cards = groups.map(g => {
    const rows = (g.entries || []).map(e => {
      const km = entryKindMeta(e.kind);
      return `<button class="entry-row" data-group="${esc(g.id)}" data-entry="${esc(e.id)}" title="查看业务流">
        <span class="tag ${km.cls}">${km.tag}</span>
        <span class="entry-main">
          <span class="entry-name">${esc(e.title || e.id)}</span>
          <span class="entry-sub">${esc(entrySub(e))}</span>
        </span>
        ${statusDot(e.status)}
        <span class="entry-arrow">→</span>
      </button>`;
    }).join('');
    return `<div class="group-card">
      <div class="group-card-head">
        <h2>${esc(g.title || g.id)}</h2>
        ${statusPill(g.status)}
        <span class="g-summary">${esc(g.summary || '')}</span>
        <span class="g-count">${(g.entries || []).length} 个入口</span>
      </div>
      <div class="entry-rows">${rows || `<div class="empty">这个分组还没有入口</div>`}</div>
    </div>`;
  }).join('');

  $('#view').innerHTML = `
    <div class="home-note">${note}</div>
    <div class="group-cards">${cards || `<div class="empty">没有匹配的业务分组</div>`}</div>`;
}

/* ---------- 业务分组详情 ---------- */
function renderGroup() {
  const g = groupById(S.groupId);
  if (!g) { goHome(); return; }
  const entry = entryById(g, S.entryId);
  const tabs = (g.entries || []).map(e => {
    const km = entryKindMeta(e.kind);
    return `<button class="entry-tab ${e.id === S.entryId ? 'on' : ''}" data-group="${esc(g.id)}" data-entry="${esc(e.id)}">
      <span class="tag ${km.cls}">${km.tag}</span><span class="et-name">${esc(e.title || e.id)}</span>
    </button>`;
  }).join('');

  const legend = `<div class="legend">
    ${LEGEND_LINKS.map(t => `<span class="legend-item"><i class="legend-swatch" style="background:${LINK_COLORS[t]}"></i>${esc(LINK_LABEL[t])}</span>`).join('')}
    <span class="legend-sep"></span>
    <span class="legend-item"><i class="legend-dot dot-ok"></i>已核实</span>
    <span class="legend-item"><i class="legend-dot dot-warn"></i>待确认</span>
    <span class="legend-item"><i class="legend-dot dot-low"></i>已驳回</span>
  </div>`;

  let canvasHtml = `<div class="empty">这个入口还没有业务步骤</div>`;
  if (entry) {
    S.chain = buildChain(entry);
    if (S.chain.cols.length) {
      const colsHtml = S.chain.cols.map(col => `<div class="col">${col.map(nodeHtml).join('')}</div>`).join('');
      canvasHtml = `<div class="canvas" id="canvas"><div class="canvas-inner" id="canvasInner"><svg class="edges" id="edges" aria-hidden="true"></svg>${colsHtml}</div></div>
        <div class="canvas-foot">点击节点或附件查看详情与源码锚点；连线颜色代表资源 / 调用类型（步骤流转为内部调用）。</div>`;
    }
  }

  $('#view').innerHTML = `
    <div class="group-head">
      <div class="group-head-top">
        <h2>${esc(g.title || g.id)}</h2>
        ${statusPill(g.status)}
        <span class="g-count" style="margin-left:auto">${(g.entries || []).length} 个入口</span>
      </div>
      ${g.summary ? `<div class="gh-summary">${esc(g.summary)}</div>` : ''}
      <div class="entry-tabs">${tabs}</div>
    </div>
    ${legend}
    ${canvasHtml}`;

  if (S.chain && S.chain.cols.length) {
    requestAnimationFrame(() => drawEdges());
    observeCanvas();
  }
}

/* 主链模型：节点分层（入口在最左，沿连线推进）；附件挂在所属步骤下 */
function buildChain(entry) {
  const nodes = new Map((entry.nodes || []).map(n => [n.id, n]));
  const links = (entry.links || []).filter(l => nodes.has(l.from) && nodes.has(l.to));
  const atts = new Map();
  const attById = new Map();
  (entry.attachments || []).forEach(a => {
    if (!nodes.has(a.stepId)) return;
    if (!atts.has(a.stepId)) atts.set(a.stepId, []);
    atts.get(a.stepId).push(a);
    attById.set(a.id, a);
  });

  const order = new Map((entry.nodes || []).map((n, i) => [n.id, i]));
  const ids = [...nodes.keys()];
  const preds = new Map(ids.map(id => [id, []]));
  links.forEach(l => preds.get(l.to).push(l.from));

  const memo = new Map();
  const busy = new Set();
  const layerOf = (id) => {
    if (memo.has(id)) return memo.get(id);
    if (busy.has(id)) return 0;
    busy.add(id);
    const ps = preds.get(id) || [];
    const v = ps.length ? Math.max(...ps.map(p => layerOf(p) + 1), 0) : 0;
    busy.delete(id);
    memo.set(id, v);
    return v;
  };
  ids.forEach(layerOf);

  const MAX_PER_COL = 5;
  const sorted = ids.slice().sort((a, b) => (order.get(a) || 0) - (order.get(b) || 0));
  const byLayer = new Map();
  for (const id of sorted) {
    const layer = memo.get(id) || 0;
    if (!byLayer.has(layer)) byLayer.set(layer, []);
    byLayer.get(layer).push(id);
  }
  const cols = [];
  [...byLayer.keys()].sort((a, b) => a - b).forEach(layer => {
    const arr = byLayer.get(layer);
    for (let i = 0; i < arr.length; i += MAX_PER_COL) cols.push(arr.slice(i, i + MAX_PER_COL));
  });

  const stepNo = new Map();
  let no = 0;
  cols.forEach(col => col.forEach(id => {
    if (nodes.get(id).kind === 'step') stepNo.set(id, ++no);
  }));

  return { entry, nodes, links, atts, attById, cols, stepNo };
}

function nodeMeta(n, no, entryKind) {
  const d = n.detail || {};
  if (n.kind === 'entry') {
    const km = entryKind === 'schedule' ? { tag: '定时入口', cls: 'tag-schedule' }
      : entryKind === 'mq' ? { tag: 'MQ 入口', cls: 'tag-mq' }
      : entryKind === 'rpc' ? { tag: 'RPC 入口', cls: 'tag-rpc' }
      : { tag: 'HTTP 入口', cls: 'tag-http' };
    return { tag: km.tag, cls: km.cls, nodeCls: 'node-entry', sub: entryDetailSub(n) };
  }
  if (n.kind === 'step') {
    return { tag: '步骤', cls: 'tag-step', nodeCls: 'node-step' + (n.status === 'unverified' ? ' unverified' : ''), sub: d.method || '', no };
  }
  if (n.kind === 'kafka') {
    const role = kafkaRole(d);
    return { tag: 'Kafka ' + role, cls: role === '消费' ? 'tag-kafka' : 'tag-mq', nodeCls: 'node-kafka', sub: entryDetailSub(n) };
  }
  return { tag: '节点', cls: 'tag-other', nodeCls: '', sub: entryDetailSub(n) };
}

function attMeta(a) {
  const tm = ATT_TYPE[a.type] || { tag: a.type || '附件', cls: 'tag-other' };
  return { tag: tm.tag, cls: tm.cls };
}

function nodeHtml(id) {
  const ch = S.chain;
  const n = ch.nodes.get(id);
  const m = nodeMeta(n, ch.stepNo.get(id), ch.entry.kind);
  const atts = ch.atts.get(id) || [];
  const attHtml = atts.length ? `<div class="att-stack">${atts.map(a => {
    const am = attMeta(a);
    return `<button class="att ${S.sel && S.sel.kind === 'att' && S.sel.id === a.id ? 'sel' : ''}" data-att="${esc(a.id)}" title="查看附件详情">
      <div class="att-top"><span class="tag ${am.cls}">${esc(am.tag)}</span><span class="att-title">${esc(a.title || a.id)}</span></div>
      ${a.summary ? `<div class="att-sub">${esc(a.summary)}</div>` : ''}
    </button>`;
  }).join('')}</div>` : '';
  const noHtml = m.no ? `<span class="step-no">${m.no}</span>` : '';
  const interHtml = n.interaction ? `<span class="inter-tag">${esc(n.interaction)}</span>` : '';
  return `<div class="col-item">
    <button class="node ${m.nodeCls} ${S.sel && S.sel.kind === 'node' && S.sel.id === id ? 'sel' : ''}" data-node="${esc(id)}" title="查看节点详情">
      <div class="node-top">${noHtml}<span class="tag ${m.cls}">${esc(m.tag)}</span>${interHtml}${n.kind === 'step' ? `<span class="node-status">${statusDot(n.status)}</span>` : ''}</div>
      <div class="node-title">${esc(n.title || n.id)}</div>
      ${n.summary ? `<div class="node-summary">${esc(n.summary)}</div>` : ''}
    </button>
    ${attHtml}
  </div>`;
}

/* ---------- 连线 ---------- */
let resizeObs = null;
let edgeTimer = null;
function drawEdgesDebounced() {
  clearTimeout(edgeTimer);
  edgeTimer = setTimeout(drawEdges, 80);
}
function observeCanvas() {
  if (resizeObs) { resizeObs.disconnect(); resizeObs = null; }
  const inner = $('#canvasInner');
  if (!inner || typeof ResizeObserver === 'undefined') return;
  resizeObs = new ResizeObserver(() => drawEdgesDebounced());
  resizeObs.observe(inner);
}
function drawEdges() {
  const inner = $('#canvasInner');
  const svg = $('#edges');
  if (!inner || !svg || !S.chain) return;
  const W = Math.max(inner.scrollWidth, 1);
  const H = Math.max(inner.scrollHeight, 1);
  const base = inner.getBoundingClientRect();
  const nodeEls = new Map();
  $$('[data-node]', inner).forEach(el => nodeEls.set(el.dataset.node, el));

  let defs = '<defs>';
  for (const [t, c] of Object.entries(LINK_COLORS)) {
    defs += `<marker id="arr-${t}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`;
  }
  defs += '</defs>';

  let out = '';
  for (const l of S.chain.links) {
    const a = nodeEls.get(l.from);
    const b = nodeEls.get(l.to);
    if (!a || !b) continue;
    const ra = a.getBoundingClientRect();
    const rb = b.getBoundingClientRect();
    const sx = ra.right - base.left;
    const sy = ra.top - base.top + ra.height / 2;
    const tx = rb.left - base.left;
    const ty = rb.top - base.top + rb.height / 2;
    const type = LINK_COLORS[l.type] ? l.type : 'flow';
    const color = LINK_COLORS[type];
    let d;
    if (tx - sx > 36) {
      const k = Math.max(36, (tx - sx) * 0.42);
      d = `M ${sx} ${sy} C ${sx + k} ${sy}, ${tx - k} ${ty}, ${tx} ${ty}`;
    } else {
      const bulge = Math.max(64, Math.abs(ty - sy) * 0.35 + 56);
      d = `M ${sx} ${sy} C ${sx + bulge} ${sy}, ${sx + bulge} ${ty}, ${tx} ${ty}`;
    }
    const dash = type === 'flow' ? ' stroke-dasharray="6 5"' : '';
    out += `<path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" marker-end="url(#arr-${type})"${dash} opacity="0.92"/>`;
    if (l.label) {
      const mx = (sx + tx) / 2;
      const my = (sy + ty) / 2 - 8;
      out += `<text x="${mx}" y="${my}" text-anchor="middle" font-size="11" fill="#5f7167" font-family="Segoe UI, Microsoft YaHei UI, sans-serif">${esc(l.label)}</text>`;
    }
  }
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.innerHTML = defs + out;
}

/* ---------- 点击与抽屉 ---------- */
function onViewClick(e) {
  const nodeBtn = e.target.closest('[data-node]');
  if (nodeBtn) {
    markSel('node', nodeBtn.dataset.node);
    openDrawer({ kind: 'node', id: nodeBtn.dataset.node });
    return;
  }
  const attBtn = e.target.closest('[data-att]');
  if (attBtn) {
    markSel('att', attBtn.dataset.att);
    openDrawer({ kind: 'att', id: attBtn.dataset.att });
    return;
  }
  const entryBtn = e.target.closest('[data-entry]');
  if (entryBtn) {
    openEntry(entryBtn.dataset.group, entryBtn.dataset.entry);
    return;
  }
  const groupBtn = e.target.closest('[data-group]');
  if (groupBtn) openEntry(groupBtn.dataset.group, null);
}
function onDrawerClick(e) {
  const cp = e.target.closest('[data-copy]');
  if (cp) { copyText(cp.dataset.copy); return; }
  if (e.target.closest('[data-close]')) closeDrawer();
}
function markSel(kind, id) {
  S.sel = { kind, id };
  $$('.node.sel, .att.sel').forEach(el => el.classList.remove('sel'));
  const el = kind === 'node' ? $(`[data-node="${cssEsc(id)}"]`) : $(`[data-att="${cssEsc(id)}"]`);
  if (el) el.classList.add('sel');
}
function closeDrawer() {
  S.sel = null;
  const d = $('#drawer');
  d.classList.add('hidden');
  d.setAttribute('aria-hidden', 'true');
  $$('.node.sel, .att.sel').forEach(el => el.classList.remove('sel'));
}
function openDrawer(sel) {
  if (!S.chain) return;
  let html = '';
  if (sel.kind === 'node') {
    const n = S.chain.nodes.get(sel.id);
    if (!n) return;
    html = nodeDrawerHtml(n);
  } else {
    const a = S.chain.attById.get(sel.id);
    if (!a) return;
    html = attDrawerHtml(a);
  }
  const d = $('#drawer');
  d.innerHTML = html;
  d.classList.remove('hidden');
  d.setAttribute('aria-hidden', 'false');
}

function drawerShell(title, body) {
  return `<div class="drawer-head"><span class="d-title">${esc(title)}</span><button class="drawer-close" type="button" data-close aria-label="关闭">✕</button></div><div class="drawer-body">${body}</div>`;
}
function detailRows(detail, skip) {
  const d = detail || {};
  const skipSet = new Set(skip || []);
  const rows = [];
  const seen = new Set();
  const push = (k) => {
    if (seen.has(k) || !(k in d) || skipSet.has(k)) return;
    const v = d[k];
    if (v == null || v === '') return;
    seen.add(k);
    const label = FIELD_LABEL[k] || k;
    let html;
    if (Array.isArray(v)) {
      html = `<div class="chips">${v.map(x => `<span class="chip-static">${esc(typeof x === 'object' ? JSON.stringify(x) : x)}</span>`).join('')}</div>`;
    } else {
      html = esc(String(v));
    }
    rows.push(`<div class="kv-row"><span class="k">${esc(label)}</span><span class="v">${html}</span></div>`);
  };
  ROW_KEYS.forEach(push);
  Object.keys(d).forEach(push);
  return rows.join('');
}
function columnsBlock(detail) {
  const cols = detail && detail.columns;
  if (!Array.isArray(cols) || !cols.length) return '';
  return `<div class="kv-row"><span class="k">列</span><span class="v"><div class="table-chips">${cols.map(c => `<span class="table-chip">${esc(c)}</span>`).join('')}</div></span></div>`;
}
function sqlBlock(detail) {
  const sql = detail && detail.sql;
  if (!sql) return '';
  return `<div class="d-sec"><h4>SQL</h4><pre class="sql-block">${esc(sql)}</pre></div>`;
}
function anchorsBlock(anchors) {
  if (!Array.isArray(anchors) || !anchors.length) return '';
  return `<div class="d-sec"><h4>源码锚点</h4><div class="anchor-list">${anchors.map(a => {
    const loc = a.file ? `${a.file}${a.line ? ':' + a.line : ''}` : '';
    return `<div class="anchor"><span class="loc">${esc(loc || JSON.stringify(a))}</span>${loc ? copyBtn(loc) : ''}</div>`;
  }).join('')}</div></div>`;
}

function nodeDrawerHtml(n) {
  const d = n.detail || {};
  const m = nodeMeta(n, S.chain.stepNo.get(n.id), S.chain.entry.kind);
  const inter = n.interaction ? `<span class="inter-tag">${esc(n.interaction)}</span>` : '';
  const kvRows = detailRows(d, new Set(['sql', 'columns', 'anchors'])) + columnsBlock(d);
  return drawerShell('节点详情', `
    <div class="d-tags"><span class="tag ${m.cls}">${esc(m.tag)}</span>${inter}${statusPill(n.status)}</div>
    <h3 class="d-name">${esc(n.title || n.id)}</h3>
    ${n.summary ? `<p class="d-desc">${esc(n.summary)}</p>` : ''}
    ${kvRows ? `<div class="kv">${kvRows}</div>` : ''}
    ${sqlBlock(d)}
    ${anchorsBlock(d.anchors)}`);
}

function attDrawerHtml(a) {
  const d = a.detail || {};
  const am = attMeta(a);
  const kvRows = detailRows(d, new Set(['sql', 'columns', 'anchors'])) + columnsBlock(d);
  return drawerShell('附件详情', `
    <div class="d-tags"><span class="tag ${am.cls}">${esc(am.tag)}</span>${statusPill(a.status)}</div>
    <h3 class="d-name mono">${esc(a.title || a.id)}</h3>
    ${a.summary ? `<p class="d-desc">${esc(a.summary)}</p>` : ''}
    ${kvRows ? `<div class="kv">${kvRows}</div>` : ''}
    ${sqlBlock(d)}
    ${anchorsBlock(d.anchors)}`);
}

boot();
