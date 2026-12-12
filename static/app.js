const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

let TOKEN = localStorage.getItem('nd_token') || '';
let IS_ADMIN = false;
let SESSION_EPOCH = 0;
const INFLIGHT = new Set();
let MODAL_EPOCH = 0;
let LIB_BUSY = false;
let USERS = [];
let pollTimer = null;
let curPlat = 'netease';
let REQ_ROWS = [], PL_ROWS = [];

const PLAT_NAMES = { netease: '网易云', qq: 'QQ音乐', kugou: '酷狗', kuwo: '酷我' };

function toast(msg, ms = 2600) {
  if (!TOKEN || msg === '已忽略旧会话的响应' || msg.includes('aborted') || msg === '登录已过期') return;
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show'), ms);
}

async function api(path, opts = {}) {
  const epoch = SESSION_EPOCH, token = TOKEN;
  const controller = new AbortController();
  INFLIGHT.add(controller);
  const isLogin = path === '/api/login';
  try {
    const r = await fetch(path, {
      ...opts, signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'X-Panel-Request': '1',
        ...(!isLogin && token ? {Authorization: 'Bearer ' + token} : {}),
        ...(opts.headers || {}) },
    });
    let d = {};
    try { d = await r.json(); } catch (_) {}
    if (epoch !== SESSION_EPOCH || (!isLogin && token !== TOKEN)) {
      throw new DOMException('已忽略旧会话的响应', 'AbortError');
    }
    if (r.status === 401 && !isLogin) {
      logout(true);
      $('#loginErr').textContent = '登录已过期，请重新登录。';
      throw new DOMException('登录已过期', 'AbortError');
    }
    if (!r.ok) {
      const err = new Error(d.error || (r.status === 401 ? '账号或密码错误' : '请求未完成，请查看结果'));
      err.result = d; throw err;
    }
    return d;
  } finally { INFLIGHT.delete(controller); }
}
function cancelSessionRequests() {
  SESSION_EPOCH++;
  INFLIGHT.forEach(c => c.abort()); INFLIGHT.clear();
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts * (ts > 1e12 ? 1 : 1000));
  if (isNaN(d)) return '—';
  const p = n => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* ---------- 登录 ---------- */
$('#loginForm').addEventListener('submit', async e => {
  e.preventDefault();
  const btn = $('#loginBtn');
  btn.disabled = true;
  $('#loginErr').textContent = '';
  try {
    const d = await api('/api/login', {
      method: 'POST',
      body: JSON.stringify({ username: $('#lu').value.trim(), password: $('#lp').value }),
    });
    cancelSessionRequests();
    TOKEN = d.token;
    $('#lp').value = '';
    localStorage.setItem('nd_token', TOKEN);
    IS_ADMIN = !!d.isAdmin;
    playBookThenEnter(d.username);
  } catch (err) {
    $('#loginErr').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

/* 登录成功：翻书过场。概览在书后先行渲染，动画结束揭页即见。 */
function playBookThenEnter(username) { enterApp(username); }

function enterApp(username) {
  if (!TOKEN) return;
  document.body.dataset.auth = 'user';
  document.body.dataset.role = IS_ADMIN ? 'admin' : 'member';
  $('#app').hidden = false;
  $('#login').hidden = true;
  $('#loginErr').textContent = '';
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  $('#meName').textContent = username;
  // 普通用户只保留 概览 / 求歌 / 歌单
  const allowed = IS_ADMIN ? null : ['overview', 'plays', 'request', 'playlist'];
  $$('.side nav a').forEach(a => {
    const ok = !allowed || allowed.includes(a.dataset.page);
    a.hidden = !ok;
    a.style.display = ok ? '' : 'none';
  });
  if (allowed && !allowed.includes(curPage)) go('overview');
  syncHealthBtn();
  go(curPage);
}

function logout(silent) {
  const oldToken = TOKEN;
  cancelSessionRequests(); TOKEN = ''; IS_ADMIN = false; curPage = 'overview';
  localStorage.removeItem('nd_token'); clearInterval(pollTimer); pollTimer = null;
  document.body.dataset.auth = 'guest'; document.body.dataset.role = '';
  document.body.classList.remove('drawer-open'); document.body.style.overflow = '';
  $('#app').classList.add('hidden'); $('#app').hidden = true;
  $('#login').classList.remove('hidden'); $('#login').hidden = false;
  $('#meName').textContent = ''; $('#lp').value = '';
  USERS = []; REQ_ROWS = []; PL_ROWS = []; AR_ROWS = [];
  LIB_ALL = null; LIB_CUR_USER = null; LIB_CUR_SEL = {}; MODAL_EPOCH++;
  $('#libModal').classList.add('hidden'); $('#libModalBody').replaceChildren();
  ['statCards','serverList','ovPlays','playsBody','serverDetail','reqResults','artistResult','plResult'].forEach(id=>$('#'+id)?.replaceChildren());
  $$('#userTable tbody, #reqTable tbody, #plTable tbody, #arTable tbody, #auditTable tbody').forEach(e=>e.replaceChildren());
  const hp=$('#healthPanel'); if(hp) { hp.hidden=true; hp.replaceChildren(); }
  $('#toast').classList.remove('show');
  $$('.page').forEach(p=>p.classList.remove('on'));
  syncHealthBtn(); window.scrollTo({top:0,behavior:'instant'});
  if (!silent && oldToken) fetch('/api/logout', {method:'POST', headers:{Authorization:'Bearer '+oldToken,'X-Panel-Request':'1'}}).catch(()=>{});
}

$('#logoutBtn').addEventListener('click', () => logout(false));

/* ---------- 导航 ---------- */
let curPage = 'overview';
const TITLES = {
  overview: '概览', request: '求歌', playlist: '歌单',
  users: '用户', plays: '播放', review: '审核', servers: '线路', audit: '日志'
};

function go(page) {
  if (!TOKEN || document.body.dataset.auth !== 'user') return;
  if (!TITLES[page]) page='overview';
  document.body.classList.remove('drawer-open');
  $('#menuToggle')?.setAttribute('aria-expanded','false');
  if (!IS_ADMIN && ['users', 'review', 'servers', 'audit'].includes(page)) return;
  curPage = page;
  $$('.side nav a').forEach(a => a.classList.toggle('on', a.dataset.page === page));
  $$('.page').forEach(p => p.classList.toggle('on', p.id === 'page-' + page));
  $('#pageTitle').textContent = TITLES[page] || '';
  // 切换页面后回到顶部，避免停留在上次滚动位置造成大片留白
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
  clearInterval(pollTimer);
  if (page === 'overview') { loadOverview(); loadOverviewPlays(); }
  if (page === 'users') { loadUsers(true); pollTimer = setInterval(() => loadUsers(false), 15000); }
  if (page === 'plays') loadPlays();
  if (page === 'review') { cursorRow = -1; loadReview(); }
  if (page === 'servers') loadServers();
  if (page === 'audit') loadAudit();
  if (page === 'request') { loadQuota(); loadSuggest(); }
  if (page === 'playlist') loadQuota();
}

$$('.side nav a').forEach(a => a.addEventListener('click', () => go(a.dataset.page)));

/* ---------- 播放数据 ---------- */
const fmtNum = n => (n == null ? '—' : Number(n).toLocaleString('zh-CN'));

function skeleton(rows = 3) {
  return `<div class="sk">${Array.from({length: rows}, (_, i) =>
    `<div class="sk-line" style="animation-delay:${i * 90}ms"></div>`).join('')}</div>`;
}

function stateBox(kind, title, desc, action) {
  const icon = kind === 'empty' ? 'empty' : kind === 'error' ? 'error' : 'loading';
  return `<div class="state ${icon}"><span class="state-mark"></span>
    <p class="state-t">${esc(title)}</p>
    ${desc ? `<p class="state-d">${esc(desc)}</p>` : ''}
    ${action || ''}</div>`;
}

function sparkBars(series, max) {
  if (!series || !series.length) return '';
  const m = max || Math.max(1, ...series.map(x => x.n));
  return `<div class="spark">${series.map(x => {
    const h = Math.max(2, Math.round(x.n / m * 100));
    return `<i style="height:${h}%" title="${x.d} ${x.n} 次"></i>`;
  }).join('')}</div>`;
}

async function loadOverviewPlays(force) {
  const box = $('#ovPlays');
  if (!box) return;
  box.innerHTML = skeleton(2);
  try {
    const d = await api('/api/stats' + (force ? '?force=1' : ''));
    const t = d.totals || {};
    const t7 = (d.trend || []).slice(-7).reduce((a, x) => a + x.n, 0);
    let html = `<div class="cards">
      <div class="card"><div class="k">曲库歌曲</div><div class="v">${fmtNum(t.songs)}</div></div>
      <div class="card"><div class="k">累计播放</div><div class="v">${fmtNum(t.plays)}</div></div>
      <div class="card"><div class="k">近 7 天</div><div class="v">${fmtNum(t7)}</div></div>
      <div class="card"><div class="k">媒体在线</div><div class="v">${d.online}<span class="v-sub"> / ${d.total}</span></div></div>
    </div>`;
    const off = Object.entries(d.servers || {}).filter(([, v]) => !v.ok);
    if (off.length) {
      html += `<p class="note">${off.map(([k]) => esc(k)).join('、')} 的统计数据暂时读不到，总数不含这些线路。</p>`;
    }
    html += `<div class="trend-wrap"><div class="trend-cap">最近 30 天播放</div>${sparkBars(d.trend)}</div>`;
    box.innerHTML = html;
  } catch (e) {
    if(e.name === 'AbortError' || !TOKEN) return;
    box.innerHTML = stateBox('error', '播放数据读取失败', e.message,
      `<button class="ghost" onclick="loadOverviewPlays(true)">重试</button>`);
  }
}

async function loadPlays() {
  const box = $('#playsBody');
  box.innerHTML = skeleton(4);
  try {
    const d = await api('/api/stats');
    const songs = d.top_songs || [], artists = d.top_artists || [];
    const listeners = d.top_listeners || [], recent = d.recent || [];

    const listRank = (arr, render) => arr.length
      ? `<ol class="rank">${arr.map((x, i) => `<li>${render(x, i)}</li>`).join('')}</ol>`
      : stateBox('empty', '这个时间段还没有记录', '有人播放歌曲后，这里会出现排行。');

    box.innerHTML = `
      <h3>热门歌曲</h3>
      ${listRank(songs.slice(0, 12), (x, i) =>
        `<span class="rk">${i + 1}</span><span class="rn"><b>${esc(x.title)}</b>
         <em>${esc(x.artist || '')}</em></span><span class="rv">${x.plays}</span>`)}
      <h3>活跃听众</h3>
      ${listRank(listeners.slice(0, 10), (x, i) =>
        `<span class="rk">${i + 1}</span><span class="rn"><b>${esc(x.user)}</b>
         <em>${esc(x.name && x.name !== x.user ? x.name : '')}</em></span><span class="rv">${x.plays}</span>`)}
      <h3>最近播放</h3>
      ${recent.length ? `<div class="recent">${recent.map(r =>
        `<div class="recent-row"><span class="rt">${esc(r.title)}</span>
         <span class="ra">${esc(r.artist || '')}</span>
         <span class="ru">${esc(r.user || '')}</span>
         <span class="rs">${esc(r.server || '')}</span></div>`).join('')}</div>`
        : stateBox('empty', '还没有播放记录', '')}
    `;
  } catch (e) {
    if(e.name === 'AbortError' || !TOKEN) return;
    box.innerHTML = stateBox('error', '播放数据读取失败', e.message,
      `<button class="ghost" onclick="loadPlays()">重试</button>`);
  }
}

/* ---------- 健康自检 ---------- */
async function runHealth() {
  const btn = $('#healthBtn');
  if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
  try {
    const d = await api('/api/health');
    const bad = (d.items || []).filter(i => !i.ok);
    toast(bad.length ? `${bad.length} 项异常：${bad.map(b => b.name).join('、')}`
                     : `全部 ${d.summary.total} 项正常`);
    go('servers');
    renderHealth(d);
    setTimeout(() => { if ($('#healthPanel')) $('#healthPanel').scrollIntoView({behavior: 'smooth'}); }, 380);
  } catch (e) {
    toast(e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '运行自检'; }
  }
}
$('#healthBtn') && $('#healthBtn').addEventListener('click', runHealth);

function renderHealth(d) {
  const p = $('#healthPanel'); if (!p) return;
  const items = d.items || [];
  const bad = items.filter(i => !i.ok);
  p.hidden = false;
  p.innerHTML =
    `<div class="hp-cap"><span class="dot ${bad.length ? 'off' : 'on'}"></span>` +
    `自检结果　<b>${d.summary ? d.summary.ok : items.filter(i=>i.ok).length} / ${d.summary ? d.summary.total : items.length} 正常</b>` +
    `${bad.length ? `　<span class="muted">${bad.map(b=>esc(b.name)).join('、')} 异常</span>` : ''}</div>` +
    items.map(i => `<div class="hp-row"><span class="dot ${i.ok ? 'on' : 'off'}"></span>` +
      `<b>${esc(i.name)}</b><span class="meta">${esc(String(i.detail == null ? '' : i.detail)).slice(0, 80)}</span></div>`).join('');
}
/* 自检是管理员能力，普通用户隐藏入口，避免点了报 403 */
function syncHealthBtn() {
  const b = $('#healthBtn');
  if (b) b.style.display = IS_ADMIN ? '' : 'none';
}

/* ---------- 求歌搜索建议 ---------- */
const PLAT_LABEL = { netease: '网易云', qq: 'QQ音乐', kugou: '酷狗', kuwo: '酷我' };

async function loadSuggest() {
  const box = $('#reqSuggest');
  if (!box) return;
  try {
    const d = await api('/api/suggest');
    if (!d.items || !d.items.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<span class="sg-cap">最近搜过</span>` + d.items.map(it =>
      `<button class="sg" data-kw="${esc(it.keyword)}" data-plat="${esc(it.platform)}">
        ${esc(it.keyword)}${it.n > 1 ? `<i>${it.n}</i>` : ''}</button>`).join('');
    $$('.sg', box).forEach(b => b.addEventListener('click', () => {
      $('#reqKw').value = b.dataset.kw;
      if (b.dataset.plat && b.dataset.plat !== curPlat) {
        const tab = $(`.tabs button[data-p="${b.dataset.plat}"]`);
        if (tab) tab.click();
      }
      doSearch();
    }));
  } catch (e) { box.innerHTML = ''; }
}

/* ---------- 审核页快捷键 ---------- */
let cursorRow = -1;
document.addEventListener('keydown', e => {
  if (!TOKEN || !IS_ADMIN || curPage !== 'review' || !$('#libModal').classList.contains('hidden')) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || e.ctrlKey || e.metaKey || e.altKey) return;
  const rows = $$('#reqTable tbody tr').filter(r => r.querySelector('.acts button'));
  if (!rows.length) return;
  if (e.key === 'j' || e.key === 'ArrowDown') {
    e.preventDefault();
    cursorRow = Math.min(rows.length - 1, cursorRow + 1);
    rows[cursorRow].classList.add('cur');
    rows.forEach((r, i) => i !== cursorRow && r.classList.remove('cur'));
    rows[cursorRow].scrollIntoView({block: 'nearest'});
  } else if (e.key === 'k' || e.key === 'ArrowUp') {
    e.preventDefault();
    cursorRow = Math.max(0, cursorRow - 1);
    rows[cursorRow].classList.add('cur');
    rows.forEach((r, i) => i !== cursorRow && r.classList.remove('cur'));
    rows[cursorRow].scrollIntoView({block: 'nearest'});
  } else if (['a', 'u', 'r'].includes(e.key.toLowerCase()) && cursorRow >= 0 && rows[cursorRow]) {
    const map = { a: 'approved', u: 'uploaded', r: 'rejected' };
    const btn = rows[cursorRow].querySelector(`.acts button[data-s="${map[e.key.toLowerCase()]}"]`);
    if (btn) { e.preventDefault(); btn.click(); }
  }
});
$('#refreshBtn').addEventListener('click', () => go(curPage));

/* ---------- 概览 ---------- */
async function loadOverview(force) {
  try {
    const d = await api('/api/overview' + (force ? '?force=1' : ''));
    let html = `
      <div class="card"><div class="k">用户总数</div><div class="v">${d.userCount}</div></div>
      <div class="card"><div class="k">管理员</div><div class="v">${d.adminCount}</div></div>
      <div class="card"><div class="k">在线服务器</div><div class="v">${d.serverOnline}<span style="font-size:15px;color:var(--muted)"> / ${d.serverTotal}</span></div></div>`;
    $('#statCards').innerHTML = html;
    // 普通用户也能看服务器状态列表（只读）
    renderServers($('#serverList'), d.servers, true);
  } catch (e) { toast(e.message); }
}

function renderServers(el, servers, withCount) {
  el.innerHTML = Object.entries(servers).map(([name, s]) => `
    <div class="server-row">
      <span class="dot ${s.online ? 'on' : 'off'}"></span>
      <span class="sname">${esc(name)}</span>
      <span class="meta">${s.online ? '在线' : '离线'}</span>
      ${withCount || s.count != null ? `<span class="meta">${s.count ?? 0} 用户</span>` : ''}
      ${s.error ? `<span class="meta" style="color:var(--bad)">${esc(s.error)}</span>` : ''}
    </div>`).join('') || '<div class="muted">无服务器</div>';
}

async function loadServers() {
  try {
    const d = await api('/api/overview?force=1');
    renderServers($('#serverDetail'), d.servers, true);
  } catch (e) { toast(e.message); }
}

/* ---------- 配额 ---------- */
async function loadQuota() {
  try {
    const d = await api('/api/quota');
    const s = d.song, p = d.playlist;
    $('#songQuota').innerHTML = quotaHtml('本月求歌', s.used, s.limit);
    $('#plQuota').innerHTML = quotaHtml('本月歌单', p.used, p.limit);
    const a = d.artist;
    if (a && $('#artistQuota')) $('#artistQuota').innerHTML = quotaHtml('本月求歌手', a.used, a.limit);
  } catch (e) { if(TOKEN && e.name !== 'AbortError') { $('#songQuota').textContent='额度暂时读取失败，请刷新重试'; $('#artistQuota').textContent='额度暂时读取失败，请刷新重试'; } }
}

function quotaHtml(label, used, limit) {
  const left = Math.max(0, limit - used);
  const pct = limit ? Math.min(100, (used / limit) * 100) : 0;
  const cls = left === 0 ? 'bad' : (pct >= 80 ? 'warn' : '');
  return `<span class="q-label">${label}</span>
    <span class="q-num ${cls}">剩余 ${left} / ${limit}</span>
    <span class="q-track"><span class="q-fill ${cls}" style="width:${pct}%"></span></span>`;
}

/* ---------- 用户 ---------- */
async function loadUsers(force) {
  try {
    const d = await api('/api/users' + (force ? '?force=1' : ''));
    USERS = d.users || [];
    renderUsers();
  } catch (e) { toast(e.message); }
}

function renderUsers() {
  const kw = $('#userSearch').value.trim().toLowerCase();
  const list = kw
    ? USERS.filter(u => u.username.toLowerCase().includes(kw) || (u.name || '').toLowerCase().includes(kw))
    : USERS;
  $('#userCount').textContent = `共 ${list.length} 个`;
  $('#userTable tbody').innerHTML = list.map(u => `
    <tr>
      <td data-l="用户名">${esc(u.username)}</td>
      <td data-l="昵称">${esc(u.name)}</td>
      <td data-l="权限">${u.isAdmin ? '<span class="badge admin">管理员</span>' : '<span class="badge">普通</span>'}</td>
      <td data-l="媒体库">${u.username ? `<button class="lib-cell" data-act="lib" data-u="${esc(u.username)}" title="点击设置媒体库">${Object.entries(u.servers).map(([name,v])=>`${esc(name.replace('茉莉音乐',''))} ${v.isAdmin ? '全部' : (v.libraryCount ?? '—')}`).join(' · ')}</button>` : '<span class="muted" style="font-size:12px">—</span>'}</td>
      <td class="srv-cell" data-l="服务器">${Object.keys(u.servers).map(esc).join('、')}</td>
      <td><div class="acts">
        ${u.username ? `<button data-act="lib" data-u="${esc(u.username)}">媒体库</button>` : ''}
        <button data-act="pw" data-u="${esc(u.username)}">改密码</button>
        ${u.username.toLowerCase() === 'botadmin' ? '' :
      `<button data-act="del" data-u="${esc(u.username)}" class="danger">删除</button>`}
      </div></td>
    </tr>`).join('') || '<tr><td colspan="6" class="muted" style="padding:22px">没有匹配的用户</td></tr>';
}

/* ==================== 媒体库管理 ==================== */
let LIB_ALL = null;          // 三台服务器的库清单缓存
let LIB_CUR_USER = null;     // 当前编辑的用户
let LIB_CUR_SEL = {};        // {服务器名: Set(库ID)}

async function fetchLibraries(force) {
  if (LIB_ALL && !force) return LIB_ALL;
  const d = await api('/api/libraries');
  LIB_ALL = d.servers || [];
  return LIB_ALL;
}

function libNameOf(server, id) {
  const s = (LIB_ALL || []).find(x => x.server === server);
  if (!s) return String(id);
  const l = s.libs.find(x => String(x.id) === String(id));
  return l ? l.name : String(id);
}

async function openLibModal(username) {
  if(!IS_ADMIN || !TOKEN || !username) return;
  const instance=++MODAL_EPOCH;
  $('#libSaveBtn').disabled=true;
  $('#libSaveBtn').textContent='保存';
  window.__libLastFocus=document.activeElement;
  LIB_CUR_USER = username;
  LIB_CUR_SEL = {};
  $('#libModalTitle').textContent = `媒体库 · ${username}`;
  $('#libModalBody').innerHTML = '<div class="lib-loading">正在读取三台服务器…</div>';
  $('#libModal').classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  $('#libModalClose').focus();

  try {
    const [all, cur] = await Promise.all([
      fetchLibraries(true),
      api('/api/user/libraries?username=' + encodeURIComponent(username)),
    ]);
    if(instance !== MODAL_EPOCH || LIB_CUR_USER !== username || !TOKEN) return;
    const curMap = {};
    (cur.servers || []).forEach(x => { curMap[x.server] = x; });

    $('#libModalBody').innerHTML = all.map(s => {
      if (!s.ok) {
        return `<div class="lib-group"><div class="lib-group-head"><b>${esc(s.server)}</b>
          <span class="muted">读取失败：${esc(s.err || '')}</span></div></div>`;
      }
      const c = curMap[s.server];
      if(!c || !c.ok || c.missing) return `<div class="lib-group"><div class="lib-group-head"><b>${esc(s.server)}</b></div><p class="muted">${c?.missing ? '该线路没有此用户，跳过' : '用户权限读取失败，请关闭后重试'}</p></div>`;
      const sel = new Set((c.ids || []).map(String));
      LIB_CUR_SEL[s.server] = sel;
      const missing = c.missing ? '<span class="lib-tag bad">该服务器没有此用户</span>' : '';
      const cnt = `<span class="lib-tag">${sel.size} / ${s.libs.length}</span>${missing}`;

      return `<div class="lib-group">
        <div class="lib-group-head">
          <b>${esc(s.server)}</b>${cnt}
          <button class="lib-all" data-srv="${esc(s.server)}" data-mode="all">全选</button>
          <button class="lib-all" data-srv="${esc(s.server)}" data-mode="none">清空</button>
        </div>
        <div class="lib-list">
          ${s.libs.map(l => `<label class="lib-item">
            <input type="checkbox" data-srv="${esc(s.server)}" value="${esc(String(l.id))}"
                   ${sel.has(String(l.id)) ? 'checked' : ''}>
            <span class="lib-nm">${esc(l.name)}</span>
            <span class="lib-path">${esc(l.path)}</span>
          </label>`).join('')}
        </div>
      </div>`;
    }).join('') || '<div class="lib-loading">没有可用的服务器</div>';
    $('#libSaveBtn').disabled=!Object.keys(LIB_CUR_SEL).length;
  } catch (e) {
    if(instance === MODAL_EPOCH && TOKEN && e.name !== 'AbortError') $('#libModalBody').innerHTML = `<div class="err-box">${esc(e.message)}</div>`;
  }
}

function closeLibModal() {
  MODAL_EPOCH++;
  $('#libModal').classList.add('hidden');
  document.body.style.overflow = '';
  LIB_CUR_USER = null;
  window.__libLastFocus?.focus();
}

if ($('#libModal')) {
  $('#libModalClose').addEventListener('click', closeLibModal);
  $('#libModal').addEventListener('click', e => {
    if (e.target.id === 'libModal') closeLibModal();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('#libModal').classList.contains('hidden')) closeLibModal();
    if(e.key==='Tab' && !$('#libModal').classList.contains('hidden')) {
      const items=$$('button,input',$('#libModal')).filter(x=>!x.disabled && x.getClientRects().length);
      const first=items[0],last=items.at(-1);
      if(e.shiftKey && document.activeElement===first){e.preventDefault();last.focus();}
      if(!e.shiftKey && document.activeElement===last){e.preventDefault();first.focus();}
    }
  });

  // 勾选变化
  $('#libModalBody').addEventListener('change', e => {
    const cb = e.target.closest('input[type=checkbox][data-srv]');
    if (!cb) return;
    const srv = cb.dataset.srv;
    if (!LIB_CUR_SEL[srv]) LIB_CUR_SEL[srv] = new Set();
    if (cb.checked) LIB_CUR_SEL[srv].add(cb.value);
    else LIB_CUR_SEL[srv].delete(cb.value);
    updateLibCount(srv);
  });

  // 全选 / 清空
  $('#libModalBody').addEventListener('click', e => {
    const b = e.target.closest('button.lib-all');
    if (!b) return;
    const srv = b.dataset.srv, mode = b.dataset.mode;
    const boxes = $$(`#libModalBody input[data-srv="${CSS.escape(srv)}"]`);
    const set = new Set();
    boxes.forEach(cb => {
      cb.checked = (mode === 'all');
      if (mode === 'all') set.add(cb.value);
    });
    LIB_CUR_SEL[srv] = set;
    updateLibCount(srv);
  });

  function updateLibCount(srv) {
    const head = [...$$('#libModalBody .lib-group')]
      .find(g => g.querySelector('.lib-all')?.dataset.srv === srv);
    if (!head) return;
    const tag = head.querySelector('.lib-group-head .lib-tag');
    const total = head.querySelectorAll('input[type=checkbox]').length;
    if (tag) tag.textContent = `${LIB_CUR_SEL[srv].size} / ${total}`;
  }

  // 保存
  $('#libSaveBtn').addEventListener('click', async () => {
    if (!LIB_CUR_USER) return;
    const payload = {};
    let empty = null;
    Object.keys(LIB_CUR_SEL).forEach(srv => {
      const ids = [...LIB_CUR_SEL[srv]].map(Number);
      if (!ids.length) empty = srv;
      payload[srv] = ids;
    });
    if (empty) {
      toast(`${empty} 至少要保留一个媒体库`);
      return;
    }
    if(!Object.keys(payload).length) return toast('没有可保存的线路');
    const instance=MODAL_EPOCH, targetUser=LIB_CUR_USER;
    const btn = $('#libSaveBtn');
    btn.disabled = true; btn.textContent = '保存中…';
    try {
      const d = await api('/api/user/libraries/set', {
        method: 'POST',
        body: JSON.stringify({ username: targetUser, libraries: payload }),
      });
      if(instance !== MODAL_EPOCH || targetUser !== LIB_CUR_USER) return;
      if (d.ok) {
        toast(`已更新 ${targetUser} 的媒体库`);
        closeLibModal();
        loadUsers(true);
      } else {
        toast('部分失败：' + (d.failed || []).map(f => `${f.server} ${f.err || f.skip || ''}`).join('，'));
      }
    } catch (err) {
      toast(err.message);
    } finally {
      if(instance === MODAL_EPOCH) { btn.disabled = false; btn.textContent = '保存'; }
    }
  });
}

/* 一键补全 */
async function fillAllLibraries(dry) {
  if(LIB_BUSY || !IS_ADMIN || !TOKEN) return;
  LIB_BUSY=true;
  const epoch=SESSION_EPOCH;
  $('#libPreviewBtn').disabled=true; $('#libFillBtn').disabled=true;
  const result=$('#libBatchResult'); result.hidden=false;
  result.textContent=dry ? '正在检查三条线路…' : '正在补齐媒体库，请等待结果，勿重复提交。';
  try {
    const d=await api('/api/libraries/fill-all',{method:'POST',body:JSON.stringify({dry:!!dry})});
    if(d.ok === false) { const err=new Error(d.error || '部分线路未完成'); err.result=d; throw err; }
    if(epoch !== SESSION_EPOCH) return;
    const errors=(d.servers||[]).reduce((n,s)=>n+Number(s.err||0),0);
    result.innerHTML=`<strong>${dry ? '预览结果' : '执行结果'}：${d.fixed} 条用户记录${dry ? '待补齐' : '已补齐'}，跳过 ${d.skip} 条</strong>`+
      (d.servers||[]).map(s=>`<p>${esc(s.server)}：${s.ok===false ? '读取失败 '+esc(String(s.err||'')) : `${s.fixed} 条${dry?'待补':'已补'} · 跳过 ${s.skip} · 失败 ${Number(s.err)||0}`}</p>`).join('');
    $('#libBannerHint').textContent=dry?'预览未修改数据；数量按各线路用户记录累计。':'补全结果已列在下方。新建媒体库后可再次检查。';
    if(!dry) loadUsers(true);
  } catch(e) {
    if(epoch===SESSION_EPOCH && TOKEN) {
      const report=e.result;
      result.innerHTML=report?.servers ? `<strong>部分完成：${Number(report.fixed)||0} 条已补齐，存在失败。</strong>` + report.servers.map(x=>`<p>${esc(x.server)}：完成 ${Number(x.fixed)||0} · 失败 ${esc(String(x.err||0))}</p>`).join('') : '未确认全部完成：'+esc(e.message)+'。请先预览核对缺口，再决定是否重试。';
    }
  } finally {
    LIB_BUSY=false;
    $('#libPreviewBtn').disabled=false; $('#libFillBtn').disabled=false;
  }
}

if ($('#libPreviewBtn')) {
  $('#libPreviewBtn').addEventListener('click', () => fillAllLibraries(true));
  $('#libFillBtn').addEventListener('click', () => {
    if (!confirm('将给所有用户补齐缺失的媒体库。\n只追加，不会改动用户已选的库。继续？')) return;
    fillAllLibraries(false);
  });
}

$('#userSearch').addEventListener('input', renderUsers);

$('#userTable').addEventListener('click', async e => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const name = btn.dataset.u;
  if (btn.dataset.act === 'lib') {
    openLibModal(name);
    return;
  }
  if (btn.dataset.act === 'pw') {
    const pw = prompt(`为 ${name} 设置新密码（至少 6 位，不能纯数字/纯字母）`);
    if (pw == null) return;
    if (pw.length < 6) return toast('密码至少 6 位');
    try {
      const d = await api('/api/users/update', {
        method: 'POST',
        body: JSON.stringify({ username: name, password: pw }),
      });
      toast(d.ok ? `已更新 ${name} 的密码` : `部分失败：${d.failed.join('，')}`);
    } catch (err) { toast(err.message); }
  }
  if (btn.dataset.act === 'del') {
    if (!confirm(`确定删除 ${name}？\n会从所有服务器移除，不可恢复。`)) return;
    try {
      const d = await api('/api/users/delete', {
        method: 'POST',
        body: JSON.stringify({ username: name }),
      });
      toast(d.ok ? `已删除 ${name}` : `部分失败：${d.failed.join('，')}`);
      loadUsers(true);
    } catch (err) { toast(err.message); }
  }
});

/* ---------- 求歌 ---------- */
$('#reqTabs').addEventListener('click', e => {
  const b = e.target.closest('button[data-p]');
  if (!b) return;
  curPlat = b.dataset.p;
  $$('#reqTabs button').forEach(x => x.classList.toggle('on', x === b));
  const kw = $('#reqKw').value.trim();
  if (kw) doSearch();
});

async function doSearch() {
  const kw = $('#reqKw').value.trim();
  if (!kw) return toast('请输入关键词');
  const box = $('#reqResults');
  box.innerHTML = skeleton(4);
  try {
    const d = await api(`/api/search?platform=${encodeURIComponent(curPlat)}&kw=${encodeURIComponent(kw)}`);
    const res = d.results || [];
    loadSuggest();
    if (!res.length) {
      box.innerHTML = stateBox('empty', '没有找到这首歌', '换个关键词，或者换一个平台试试。');
      return;
    }
    box.innerHTML = res.map((r, i) => `
      <div class="song-row">
        <span class="idx">${i + 1}</span>
        ${r.cover
          ? `<img class="cov" src="${esc(r.cover)}" alt="" loading="lazy" decoding="async"
                  referrerpolicy="no-referrer" onerror="this.classList.add('cov-fail')">`
          : `<span class="cov cov-none" aria-hidden="true"></span>`}
        <div class="info">
          <div class="t">${esc(r.title)}</div>
          <div class="a">${esc(r.artist)}${r.album ? ' · ' + esc(r.album) : ''}</div>
        </div>
        <span class="plat">${PLAT_NAMES[r.platform] || r.platform}</span>
        <button data-act="submit" data-i="${i}">求歌</button>
      </div>`).join('');
    box._res = res;
  } catch (e) {
    if(e.name === 'AbortError' || !TOKEN) return;
    box.innerHTML = stateBox('error', '搜索失败', e.message,
      '<button class="ghost" onclick="doSearch()">重试</button>');
  }
}

$('#reqSearch').addEventListener('click', doSearch);
$('#reqKw').addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });

$('#reqResults').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act="submit"]');
  if (!b) return;
  const r = ($('#reqResults')._res || [])[+b.dataset.i];
  if (!r) return;
  b.disabled = true;
  try {
    await api('/api/requests/submit', {
      method: 'POST',
      body: JSON.stringify({
        platform: r.platform, song_id: r.song_id,
        title: r.title, artist: r.artist,
      }),
    });
    b.textContent = '已提交';
    toast('已提交求歌，等待审核');
    loadQuota();
  } catch (err) {
    b.disabled = false;
    toast(err.message, 4000);
  }
});

/* ---------- 歌单 ---------- */
$('#plSubmit').addEventListener('click', async () => {
  const url = $('#plUrl').value.trim();
  if (!url) return toast('请粘贴歌单链接');
  const btn = $('#plSubmit');
  btn.disabled = true;
  try {
    await api('/api/playlists/submit', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
    $('#plUrl').value = '';
    $('#plResult').innerHTML = `<div class="ok-tip">已提交，等管理员审核</div>`;
    toast('歌单已提交');
    loadQuota();
  } catch (e) {
    toast(e.message, 4000);
  } finally {
    btn.disabled = false;
  }
});
$('#plUrl').addEventListener('keydown', e => {
  if (e.key === 'Enter') $('#plSubmit').click();
});

/* ---------- 审核 ---------- */
const ST = {
  pending: ['待审核', ''], approved: ['已通过', 'ok'],
  uploaded: ['已上传', 'ok'], rejected: ['已拒绝', 'bad']
};

/* 审核页筛选：todo = 未上传（待审核 + 已通过 + 已拒绝） */
let REQ_FILTER = 'todo', PL_FILTER = 'todo', AR_FILTER = 'todo';
let AR_ROWS = [];

function passFilter(row, f) {
  if (f === 'all') return true;
  if (f === 'todo') return row.status !== 'uploaded';
  return row.status === f;
}

function applyFilter(rows, f) {
  return rows.filter(r => passFilter(r, f));
}

/* 审核页空状态：区分「本来没有」和「筛选后没有」 */
function emptyReviewRow(colspan, kind, f) {
  const total = { request: REQ_ROWS.length, playlist: PL_ROWS.length,
                  artist: AR_ROWS.length }[kind] || 0;
  const label = { request: '求歌', playlist: '歌单', artist: '求歌手' }[kind] || '记录';
  let msg;
  if (f === 'todo') {
    msg = `所有${label}都已上传，没有待处理的`;
  } else if (f === 'all') {
    msg = `还没有人提交${label}`;
  } else {
    msg = `没有「${(ST[f] && ST[f][0]) || f}」的${label}`;
  }
  const hint = total && f !== 'all'
    ? ` <button class="ghost" data-f="all" data-kind="${kind}">看全部 ${total} 条</button>` : '';
  return `<tr><td colspan="${colspan}" class="muted review-empty">
    <div class="re-t">${msg}</div>${hint}</td></tr>`;
}

/* 筛选条上的计数：todo/all 之外按状态计；todo = 未上传总数 */
function paintFilterBar(barId, rows) {
  const bar = $('#' + barId);
  if (!bar) return;
  const cnt = { all: rows.length, todo: rows.filter(r => r.status !== 'uploaded').length };
  ['pending', 'approved', 'rejected', 'uploaded'].forEach(k => {
    cnt[k] = rows.filter(r => r.status === k).length;
  });
  $$('#' + barId + ' button').forEach(b => {
    const n = cnt[b.dataset.f] || 0;
    const fc = b.querySelector('.fc');
    if (fc) fc.textContent = n;
    b.classList.toggle('empty', n === 0 && b.dataset.f !== 'all');
  });
}

async function loadReview() {
  try {
    const d = await api('/api/requests');
    REQ_ROWS = d.requests || [];
    PL_ROWS = d.playlists || [];
    AR_ROWS = d.artists || [];
    renderReqTable();
    renderPlTable();
    renderArTable();
    $$('#reqHead,#reqSelAll,#plHead,#plSelAll,#arHead,#arSelAll').forEach(c=>{c.checked=false;c.indeterminate=false;});
    updateSel('request');
    updateSel('playlist');
    updateSel('artist');
  } catch (e) { toast(e.message); }
}

function renderReqTable() {
  const rows = applyFilter(REQ_ROWS, REQ_FILTER);
  paintFilterBar('reqFilter', REQ_ROWS);
  if (!rows.length) {
    $('#reqTable tbody').innerHTML = emptyReviewRow(7, 'request', REQ_FILTER);
    return;
  }
  $('#reqTable tbody').innerHTML = rows.map(r => `
    <tr>
      <td><input type="checkbox" class="rowchk" data-k="request" data-id="${r.id}"></td>
      <td data-l="时间" class="cell-time">${fmtTime(r.ts)}</td>
      <td data-l="用户">${esc(r.username)}${r.bound ? '' : ' <span class="nobind">未绑定 TG</span>'}</td>
      <td data-l="歌曲">${esc(r.title)}${r.artist ? ` <span class="muted">- ${esc(r.artist)}</span>` : ''}</td>
      <td data-l="票数">${r.votes || 0}</td>
      <td data-l="状态"><span class="badge ${ST[r.status]?.[1] || ''}">${ST[r.status]?.[0] || r.status}</span></td>
      <td><div class="acts">
        <button data-k="request" data-id="${r.id}" data-s="approved">通过</button>
        <button data-k="request" data-id="${r.id}" data-s="uploaded">已上传</button>
        <button data-k="request" data-id="${r.id}" data-s="rejected" class="danger">拒绝</button>
      </div></td>
    </tr>`).join('');
}

function renderPlTable() {
  const prow = applyFilter(PL_ROWS, PL_FILTER);
  paintFilterBar('plFilter', PL_ROWS);
  if (!prow.length) {
    $('#plTable tbody').innerHTML = emptyReviewRow(6, 'playlist', PL_FILTER);
    return;
  }
  $('#plTable tbody').innerHTML = prow.map(p => {
    const link = p.note || '';
    const show = link
      ? `<a href="${esc(link)}" target="_blank" rel="noopener">${esc(shortUrl(link))}</a>`
      : esc(p.name || '—');
    return `
    <tr>
      <td><input type="checkbox" class="rowchk" data-k="playlist" data-id="${p.id}"></td>
      <td data-l="时间" class="cell-time">${fmtTime(p.ts)}</td>
      <td data-l="用户">${esc(p.username)}${p.bound ? '' : ' <span class="nobind">未绑定 TG</span>'}</td>
      <td data-l="歌单">${show}${p.platform ? ` <span class="badge">${PLAT_NAMES[p.platform] || p.platform}</span>` : ''}</td>
      <td data-l="状态"><span class="badge ${ST[p.status]?.[1] || ''}">${ST[p.status]?.[0] || p.status}</span></td>
      <td><div class="acts">
        <button data-k="playlist" data-id="${p.id}" data-s="approved">通过</button>
        <button data-k="playlist" data-id="${p.id}" data-s="uploaded">已上传</button>
        <button data-k="playlist" data-id="${p.id}" data-s="rejected" class="danger">拒绝</button>
      </div></td>
    </tr>`;
  }).join('');
}

function renderArTable() {
  const rows = applyFilter(AR_ROWS, AR_FILTER);
  paintFilterBar('arFilter', AR_ROWS);
  if (!rows.length) {
    $('#arTable tbody').innerHTML = emptyReviewRow(6, 'artist', AR_FILTER);
    return;
  }
  $('#arTable tbody').innerHTML = rows.map(a => `
    <tr>
      <td><input type="checkbox" class="rowchk" data-k="artist" data-id="${a.id}"></td>
      <td data-l="时间" class="cell-time">${fmtTime(a.ts)}</td>
      <td data-l="用户">${esc(a.username)}${a.bound ? '' : ' <span class="nobind">未绑定 TG</span>'}</td>
      <td data-l="歌手"><strong>${esc(a.name)}</strong>${a.note ? ` <span class="muted">- ${esc(a.note)}</span>` : ''}</td>
      <td data-l="状态"><span class="badge ${ST[a.status]?.[1] || ''}">${ST[a.status]?.[0] || a.status}</span></td>
      <td><div class="acts">
        <button data-k="artist" data-id="${a.id}" data-s="approved">通过</button>
        <button data-k="artist" data-id="${a.id}" data-s="uploaded">已上传</button>
        <button data-k="artist" data-id="${a.id}" data-s="rejected" class="danger">拒绝</button>
      </div></td>
    </tr>`).join('');
}

function shortUrl(u) {
  try {
    const o = new URL(u);
    const id = (u.match(/(\d{5,})/) || [])[1];
    return o.hostname.replace('www.', '') + (id ? ' / ' + id : '');
  } catch (e) { return u.slice(0, 40); }
}

/* 求歌页：求歌曲 / 求歌手 切换 */
if ($('#kindTabs')) {
  $('#kindTabs').addEventListener('click', e => {
    const b = e.target.closest('button[data-k]');
    if (!b) return;
    $$('#kindTabs button').forEach(x => x.classList.toggle('on', x === b));
    const isSong = b.dataset.k === 'song';
    $('#kindSong').hidden = !isSong;
    $('#kindArtist').hidden = isSong;
    if (!isSong) { loadMyArtists(); }
  });
}

/* 求歌手：提交 */
if ($('#artistSubmit')) {
  const doSubmit = async () => {
    const name = ($('#artistName').value || '').trim();
    if (!name) return toast('请输入歌手名');
    const btn = $('#artistSubmit');
    if(btn.disabled) return;
    btn.disabled = true;
    try {
      await api('/api/artists/submit', {
        method: 'POST', body: JSON.stringify({ name }),
      });
      toast(`已提交歌手「${name}」`);
      $('#artistName').value = '';
      $('#artistResult').innerHTML = `<div class="ok-box">已提交「${esc(name)}」，等待管理员处理。</div>`;
      loadQuota();
      loadMyArtists();
    } catch (err) {
      $('#artistResult').innerHTML = `<div class="err-box">${esc(err.message)}</div>`;
      toast(err.message);
    } finally { btn.disabled = false; }
  };
  $('#artistSubmit').addEventListener('click', doSubmit);
  $('#artistName').addEventListener('keydown', e => { if (e.key === 'Enter') doSubmit(); });
}

/* 我提交过的歌手 */
async function loadMyArtists() {
  const tb = $('#myArtistTable tbody');
  if (!tb) return;
  try {
    const d = await api('/api/requests');
    const me = String(d.me || window.ME_USER || '').toLowerCase();
    if (!me) { tb.innerHTML = '<tr><td colspan="3" class="muted" style="padding:20px;text-align:center">无法识别当前用户</td></tr>'; return; }
    const mine = (d.artists || []).filter(a => String(a.username || '').toLowerCase() === me);
    tb.innerHTML = mine.length ? mine.map(a => `
      <tr>
        <td data-l="时间" class="cell-time">${fmtTime(a.ts)}</td>
        <td data-l="歌手"><strong>${esc(a.name)}</strong></td>
        <td data-l="状态"><span class="badge ${ST[a.status]?.[1] || ''}">${ST[a.status]?.[0] || a.status}</span></td>
      </tr>`).join('') : '<tr><td colspan="3" class="muted" style="padding:20px;text-align:center">还没有提交过歌手</td></tr>';
  } catch (e) { /* 静默 */ }
}

/* 筛选条：切换时清空勾选，避免误操作到隐藏行 */
document.addEventListener('click', e => {
  const b = e.target.closest('.filter-bar button, .review-empty button[data-f]');
  if (!b || !b.dataset.f) return;
  const bar = b.closest('.filter-bar');
  const BAR_KIND = { reqFilter: 'request', plFilter: 'playlist', arFilter: 'artist' };
  const kind = b.dataset.kind || (bar && BAR_KIND[bar.id]) || 'request';
  const f = b.dataset.f;
  if (kind === 'request') { REQ_FILTER = f; }
  else if (kind === 'playlist') { PL_FILTER = f; }
  else { AR_FILTER = f; }
  if (bar) {
    $$('#' + bar.id + ' button').forEach(x => x.classList.toggle('on', x.dataset.f === f));
  } else {
    const BID = { request: '#reqFilter', playlist: '#plFilter', artist: '#arFilter' };
    const bid = BID[kind] || BID.request;
    $$(bid + ' button').forEach(x => x.classList.toggle('on', x.dataset.f === f));
  }
  // 清空该类勾选
  $$(`.rowchk[data-k="${kind}"]`).forEach(c => { c.checked = false; });
  const IDS = { request: ['#reqHead', '#reqSelAll'], playlist: ['#plHead', '#plSelAll'],
                artist: ['#arHead', '#arSelAll'] };
  const pair = IDS[kind] || IDS.request;
  const h = $(pair[0]);
  const a = $(pair[1]);
  if (h) h.checked = false;
  if (a) a.checked = false;
  updateSel(kind);
  if (kind === 'request') renderReqTable();
  else if (kind === 'playlist') renderPlTable();
  else renderArTable();
});

/* 单选操作 */
$('#page-review').addEventListener('click', async e => {
  const btn = e.target.closest('button[data-s]');
  if (!btn || btn.classList.contains('batch-act')) return;
  const kind = btn.dataset.k, id = btn.dataset.id, status = btn.dataset.s;
  const note = status === 'rejected' ? (prompt('拒绝原因（可留空）') || '') : '';
  try {
    const res = await api('/api/requests/review', {
      method: 'POST',
      body: JSON.stringify({ kind, id, status, note }),
    });
    if (res.notified) toast('已处理，已通知用户');
    else if (!res.bound) toast('已处理，但该用户未绑定 TG');
    else toast('已处理，但通知发送失败');
    loadReview();
  } catch (err) { toast(err.message); }
});

/* 多选：勾选框与全选 */
document.addEventListener('change', e => {
  const t = e.target;
  if (t.classList && t.classList.contains('rowchk')) {
    updateSel(t.dataset.k);
    return;
  }
  if (t.id === 'reqHead' || t.id === 'reqSelAll') {
    const k = 'request';
    $$(`.rowchk[data-k="${k}"]`).forEach(c => c.checked = t.checked);
    const h = $('#reqHead'), a = $('#reqSelAll');
    if (h) h.checked = t.checked;
    if (a) a.checked = t.checked;
    updateSel(k);
    return;
  }
  if (t.id === 'plHead' || t.id === 'plSelAll') {
    const k = 'playlist';
    $$(`.rowchk[data-k="${k}"]`).forEach(c => c.checked = t.checked);
    const h = $('#plHead'), a = $('#plSelAll');
    if (h) h.checked = t.checked;
    if (a) a.checked = t.checked;
    updateSel(k);
    return;
  }
  if (t.id === 'arHead' || t.id === 'arSelAll') {
    const k = 'artist';
    $$(`.rowchk[data-k="${k}"]`).forEach(c => c.checked = t.checked);
    const h = $('#arHead'), a = $('#arSelAll');
    if (h) h.checked = t.checked;
    if (a) a.checked = t.checked;
    updateSel(k);
    return;
  }
});

function selectedIds(kind) {
  return $$(`.rowchk[data-k="${kind}"]:checked`).map(c => c.dataset.id);
}

function updateSel(kind) {
  const ids = selectedIds(kind);
  const SEL = { request: '#reqSelCount', playlist: '#plSelCount', artist: '#arSelCount' };
  const el = $(SEL[kind] || SEL.request);
  if (el) el.textContent = `已选 ${ids.length}`;
}

/* 批量操作 */
$('#page-review').addEventListener('click', async e => {
  const btn = e.target.closest('button.batch-act');
  if (!btn) return;
  const kind = btn.dataset.k;
  const ids = selectedIds(kind);
  if (!ids.length) return toast('请先勾选记录');

  if (btn.dataset.del === '1') {
    if (!confirm(`确定删除选中的 ${ids.length} 条记录？不可恢复。`)) return;
    try {
      const d = await api('/api/review/delete', {
        method: 'POST',
        body: JSON.stringify({ kind, ids }),
      });
      toast(`已删除 ${d.count} 条`);
      loadReview();
    } catch (err) { toast(err.message); }
    return;
  }

  const status = btn.dataset.s;
  const note = status === 'rejected'
    ? (prompt(`拒绝选中的 ${ids.length} 条，原因（可留空）`) || '')
    : '';
  try {
    const d = await api('/api/review/batch', {
      method: 'POST',
      body: JSON.stringify({ kind, ids, status, note }),
    });
    let msg = `已处理 ${d.count} 条`;
    if (typeof d.sent === 'number') {
      msg += `，已通知 ${d.sent} 人`;
      if (d.unbound) msg += `，${d.unbound} 人未绑定 TG`;
      if (d.failed) msg += `，${d.failed} 条发送失败`;
    }
    toast(msg);
    loadReview();
  } catch (err) { toast(err.message); }
});

/* ---------- 日志 ---------- */
async function loadAudit() {
  try {
    const d = await api('/api/audit');
    $('#auditTable tbody').innerHTML = (d.logs || []).map(l => `
      <tr>
        <td data-l="时间" class="cell-time">${fmtTime(l.ts)}</td>
        <td data-l="操作人">${esc(l.actor)}</td>
        <td data-l="动作">${esc(l.action)}</td>
        <td data-l="对象">${esc(l.target)}</td>
        <td class="muted">${esc(l.detail)}</td>
      </tr>`).join('') || '<tr><td colspan="5" class="muted" style="padding:22px">暂无日志</td></tr>';
  } catch (e) { toast(e.message); }
}

/* ---------- 启动 ---------- */
(async function boot() {
  if (!TOKEN) return;
  const epoch=SESSION_EPOCH;
  $('#loginErr').textContent='正在验证登录状态…';
  try {
    const d = await api('/api/me');
    if (epoch !== SESSION_EPOCH) return;
    IS_ADMIN = !!d.isAdmin; enterApp(d.username);
  } catch (e) {
    if(epoch === SESSION_EPOCH) logout(true);
  }
})();

/* Pixel valley shell: transitions only on interaction, no ambient animation loop. */
function toggleDrawer(open) {
  if (!TOKEN || document.body.dataset.auth !== 'user') return;
  document.body.classList.toggle('drawer-open', !!open);
  $('#menuToggle').setAttribute('aria-expanded', String(!!open));
  if(open) $('#drawerClose').focus(); else $('#menuToggle').focus();
}
$('#menuToggle').addEventListener('click',()=>toggleDrawer(!document.body.classList.contains('drawer-open')));
$('#drawerClose').addEventListener('click',()=>toggleDrawer(false));
$('#drawerBackdrop').addEventListener('click',()=>toggleDrawer(false));
document.addEventListener('keydown',e=>{
 if(e.key==='Escape' && document.body.classList.contains('drawer-open')) toggleDrawer(false);
 if(e.key==='Tab' && document.body.classList.contains('drawer-open')) {
  const els=$$('button:not([hidden]),a:not([hidden])',$('#appDrawer')).filter(x=>x.getClientRects().length && !x.disabled);
  const a=els[0],b=els[els.length-1];
  if(e.shiftKey && document.activeElement===a){e.preventDefault();b.focus();}
  if(!e.shiftKey && document.activeElement===b){e.preventDefault();a.focus();}
 }
});
$$('.side nav a').forEach(a=>a.addEventListener('click',e=>e.preventDefault()));
$('#statCards').addEventListener('wheel',e=>{
 const el=e.currentTarget;
 if(Math.abs(e.deltaY)>Math.abs(e.deltaX) && el.scrollWidth>el.clientWidth &&
   ((e.deltaY>0 && el.scrollLeft<el.scrollWidth-el.clientWidth-1)||(e.deltaY<0 && el.scrollLeft>0))) {
   el.scrollLeft+=e.deltaY;e.preventDefault();
 }
},{passive:false});
