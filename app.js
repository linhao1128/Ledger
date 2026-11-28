'use strict';

// ---------- constants ----------
const KEY = 'ledger.v1';
const METHODS = [['cash', '现金'], ['debit', 'Debit Card'], ['tng', "Touch 'n Go"], ['cc', '信用卡']];
const METHOD_NAME = Object.fromEntries(METHODS);
const METHOD_SHORT = { cash: '现金', debit: 'Debit', tng: 'TNG', cc: '信用卡' };
const TYPE_NAME = { daily: '日常', bill: '账单', reserve: '预留', ccpay: '还信用卡' };
const DEFAULT_SETTINGS = {
  income: 0,
  dailyCategories: ['外食', '饮料零食', '孩子', '日用品', '娱乐', '其他'],
  bills: [],          // {key, name, amount, method, variable, toReserve}
  reserveItems: [],   // {name, month ('1'..'12' | '待定'), amount}
  accounts: [         // {key, name, kind: 'asset' | 'liability'}
    { key: 'cash', name: '现金', kind: 'asset' },
    { key: 'tng', name: "Touch 'n Go", kind: 'asset' },
  ],
  exportReminderDays: 7,
};

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const r2 = (n) => Math.round((+n || 0) * 100) / 100;
const sum = (arr) => r2(arr.reduce((a, e) => a + (+e.amount || 0), 0));
function today() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
const ymOf = (s) => String(s).slice(0, 7);
function addMonths(ym, k) {
  let [y, m] = ym.split('-').map(Number);
  m += k;
  while (m > 12) { m -= 12; y++; }
  while (m < 1) { m += 12; y--; }
  return `${y}-${pad(m)}`;
}
function ymLabel(ym) { const [y, m] = ym.split('-'); return `${y}年${+m}月`; }
function dLabel(d) { const [, m, day] = d.split('-'); return `${+m}/${+day}`; }
function money(n) {
  n = r2(n);
  const v = Math.abs(n);
  const s = v.toLocaleString('en-MY', { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 });
  return (n < 0 ? '−' : '') + 'RM' + s;
}
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
function parseAmount(s) {
  const n = parseFloat(String(s ?? '').replace(/[,\s]/g, '').replace(/^RM/i, ''));
  return Number.isFinite(n) ? r2(n) : null;
}
const nowIso = () => new Date().toISOString();

// ---------- storage ----------
function normalize(d) {
  d = d && typeof d === 'object' ? d : {};
  d.version = 1;
  d.settings = Object.assign(structuredClone(DEFAULT_SETTINGS), d.settings || {});
  d.entries = Array.isArray(d.entries) ? d.entries : [];
  d.balances = Array.isArray(d.balances) ? d.balances : [];
  d.meta = d.meta || {};
  return d;
}
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return normalize(JSON.parse(raw));
  } catch (e) { console.error('load failed', e); }
  return normalize({});
}
let db = load();
function save() {
  localStorage.setItem(KEY, JSON.stringify(db));
  if (!db.meta.persistAsked && navigator.storage && navigator.storage.persist) {
    db.meta.persistAsked = true;
    navigator.storage.persist().then((ok) => { db.meta.persisted = ok; localStorage.setItem(KEY, JSON.stringify(db)); });
  }
}

// ---------- queries ----------
const live = () => db.entries.filter((e) => !e.deleted);
const entryMonth = (e) => (e.type === 'bill' ? e.month : ymOf(e.date));
const entriesIn = (type, ym) => live().filter((e) => e.type === type && entryMonth(e) === ym);
const byDateDesc = (a, b) => (b.date + (b.createdAt || '')).localeCompare(a.date + (a.createdAt || ''));
const billByKey = (k) => db.settings.bills.find((b) => b.key === k);
const billName = (k) => (billByKey(k) || {}).name || k;
const billsBudget = () => r2(db.settings.bills.reduce((a, b) => a + (+b.amount || 0), 0));
const dailyBudget = () => r2(db.settings.income - billsBudget());
const billEntry = (key, ym) => live().find((e) => e.type === 'bill' && e.category === key && e.month === ym);
const reserveKeys = () => new Set(db.settings.bills.filter((b) => b.toReserve).map((b) => b.key));
function reserveBalance() {
  const keys = reserveKeys();
  const inflow = sum(live().filter((e) => e.type === 'bill' && keys.has(e.category)));
  const out = sum(live().filter((e) => e.type === 'reserve'));
  return r2(inflow - out);
}
function billsOutflow(ym) {
  // actual for paid items + budget for unpaid ones
  const paid = entriesIn('bill', ym);
  const paidKeys = new Set(paid.map((e) => e.category));
  const unpaid = db.settings.bills.filter((b) => !paidKeys.has(b.key));
  return r2(sum(paid) + unpaid.reduce((a, b) => a + (+b.amount || 0), 0));
}
const projectedLeft = (ym) => r2(db.settings.income - billsOutflow(ym) - sum(entriesIn('daily', ym)));
function ccSpending(ym) {
  return sum(live().filter((e) => e.method === 'cc' && e.type !== 'ccpay' && ymOf(e.date) === ym));
}
const liveBalances = () => db.balances.filter((b) => !b.deleted);
function latestBalance(acc, asOf) {
  const list = liveBalances().filter((b) => b.account === acc && (!asOf || b.date <= asOf)).sort((a, b) => (b.date + b.updatedAt).localeCompare(a.date + a.updatedAt));
  return list[0] || null;
}
function netWorth(asOf) {
  let total = 0, any = false;
  for (const a of db.settings.accounts) {
    const b = latestBalance(a.key, asOf);
    if (!b) continue;
    any = true;
    total += a.kind === 'liability' ? -b.amount : b.amount;
  }
  return any ? r2(total) : null;
}
function daysSinceExport() {
  if (!db.meta.lastExport) return Infinity;
  return (Date.now() - new Date(db.meta.lastExport).getTime()) / 86400000;
}
const isSetUp = () => db.settings.income > 0 || db.settings.bills.length > 0;

// ---------- ui state ----------
const thisMonth = () => ymOf(today());
const ui = {
  tab: 'daily',
  cat: null,
  method: db.meta.lastMethod || 'cash',
  billMonth: thisMonth(),
  sumMonth: thisMonth(),
};

// ---------- rendering ----------
const TITLES = { daily: '首页', bills: '每月账单', reserve: '年度预留', accounts: '户口余额', summary: '总结', settings: '设置' };
function render(keepScroll) {
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === ui.tab ? 'page' : 'false'));
  $('#title').textContent = TITLES[ui.tab];
  const view = $('#view');
  const top = view.scrollTop;
  view.innerHTML = VIEWS[ui.tab]();
  view.scrollTop = keepScroll ? top : 0;
  $('#fab').hidden = ui.tab !== 'daily';
}

function setupBanner() {
  if (isSetUp()) return '';
  return `<div class="banner info"><span>还没有设置收入和账单。先在“设置”导入设置文件。</span><button data-action="tab" data-tab="settings">去设置</button></div>`;
}
function exportBanner() {
  if (!db.entries.length && !db.balances.length) return '';
  const d = daysSinceExport();
  if (d < db.settings.exportReminderDays) return '';
  const msg = d === Infinity ? '资料还没备份过。' : `已经 ${Math.floor(d)} 天没备份了。`;
  return `<div class="banner ${d >= 14 ? 'warn' : 'info'}"><span>${msg}资料只存在这部手机里。</span><button data-action="export">导出</button></div>`;
}
function methodChips(name, current) {
  return `<div class="chips" role="group">${METHODS.map(([k, v]) => `<button type="button" class="chip" data-chip="${name}" data-value="${k}" aria-pressed="${k === current}">${v}</button>`).join('')}</div>`;
}
function methodSelect(name, current) {
  return `<select class="input" name="${name}">${METHODS.map(([k, v]) => `<option value="${k}" ${k === current ? 'selected' : ''}>${v}</option>`).join('')}</select>`;
}
function entryRow(e, opts = {}) {
  const title = opts.title || (e.type === 'bill' ? billName(e.category) : e.category || TYPE_NAME[e.type]);
  const sub = [dLabel(e.date), e.note].filter(Boolean).map(esc).join(' · ');
  const badge = e.method ? `<span class="badge ${e.method === 'cc' ? 'cc' : ''}">${METHOD_SHORT[e.method]}</span>` : '';
  return `<li><button class="item" data-action="edit" data-id="${e.id}">
    <span class="main"><span class="t">${esc(title)}${badge}</span><span class="s">${sub}</span></span>
    <span class="amount">${money(e.amount)}</span></button></li>`;
}
function monthNav(which, ym) {
  return `<div class="month-nav"><button data-action="month" data-which="${which}" data-step="-1" aria-label="上个月">‹</button><strong>${ymLabel(ym)}</strong><button data-action="month" data-which="${which}" data-step="1" aria-label="下个月">›</button></div>`;
}

const VIEWS = {};

const CAT_ICON = { '外食': '🍜', '饮料零食': '🧋', '孩子': '🧒', '日用品': '🧴', '娱乐': '🎬', '其他': '📦' };
const CAT_TINTS = ['t1', 't2', 't3', 't4', 't5', 't6'];
function catIcon(c) {
  const i = Math.max(0, db.settings.dailyCategories.indexOf(c));
  const glyph = CAT_ICON[c] || esc(String(c || '?').slice(0, 1));
  return `<span class="cat-ic ${CAT_TINTS[i % CAT_TINTS.length]}" aria-hidden="true">${glyph}</span>`;
}
function dayHeading(d) {
  const t = today();
  const y = new Date(); y.setDate(y.getDate() - 1);
  const yd = `${y.getFullYear()}-${pad(y.getMonth() + 1)}-${pad(y.getDate())}`;
  const [, m, day] = d.split('-');
  const wk = '日一二三四五六'[new Date(d + 'T00:00').getDay()];
  const name = d === t ? '今天' : d === yd ? '昨天' : `星期${wk}`;
  return `${name} · ${+m}月${+day}日`;
}

VIEWS.daily = () => {
  const ym = thisMonth();
  const list = entriesIn('daily', ym).sort(byDateDesc);
  const spent = sum(list);
  const budget = dailyBudget();
  const left = r2(budget - spent);
  const pct = budget > 0 ? Math.min(100, (spent / budget) * 100) : spent > 0 ? 100 : 0;
  const todaySpent = sum(list.filter((e) => e.date === today()));
  const days = [];
  for (const e of list) {
    const last = days[days.length - 1];
    if (last && last.date === e.date) last.items.push(e); else days.push({ date: e.date, items: [e] });
  }
  const dayHtml = days.map((d) => `<section class="day">
      <div class="day-head"><span>${dayHeading(d.date)}</span><span class="num">−${money(sum(d.items))}</span></div>
      <ul class="list">${d.items.map((e) => `<li><button class="item" data-action="edit" data-id="${e.id}">
        ${catIcon(e.category)}
        <span class="main"><span class="t">${esc(e.note || e.category)}</span><span class="s">${esc(e.note ? e.category : '')}${e.note ? ' · ' : ''}${METHOD_SHORT[e.method] || ''}</span></span>
        <span class="amount">${money(e.amount)}</span></button></li>`).join('')}</ul></section>`).join('');
  return `${setupBanner()}${exportBanner()}
  <section class="hero-card">
    <div class="hero-top"><span>${+ym.slice(5)}月 日常开销还剩</span><span>今天 ${money(todaySpent)}</span></div>
    <div class="big ${left < 0 ? 'neg' : ''}">${money(left)}</div>
    <div class="bar ${left < 0 ? 'over' : ''}"><i style="width:${pct}%"></i></div>
    <div class="hero-sub"><span>已用 ${money(spent)}</span><span>预算 ${money(budget)}</span></div>
  </section>
  ${dayHtml || `<div class="empty-state"><div class="empty-ic">🧾</div><div>这个月还没有记录</div><div class="muted small">按右下角的 ＋ 记第一笔</div></div>`}
  <div class="fab-space"></div>`;
};

// ---------- add / edit a daily entry (keypad sheet) ----------
function openAdd(id) {
  const e = id ? db.entries.find((x) => x.id === id) : null;
  const cats = [...new Set([...db.settings.dailyCategories, ...(e ? [e.category] : [])])];
  const cat = e ? e.category : (cats.includes(ui.cat) ? ui.cat : cats[0]);
  const method = e ? e.method : ui.method;
  const amt = e ? String(e.amount) : '';
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'del'];
  openSheet({
    title: e ? '修改记录' : '记一笔',
    body: `<input type="hidden" name="amount" value="${amt}">
      <div class="amt-display"><span>RM</span><b data-amt>${amt || '0'}</b></div>
      <div class="cat-grid">${cats.map((c) => `<button type="button" class="cat-btn" data-chip="cat" data-value="${esc(c)}" aria-pressed="${c === cat}">${catIcon(c)}<span>${c.length > 3 ? esc(c.slice(0, Math.ceil(c.length / 2))) + '<br>' + esc(c.slice(Math.ceil(c.length / 2))) : esc(c)}</span></button>`).join('')}</div>
      <div class="seg" role="group" aria-label="怎么付">${METHODS.map(([k]) => `<button type="button" data-chip="method" data-value="${k}" aria-pressed="${k === method}">${METHOD_SHORT[k]}</button>`).join('')}</div>
      <div class="note-row"><input class="input" name="note" value="${esc(e ? e.note : '')}" placeholder="备注，例如：麦当劳" enterkeyhint="done"><input class="input date-chip" type="date" name="date" value="${e ? e.date : today()}" max="${today()}" aria-label="日期"></div>
      <div class="keypad">${keys.map((k) => `<button type="button" data-action="key" data-key="${k}" ${k === 'del' ? 'aria-label="删除"' : ''}>${k === 'del' ? '⌫' : k}</button>`).join('')}</div>`,
    submit: e ? '保存' : '记下来',
    danger: e ? '删除' : null,
    onDanger: () => { if (confirm('确定删除这笔记录？')) { deleteEntry(e.id); toast('已删除'); return true; } return false; },
    onSubmit: (fd, form) => {
      const c = readCommon(fd);
      if (!c) return false;
      const pick = (g) => (form.querySelector(`[data-chip="${g}"][aria-pressed="true"]`) || {}).dataset;
      const category = (pick('cat') || {}).value || cats[0];
      const m = (pick('method') || {}).value || 'cash';
      ui.cat = category; ui.method = m; db.meta.lastMethod = m;
      upsertEntry(Object.assign(e ? { ...e } : { id: uid(), type: 'daily' }, { category, method: m }, c));
      toast(e ? '已更新' : `已记 ${money(c.amount)} ${category}`);
      return true;
    },
    noAutofocus: true,
  });
  sheet.classList.add('keypad-sheet');
}
function keyPress(k) {
  const form = sheet.querySelector('form');
  if (!form || !form.amount) return;
  let v = form.amount.value;
  if (k === 'del') v = v.slice(0, -1);
  else if (k === '.') { if (!v.includes('.')) v = (v || '0') + '.'; }
  else {
    const [i, d] = v.split('.');
    if (d !== undefined && d.length >= 2) return;
    if (d === undefined && i.length >= 6) return;
    v = v === '0' ? k : v + k;
  }
  form.amount.value = v;
  sheet.querySelector('[data-amt]').textContent = v || '0';
}

VIEWS.bills = () => {
  const ym = ui.billMonth;
  const bills = db.settings.bills;
  if (!bills.length) return `${setupBanner()}<div class="empty">还没有账单项目。去“设置”添加或导入。</div>`;
  const row = (b) => {
    const e = billEntry(b.key, ym);
    const diff = e ? r2(e.amount - b.amount) : 0;
    const right = e
      ? `${money(e.amount)}<small>${diff === 0 ? '已付' : diff > 0 ? `<span class="up">比预算多 ${money(diff)}</span>` : `<span class="down">比预算少 ${money(-diff)}</span>`}</small>`
      : `<span class="muted">${money(b.amount)}</span><small>未付</small>`;
    const sub = e ? [dLabel(e.date), METHOD_SHORT[e.method], e.note].filter(Boolean).map(esc).join(' · ') : `预算 · ${METHOD_SHORT[b.method] || ''}${b.variable ? ' · 金额会变' : ''}`;
    return `<li><button class="item" data-action="bill" data-key="${esc(b.key)}"><span class="dot ${e ? 'on' : ''}"></span>
      <span class="main"><span class="t">${esc(b.name)}</span><span class="s">${sub}</span></span><span class="amount">${right}</span></button></li>`;
  };
  const direct = bills.filter((b) => b.method !== 'cc');
  const cc = bills.filter((b) => b.method === 'cc');
  const paid = entriesIn('bill', ym);
  const unpaidFixed = bills.filter((b) => !b.variable && !billEntry(b.key, ym));
  const pays = entriesIn('ccpay', ym).sort(byDateDesc);
  const prev = addMonths(ym, -1);
  const prevCc = ccSpending(prev);
  const paidTotal = sum(pays);
  const gap = r2(paidTotal - prevCc);
  return `${monthNav('billMonth', ym)}
  <section class="card"><div class="kv">
    <span>预算</span><span class="v">${money(billsBudget())}</span>
    <span>已付 ${paid.length}/${bills.length} 项</span><span class="v">${money(sum(paid))}</span>
  </div>
  ${unpaidFixed.length ? `<div style="margin-top:10px"><button class="btn ghost small block" data-action="payFixed">把 ${unpaidFixed.length} 项固定账单按预算记为已付</button></div>` : ''}
  </section>
  <section class="card"><h2>直接付<small>银行转账 / Debit</small></h2><ul class="list">${direct.map(row).join('')}</ul></section>
  ${cc.length ? `<section class="card"><h2>扣信用卡</h2><ul class="list">${cc.map(row).join('')}</ul></section>` : ''}
  <section class="card"><h2>还信用卡<small>不算开销，只是还钱</small></h2>
    ${pays.length ? `<ul class="list">${pays.map((e) => entryRow(e, { title: '还信用卡' })).join('')}</ul>` : '<div class="muted small" style="margin-bottom:10px">这个月还没记录还款</div>'}
    <button class="btn ghost small block" data-action="ccpay">记录还款</button>
    ${pays.length ? `<div class="kv small" style="margin-top:12px">
      <span>${ymLabel(prev)} 记录的信用卡开销</span><span class="v">${money(prevCc)}</span>
      <span>${ymLabel(ym)} 还款</span><span class="v">${money(paidTotal)}</span>
      <span class="total">${gap > 0 ? '可能漏记了' : gap < 0 ? '记录比账单多' : '刚好对上'}</span><span class="v total ${gap > 0 ? 'up' : ''}">${money(Math.abs(gap))}</span>
    </div><div class="muted small" style="margin-top:6px">账单周期跟月份不完全一样，有小差距是正常的。</div>` : ''}
  </section>`;
};

VIEWS.reserve = () => {
  const bal = reserveBalance();
  const year = today().slice(0, 4);
  const spends = live().filter((e) => e.type === 'reserve').sort(byDateDesc);
  const items = db.settings.reserveItems;
  const monthly = sum(db.settings.bills.filter((b) => b.toReserve));
  const doneThisYear = (name) => spends.filter((e) => e.category === name && e.date.startsWith(year));
  return `<section class="card hero">
    <div class="label">预留户口应有余额</div>
    <div class="big ${bal < 0 ? 'neg' : ''}">${money(bal)}</div>
    <div class="muted small">每月转入 ${money(monthly)}（在“账单”记已付），减去下面的开销。可以跟银行 app 里的余额对一对。</div>
  </section>
  <button class="btn block" data-action="reserveAdd" style="margin-bottom:12px">记一笔预留开销</button>
  <section class="card"><h2>${year} 年的项目</h2>
    ${items.length ? `<ul class="list">${items.map((it) => {
      const done = doneThisYear(it.name);
      return `<li><div class="item"><span class="dot ${done.length ? 'on' : ''}"></span><span class="main"><span class="t">${esc(it.name)}</span><span class="s">${it.month === '待定' ? '月份待定' : esc(it.month) + '月'}</span></span>
        <span class="amount">${done.length ? money(sum(done)) + '<small>已花</small>' : `<span class="muted">${money(it.amount)}</span><small>预计</small>`}</span></div></li>`;
    }).join('')}</ul>` : '<div class="empty">还没有项目。去“设置”添加。</div>'}
  </section>
  <section class="card"><h2>开销记录</h2>${spends.length ? `<ul class="list">${spends.map((e) => entryRow(e)).join('')}</ul>` : '<div class="empty">还没有记录</div>'}</section>`;
};

VIEWS.accounts = () => {
  const accs = db.settings.accounts;
  const nw = netWorth();
  const dates = [...new Set(liveBalances().map((b) => b.date))].sort().reverse().slice(0, 12);
  const hist = dates.map((d, i) => {
    const v = netWorth(d);
    const prevD = dates[i + 1];
    const pv = prevD ? netWorth(prevD) : null;
    const diff = pv == null ? null : r2(v - pv);
    return `<li><div class="item"><span class="main"><span class="t">${d}</span></span><span class="amount">${money(v)}${diff == null ? '' : `<small class="${diff < 0 ? 'up' : 'down'}">${diff >= 0 ? '+' : ''}${money(diff)}</small>`}</span></div></li>`;
  }).join('');
  return `<section class="card hero">
    <div class="label">净资产（所有户口 − 信用卡欠款）</div>
    <div class="big ${nw != null && nw < 0 ? 'neg' : ''}">${nw == null ? '—' : money(nw)}</div>
    <div class="muted small">不包括公积金。</div>
  </section>
  <button class="btn block" data-action="balances" style="margin-bottom:12px">更新余额</button>
  <section class="card"><h2>户口</h2><ul class="list">${accs.map((a) => {
    const b = latestBalance(a.key);
    return `<li><div class="item"><span class="main"><span class="t">${esc(a.name)}${a.kind === 'liability' ? '<span class="badge cc">欠款</span>' : ''}</span><span class="s">${b ? '更新于 ' + b.date : '还没记录'}</span></span><span class="amount">${b ? money(a.kind === 'liability' ? -b.amount : b.amount) : '—'}</span></div></li>`;
  }).join('')}</ul></section>
  <section class="card"><h2>净资产变化</h2>${hist ? `<ul class="list">${hist}</ul>` : '<div class="empty">更新过两次余额后，这里会显示变化</div>'}</section>`;
};

VIEWS.summary = () => {
  const ym = ui.sumMonth;
  const income = db.settings.income;
  const daily = entriesIn('daily', ym);
  const bills = entriesIn('bill', ym);
  const res = entriesIn('reserve', ym);
  const isSaving = (e) => reserveKeys().has(e.category) || /存款/.test(billName(e.category));
  const fixedT = sum(bills.filter((e) => !isSaving(e)));
  const saveT = sum(bills.filter(isSaving));
  const dailyT = sum(daily);
  const used = r2(fixedT + saveT + dailyT);
  const rest = r2(income - used);
  const paidKeys = new Set(bills.map((e) => e.category));
  const unpaid = db.settings.bills.filter((b) => !paidKeys.has(b.key));
  const unpaidT = r2(unpaid.reduce((a, b) => a + (+b.amount || 0), 0));

  // 1) where the income went: one part-to-whole bar, 3 series + neutral remainder
  const base = Math.max(income, used, 1);
  const segs = [
    { k: 's1', label: '固定账单', v: fixedT, hint: '房贷、车贷、家用、水电、保险等' },
    { k: 's2', label: '存钱', v: saveT, hint: '存款 + 年度预留' },
    { k: 's3', label: '日常开销', v: dailyT, hint: `预算 ${money(dailyBudget())}` },
    { k: 'rest', label: rest >= 0 ? '还没用' : '超支', v: Math.abs(rest), hint: unpaid.length && rest >= 0 ? `其中 ${unpaid.length} 项账单还没付，约 ${money(unpaidT)}` : '' },
  ];
  const bar = segs.filter((s) => s.v > 0 && !(s.k === 'rest' && rest < 0))
    .map((s) => `<i class="seg-${s.k}" style="flex-grow:${s.v}" title="${s.label} ${money(s.v)}"></i>`).join('');
  const legend = segs.map((s) => `<div class="lg-row"><span class="sw seg-${s.k}${s.k === 'rest' && rest < 0 ? ' over' : ''}"></span>
      <span class="lg-main"><span>${s.label}</span>${s.hint ? `<small>${esc(s.hint)}</small>` : ''}</span>
      <span class="lg-v ${s.k === 'rest' && rest < 0 ? 'up' : ''}">${s.k === 'rest' && rest < 0 ? '−' : ''}${money(s.v)}<small>${income ? Math.round((s.v / income) * 100) + '%' : ''}</small></span></div>`).join('');

  // 2) daily spending by category (single series, sorted, direct labels)
  const cats = [...new Set([...db.settings.dailyCategories, ...daily.map((e) => e.category)])]
    .map((c) => ({ c, v: sum(daily.filter((e) => e.category === c)), n: daily.filter((e) => e.category === c).length }))
    .filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
  const cmax = Math.max(1, ...cats.map((x) => x.v));
  const budget = dailyBudget();
  const catHtml = cats.map((x) => `<div class="cbar">${catIcon(x.c)}<div class="cbar-main"><div class="row small"><span>${esc(x.c)} <span class="muted">${x.n} 笔</span></span><span class="num"><b>${money(x.v)}</b></span></div>
      <div class="bar thin"><i style="width:${(x.v / cmax) * 100}%"></i></div></div></div>`).join('');

  // 3) bills that differ from budget
  const diffs = db.settings.bills.map((b) => { const e = billEntry(b.key, ym); return e ? { b, e, d: r2(e.amount - b.amount) } : null; })
    .filter((x) => x && x.d !== 0).sort((a, b) => b.d - a.d);
  const diffHtml = diffs.map(({ b, e, d }) => `<div class="diff-row"><span class="diff-ic ${d > 0 ? 'up-bg' : 'down-bg'}" aria-hidden="true">${d > 0 ? '▲' : '▼'}</span>
      <span class="lg-main"><span>${esc(b.name)}</span><small>预算 ${money(b.amount)} · 实际 ${money(e.amount)}</small></span>
      <span class="lg-v ${d > 0 ? 'up' : 'down'}">${d > 0 ? '多' : '少'} ${money(Math.abs(d))}</span></div>`).join('');

  // 4) variable bills: last 6 months, bars + dashed budget line
  const months = [-5, -4, -3, -2, -1, 0].map((k) => addMonths(ym, k));
  const trend = db.settings.bills.filter((b) => b.variable).map((b) => {
    const vals = months.map((m) => { const e = billEntry(b.key, m); return e ? e.amount : null; });
    if (vals.every((v) => v == null)) return '';
    const tmax = Math.max(b.amount, ...vals.filter((v) => v != null)) * 1.15;
    const H = 72;
    const lineY = H - (b.amount / tmax) * H;
    return `<div class="trend-block"><div class="row small"><strong>${esc(b.name)}</strong><span class="muted">虚线 = 预算 ${money(b.amount)}</span></div>
      <div class="trend2" style="height:${H + 34}px">
        <div class="budget-line" style="top:${lineY + 16}px"></div>
        ${vals.map((v, i) => `<div class="tcol"><span class="tv">${v == null ? '' : Math.round(v)}</span><div class="tbar-wrap" style="height:${H}px"><i class="${v != null && v > b.amount ? 'over' : ''}" style="height:${v == null ? 0 : Math.max(3, (v / tmax) * H)}px"></i></div><span class="tm">${+months[i].slice(5)}月</span></div>`).join('')}
      </div></div>`;
  }).join('');

  const all = [...daily, ...bills, ...res];
  const methods = METHODS.map(([k]) => ({ k: METHOD_SHORT[k], v: sum(all.filter((e) => e.method === k)) })).filter((x) => x.v > 0);

  return `${monthNav('sumMonth', ym)}
  <section class="hero-card">
    <div class="hero-top"><span>${ymLabel(ym)} ${rest >= 0 ? '还剩' : '超支'}</span><span>收入 ${money(income)}</span></div>
    <div class="big ${rest < 0 ? 'neg' : ''}">${money(Math.abs(rest))}</div>
    <div class="hero-sub"><span>已花 ${money(used)}（含存钱）</span>${res.length ? `<span>预留户口用掉 ${money(sum(res))}</span>` : ''}</div>
  </section>
  <section class="card"><h2>收入分去了哪里</h2>
    <div class="stack-bar" role="img" aria-label="${segs.map((s) => s.label + ' ' + money(s.v)).join('，')}">${bar}</div>
    <div class="legend">${legend}</div>
  </section>
  <section class="card"><h2>日常开销<small>${money(dailyT)} / 预算 ${money(budget)}</small></h2>
    ${catHtml || '<div class="empty">这个月没有日常开销记录</div>'}
  </section>
  <section class="card"><h2>账单跟预算不一样的</h2>
    ${diffHtml || `<div class="empty">${bills.length ? '已付的账单都跟预算一样 👍' : '这个月还没记账单'}</div>`}
  </section>
  ${trend ? `<section class="card"><h2>会变的账单<small>最近 6 个月</small></h2>${trend}</section>` : ''}
  ${methods.length ? `<section class="card"><h2>付款方式</h2><div class="kv">${methods.map((x) => `<span>${esc(x.k)}</span><span class="v">${money(x.v)}</span>`).join('')}</div></section>` : ''}`;
};

VIEWS.settings = () => {
  const s = db.settings;
  const last = db.meta.lastExport ? new Date(db.meta.lastExport).toLocaleString('zh-CN') : '从来没有';
  const billRow = (b, i) => `<div class="edit-row" data-row="bill" data-i="${i}">
      <input class="input" name="name" value="${esc(b.name)}" placeholder="项目">
      <input class="input" name="amount" value="${b.amount}" inputmode="decimal" placeholder="金额">
      <select class="input" name="method">${METHODS.map(([k]) => `<option value="${k}" ${k === b.method ? 'selected' : ''}>${METHOD_SHORT[k]}</option>`).join('')}</select>
      <button type="button" class="x" data-action="rowDel" aria-label="删除">×</button>
      <div class="flags"><label><input type="checkbox" name="variable" ${b.variable ? 'checked' : ''}> 金额会变</label><label><input type="checkbox" name="toReserve" ${b.toReserve ? 'checked' : ''}> 转进预留户口</label></div>
    </div>`;
  const accRow = (a, i) => `<div class="edit-row acc" data-row="acc" data-i="${i}">
      <input class="input" name="name" value="${esc(a.name)}" placeholder="户口名字">
      <select class="input" name="kind"><option value="asset" ${a.kind !== 'liability' ? 'selected' : ''}>资产</option><option value="liability" ${a.kind === 'liability' ? 'selected' : ''}>欠款</option></select>
      <button type="button" class="x" data-action="rowDel" aria-label="删除">×</button></div>`;
  const resRow = (r, i) => `<div class="edit-row res" data-row="res" data-i="${i}">
      <input class="input" name="name" value="${esc(r.name)}" placeholder="项目">
      <select class="input" name="month">${['待定', ...Array.from({ length: 12 }, (_, k) => String(k + 1))].map((m) => `<option value="${m}" ${String(r.month) === m ? 'selected' : ''}>${m === '待定' ? '待定' : m + '月'}</option>`).join('')}</select>
      <input class="input" name="amount" value="${r.amount}" inputmode="decimal" placeholder="金额">
      <button type="button" class="x" data-action="rowDel" aria-label="删除">×</button></div>`;
  return `<section class="card"><h2>备份和同步</h2>
    <div class="muted small" style="margin-bottom:10px">最后导出：${esc(last)}<br>共 ${live().length} 笔记录、${liveBalances().length} 个余额记录。${db.meta.persisted ? '' : '<br>提示：把 app 加到主画面，资料会保存得更稳。'}</div>
    <div class="stack">
      <button class="btn block" data-action="export">导出 CSV（存到 Google Drive）</button>
      <label class="btn ghost block">从备份 CSV 恢复 / 合并<input type="file" data-import="csv" hidden></label>
      <label class="btn ghost block">导入设置文件（.json）<input type="file" data-import="json" hidden></label>
      <button class="btn ghost block" data-action="pasteSettings">贴上设置内容（导入不了时用）</button>
      <button class="btn ghost block" data-action="exportSettings">导出设置文件</button>
    </div></section>
  <form data-form="settings" autocomplete="off">
    <section class="card"><h2>每月到手收入</h2><div class="amount-wrap"><input class="input amount-input" name="income" inputmode="decimal" value="${s.income || ''}"></div>
      <div class="muted small" style="margin-top:8px">日常开销预算 = 收入 − 所有账单预算 = <strong>${money(dailyBudget())}</strong></div></section>
    <section class="card"><h2>每月账单</h2><div data-list="bill">${s.bills.map(billRow).join('')}</div>
      <button type="button" class="btn ghost small" data-action="rowAdd" data-kind="bill">＋ 添加账单</button></section>
    <section class="card"><h2>日常分类</h2><input class="input" name="cats" value="${esc(s.dailyCategories.join('，'))}"><div class="muted small" style="margin-top:6px">用逗号分开</div></section>
    <section class="card"><h2>户口</h2><div data-list="acc">${s.accounts.map(accRow).join('')}</div>
      <button type="button" class="btn ghost small" data-action="rowAdd" data-kind="acc">＋ 添加户口</button></section>
    <section class="card"><h2>年度预留项目</h2><div data-list="res">${s.reserveItems.map(resRow).join('')}</div>
      <button type="button" class="btn ghost small" data-action="rowAdd" data-kind="res">＋ 添加项目</button></section>
    <button class="btn block" type="submit" style="margin-bottom:12px">保存设置</button>
  </form>
  <section class="card"><h2>危险区</h2><button class="btn danger block" data-action="wipe">清除这部手机上的所有资料</button></section>
  <div class="muted small" style="text-align:center">家庭记账 · 资料只存在这部手机</div>`;
};
VIEWS._rowTemplates = {
  bill: () => ({ key: '', name: '', amount: 0, method: 'debit', variable: false, toReserve: false }),
  acc: () => ({ key: '', name: '', kind: 'asset' }),
  res: () => ({ name: '', month: '待定', amount: 0 }),
};

// ---------- sheet (bottom dialog) ----------
const sheet = $('#sheet');
let sheetHandlers = {};
function openSheet({ title, body, submit = '保存', onSubmit, danger, onDanger, noAutofocus }) {
  sheet.classList.remove('keypad-sheet');
  sheet.innerHTML = `<form class="sheet-body" data-form="sheet" autocomplete="off" tabindex="-1">
    <div class="sheet-head"><h3>${esc(title)}</h3><button type="button" class="icon-btn" data-action="sheetClose" aria-label="关闭">✕</button></div>
    ${body}
    <div class="sheet-actions">${danger ? `<button type="button" class="btn danger" data-action="sheetDanger">${esc(danger)}</button>` : ''}<button class="btn" type="submit">${esc(submit)}</button></div>
  </form>`;
  sheetHandlers = { onSubmit, onDanger };
  sheet.showModal();
  const first = sheet.querySelector('input[name="amount"]');
  if (first && !noAutofocus) setTimeout(() => first.focus(), 50);
  else sheet.querySelector('.sheet-body').focus({ preventScroll: true });
}
function closeSheet() { if (sheet.open) sheet.close(); }
sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });

function amountField(v) { return `<label class="field"><span>金额</span><div class="amount-wrap"><input class="input amount-input" name="amount" inputmode="decimal" value="${v ?? ''}" required></div></label>`; }
function commonFields(e) {
  return `<div class="two"><label class="field"><span>备注</span><input class="input" name="note" value="${esc(e.note || '')}"></label>
    <label class="field"><span>日期</span><input class="input" type="date" name="date" value="${e.date || today()}"></label></div>`;
}
function readCommon(fd) {
  const amount = parseAmount(fd.get('amount'));
  if (amount == null || amount <= 0) { toast('请输入金额'); return null; }
  const date = fd.get('date') || today();
  return { amount, date, note: String(fd.get('note') || '').trim() };
}
function upsertEntry(e) {
  const i = db.entries.findIndex((x) => x.id === e.id);
  e.updatedAt = nowIso();
  if (i >= 0) db.entries[i] = e; else { e.createdAt = e.updatedAt; db.entries.push(e); }
  save();
}
function deleteEntry(id) {
  const e = db.entries.find((x) => x.id === id);
  if (!e) return;
  e.deleted = true; e.updatedAt = nowIso();
  save();
}

function editEntry(id) {
  const e = db.entries.find((x) => x.id === id);
  if (!e) return;
  let catField = '';
  if (e.type === 'daily') {
    const cats = [...new Set([...db.settings.dailyCategories, e.category])];
    catField = `<label class="field"><span>分类</span><select class="input" name="category">${cats.map((c) => `<option ${c === e.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>`;
  } else if (e.type === 'reserve') {
    const names = [...new Set([...db.settings.reserveItems.map((r) => r.name), '其他', e.category])];
    catField = `<label class="field"><span>项目</span><select class="input" name="category">${names.map((c) => `<option ${c === e.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>`;
  }
  const title = e.type === 'bill' ? `${billName(e.category)} · ${ymLabel(e.month)}` : `修改${TYPE_NAME[e.type]}记录`;
  openSheet({
    title,
    body: amountField(e.amount) + catField + (e.type === 'ccpay' ? '' : `<label class="field"><span>怎么付</span>${methodSelect('method', e.method)}</label>`) + commonFields(e),
    danger: '删除',
    onDanger: () => { if (confirm('确定删除这笔记录？')) { deleteEntry(id); toast('已删除'); return true; } return false; },
    onSubmit: (fd) => {
      const c = readCommon(fd);
      if (!c) return false;
      const n = Object.assign({}, e, c);
      if (fd.has('category')) n.category = fd.get('category');
      if (fd.has('method')) n.method = fd.get('method');
      upsertEntry(n);
      toast('已更新');
      return true;
    },
  });
}

function openBill(key) {
  const b = billByKey(key);
  if (!b) return;
  const ym = ui.billMonth;
  const e = billEntry(key, ym);
  if (e) return editEntry(e.id);
  openSheet({
    title: `${b.name} · ${ymLabel(ym)}`,
    body: amountField(b.amount) + `<div class="muted small" style="margin:-6px 0 12px">预算 ${money(b.amount)}${b.variable ? '，这项金额会变，请填实际金额' : ''}</div>` +
      `<label class="field"><span>怎么付</span>${methodSelect('method', b.method)}</label>` + commonFields({}),
    submit: '记为已付',
    onSubmit: (fd) => {
      const c = readCommon(fd);
      if (!c) return false;
      upsertEntry({ id: uid(), type: 'bill', month: ym, category: key, method: fd.get('method'), ...c });
      toast(`${b.name} 已付 ${money(c.amount)}`);
      return true;
    },
  });
}

function payFixed() {
  const ym = ui.billMonth;
  const list = db.settings.bills.filter((b) => !b.variable && !billEntry(b.key, ym));
  if (!list.length) return;
  if (!confirm(`把这些按预算记为已付？\n\n${list.map((b) => `${b.name}  ${money(b.amount)}`).join('\n')}`)) return;
  const date = ym === thisMonth() ? today() : `${ym}-01`;
  for (const b of list) upsertEntry({ id: uid(), type: 'bill', month: ym, category: b.key, method: b.method, amount: r2(b.amount), date, note: '' });
  toast(`已记 ${list.length} 项`);
  render(true);
}

function ccPay() {
  openSheet({
    title: '记录还信用卡',
    body: amountField('') + `<div class="muted small" style="margin:-6px 0 12px">填信用卡账单的金额。这笔不算开销。</div>` + commonFields({ date: ui.billMonth === thisMonth() ? today() : `${ui.billMonth}-01` }),
    onSubmit: (fd) => {
      const c = readCommon(fd);
      if (!c) return false;
      upsertEntry({ id: uid(), type: 'ccpay', category: '还信用卡', method: '', ...c });
      toast('已记录还款');
      return true;
    },
  });
}

function reserveAdd() {
  const items = db.settings.reserveItems;
  const names = [...items.map((r) => r.name), '其他'];
  openSheet({
    title: '记一笔预留开销',
    body: `<label class="field"><span>项目</span><select class="input" name="category" data-fill-amount>${names.map((n) => `<option>${esc(n)}</option>`).join('')}</select></label>` +
      amountField(items[0] ? items[0].amount : '') + `<label class="field"><span>怎么付</span>${methodSelect('method', 'debit')}</label>` + commonFields({}),
    onSubmit: (fd) => {
      const c = readCommon(fd);
      if (!c) return false;
      upsertEntry({ id: uid(), type: 'reserve', category: fd.get('category'), method: fd.get('method'), ...c });
      toast('已记录');
      return true;
    },
  });
}

function updateBalances() {
  const accs = db.settings.accounts;
  if (!accs.length) return toast('先去“设置”添加户口');
  openSheet({
    title: '更新余额',
    body: `<div class="muted small" style="margin-bottom:12px">打开银行 app，把现在的余额填进来。信用卡填欠多少（正数）。不想更新的就留空。</div>` +
      accs.map((a) => { const b = latestBalance(a.key); return `<label class="field"><span>${esc(a.name)}${a.kind === 'liability' ? '（欠款）' : ''}${b ? ` · 上次 ${money(b.amount)}` : ''}</span><div class="amount-wrap"><input class="input" style="padding-left:52px" name="acc_${esc(a.key)}" inputmode="decimal" placeholder="${b ? b.amount : ''}"></div></label>`; }).join('') +
      `<label class="field"><span>日期</span><input class="input" type="date" name="date" value="${today()}"></label>`,
    onSubmit: (fd) => {
      const date = fd.get('date') || today();
      let n = 0;
      for (const a of accs) {
        const raw = String(fd.get('acc_' + a.key) || '').trim();
        if (!raw) continue;
        const v = parseAmount(raw);
        if (v == null) { toast(`${a.name} 的金额不对`); return false; }
        const t = nowIso();
        db.balances.push({ id: uid(), date, account: a.key, amount: v, updatedAt: t, createdAt: t });
        n++;
      }
      if (!n) { toast('没有填任何余额'); return false; }
      save();
      toast(`已更新 ${n} 个户口`);
      return true;
    },
  });
}

// ---------- settings form ----------
function slug(name, taken) {
  let base = String(name).trim() || 'item';
  let k = base, i = 2;
  while (taken.has(k)) k = `${base}-${i++}`;
  taken.add(k);
  return k;
}
function saveSettings(form) {
  const s = db.settings;
  const income = parseAmount(form.querySelector('[name="income"]').value);
  const bills = [], accounts = [], reserveItems = [];
  const billKeys = new Set(), accKeys = new Set();
  form.querySelectorAll('[data-row="bill"]').forEach((row) => {
    const name = row.querySelector('[name="name"]').value.trim();
    if (!name) return;
    const old = s.bills[+row.dataset.i];
    const key = old && old.key && !billKeys.has(old.key) ? (billKeys.add(old.key), old.key) : slug(name, billKeys);
    bills.push({ key, name, amount: parseAmount(row.querySelector('[name="amount"]').value) || 0, method: row.querySelector('[name="method"]').value, variable: row.querySelector('[name="variable"]').checked, toReserve: row.querySelector('[name="toReserve"]').checked });
  });
  form.querySelectorAll('[data-row="acc"]').forEach((row) => {
    const name = row.querySelector('[name="name"]').value.trim();
    if (!name) return;
    const old = s.accounts[+row.dataset.i];
    const key = old && old.key && !accKeys.has(old.key) ? (accKeys.add(old.key), old.key) : slug(name, accKeys);
    accounts.push({ key, name, kind: row.querySelector('[name="kind"]').value });
  });
  form.querySelectorAll('[data-row="res"]').forEach((row) => {
    const name = row.querySelector('[name="name"]').value.trim();
    if (!name) return;
    reserveItems.push({ name, month: row.querySelector('[name="month"]').value, amount: parseAmount(row.querySelector('[name="amount"]').value) || 0 });
  });
  const cats = form.querySelector('[name="cats"]').value.split(/[,，、]/).map((x) => x.trim()).filter(Boolean);
  Object.assign(s, { income: income || 0, bills, accounts, reserveItems, dailyCategories: cats.length ? cats : DEFAULT_SETTINGS.dailyCategories });
  save();
  toast('设置已保存');
  render(true);
}
function addRow(kind) {
  // append a blank DOM row so unsaved edits in other rows are kept
  const list = document.querySelector(`[data-list="${kind}"]`);
  const tmp = document.createElement('div');
  tmp.innerHTML = rowHtml(kind, VIEWS._rowTemplates[kind](), 'new');
  list.appendChild(tmp.firstElementChild);
  list.lastElementChild.querySelector('input').focus();
}
function rowHtml(kind, r, i) {
  // mirror of the row builders in VIEWS.settings
  if (kind === 'bill') return `<div class="edit-row" data-row="bill" data-i="${i}"><input class="input" name="name" placeholder="项目"><input class="input" name="amount" inputmode="decimal" placeholder="金额"><select class="input" name="method">${METHODS.map(([k]) => `<option value="${k}" ${k === r.method ? 'selected' : ''}>${METHOD_SHORT[k]}</option>`).join('')}</select><button type="button" class="x" data-action="rowDel" aria-label="删除">×</button><div class="flags"><label><input type="checkbox" name="variable"> 金额会变</label><label><input type="checkbox" name="toReserve"> 转进预留户口</label></div></div>`;
  if (kind === 'acc') return `<div class="edit-row acc" data-row="acc" data-i="${i}"><input class="input" name="name" placeholder="户口名字"><select class="input" name="kind"><option value="asset">资产</option><option value="liability">欠款</option></select><button type="button" class="x" data-action="rowDel" aria-label="删除">×</button></div>`;
  return `<div class="edit-row res" data-row="res" data-i="${i}"><input class="input" name="name" placeholder="项目"><select class="input" name="month">${['待定', ...Array.from({ length: 12 }, (_, k) => String(k + 1))].map((m) => `<option value="${m}">${m === '待定' ? '待定' : m + '月'}</option>`).join('')}</select><input class="input" name="amount" inputmode="decimal" placeholder="金额"><button type="button" class="x" data-action="rowDel" aria-label="删除">×</button></div>`;
}

// ---------- CSV ----------
const CSV_COLS = ['record', 'id', 'type', 'date', 'month', 'category', 'amount', 'method', 'note', 'account', 'created_at', 'updated_at', 'deleted'];
function csvCell(v) { return '"' + String(v ?? '').replace(/"/g, '""') + '"'; }
function toCsv() {
  const lines = [CSV_COLS.join(',')];
  for (const e of db.entries) {
    lines.push([ 'entry', e.id, e.type, e.date, e.type === 'bill' ? e.month : ymOf(e.date), e.category, e.amount, e.method, e.note, '', e.createdAt, e.updatedAt, e.deleted ? 1 : 0 ].map(csvCell).join(','));
  }
  for (const b of db.balances) {
    lines.push([ 'balance', b.id, '', b.date, ymOf(b.date), '', b.amount, '', '', b.account, b.createdAt, b.updatedAt, b.deleted ? 1 : 0 ].map(csvCell).join(','));
  }
  return '﻿' + lines.join('\r\n') + '\r\n';
}
function parseCsv(text) {
  text = text.replace(/^﻿/, '');
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i] ?? ''])));
}
function mergeCsv(text) {
  const rows = parseCsv(text);
  let added = 0, updated = 0;
  for (const r of rows) {
    if (!r.id) continue;
    const isEntry = r.record === 'entry';
    const list = isEntry ? db.entries : db.balances;
    const obj = isEntry
      ? { id: r.id, type: r.type, date: r.date, category: r.category, amount: r2(r.amount), method: r.method, note: r.note, createdAt: r.created_at, updatedAt: r.updated_at, ...(r.type === 'bill' ? { month: r.month } : {}) }
      : { id: r.id, date: r.date, account: r.account, amount: r2(r.amount), createdAt: r.created_at, updatedAt: r.updated_at };
    if (r.deleted === '1') obj.deleted = true;
    const i = list.findIndex((x) => x.id === r.id);
    if (i < 0) { list.push(obj); added++; }
    else if ((r.updated_at || '') > (list[i].updatedAt || '')) { list[i] = obj; updated++; }
  }
  save();
  return { added, updated, total: rows.length };
}

function stamp() { const d = new Date(); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`; }
async function shareOrDownload(name, text, mime) {
  const blob = new Blob([text], { type: mime });
  const file = new File([blob], name, { type: mime });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return true; }
    catch (e) { if (e.name === 'AbortError') return false; console.warn('share failed, falling back', e); }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return true;
}
async function doExport() {
  const ok = await shareOrDownload(`记账备份-${stamp()}.csv`, toCsv(), 'text/csv');
  if (ok) { db.meta.lastExport = nowIso(); save(); toast('已导出'); render(true); }
}
async function exportSettings() {
  await shareOrDownload(`记账设置-${stamp()}.json`, JSON.stringify({ app: 'family-ledger', settings: db.settings }, null, 2), 'application/json');
}
function applySettingsText(text) {
  let obj;
  try { obj = JSON.parse(String(text).replace(/^﻿/, '').trim()); }
  catch (e) { throw new Error('内容不是正确的设置格式（JSON）。请确认整个文件都复制了。'); }
  const s = obj.settings || obj;
  if (!Array.isArray(s.bills)) throw new Error('这不是设置文件（找不到账单项目）');
  if (!confirm(`用这个设置替换现在的？（记录不会被删除）\n\n收入 ${money(s.income || 0)}，${s.bills.length} 项账单，${(s.accounts || []).length} 个户口`)) return false;
  db.settings = normalize({ settings: s }).settings;
  save(); toast('设置已导入'); render();
  return true;
}
function pasteSettings() {
  openSheet({
    title: '贴上设置内容',
    body: `<div class="muted small" style="margin-bottom:10px">在 Google Drive 打开 我的设置.json → 全选 → 复制，再贴在下面。</div>
      <textarea class="input" name="json" rows="8" style="font-family:monospace;font-size:13px" placeholder='{ "settings": ... }'></textarea>`,
    submit: '导入',
    onSubmit: (fd) => {
      try { return applySettingsText(fd.get('json')) !== false; }
      catch (e) { alert(e.message); return false; }
    },
  });
}
async function handleImport(input) {
  const f = input.files && input.files[0];
  if (!f) return;
  input.value = '';
  try {
    const text = await f.text();
    if (input.dataset.import === 'json') {
      applySettingsText(text);
    } else {
      const r = mergeCsv(text);
      toast(`新增 ${r.added} 笔，更新 ${r.updated} 笔`); render();
    }
  } catch (e) { console.error(e); alert('导入失败：' + e.message); }
}

// ---------- toast ----------
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

// ---------- events ----------
const ACTIONS = {
  tab: (el) => { ui.tab = el.dataset.tab; render(); },
  edit: (el) => { const e = db.entries.find((x) => x.id === el.dataset.id); if (e && e.type === 'daily') openAdd(e.id); else editEntry(el.dataset.id); },
  add: () => openAdd(),
  key: (el) => keyPress(el.dataset.key),
  bill: (el) => openBill(el.dataset.key),
  payFixed,
  ccpay: ccPay,
  reserveAdd,
  balances: updateBalances,
  month: (el) => { ui[el.dataset.which] = addMonths(ui[el.dataset.which], +el.dataset.step); render(true); },
  export: doExport,
  exportSettings,
  pasteSettings,
  rowAdd: (el) => addRow(el.dataset.kind),
  rowDel: (el) => el.closest('.edit-row').remove(),
  wipe: () => {
    if (prompt('这会删除这部手机上的所有记录和设置，不能恢复。确定的话请输入：删除') !== '删除') return;
    localStorage.removeItem(KEY); db = load(); toast('已清除'); render();
  },
  sheetClose: closeSheet,
  sheetDanger: () => { if (sheetHandlers.onDanger && sheetHandlers.onDanger() !== false) { closeSheet(); render(true); } },
};
document.addEventListener('click', (ev) => {
  const chip = ev.target.closest('[data-chip]');
  if (chip) {
    const group = chip.dataset.chip;
    chip.parentElement.querySelectorAll(`[data-chip="${group}"]`).forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
    if (group === 'cat') ui.cat = chip.dataset.value;
    if (group === 'method') { ui.method = chip.dataset.value; db.meta.lastMethod = ui.method; }
    return;
  }
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const fn = ACTIONS[el.dataset.action];
  if (fn) { ev.preventDefault(); fn(el, ev); }
});
document.addEventListener('submit', (ev) => {
  const form = ev.target;
  const kind = form.dataset.form;
  if (!kind) return;
  ev.preventDefault();
  if (kind === 'daily') {
    const fd = new FormData(form);
    const c = readCommon(fd);
    if (!c) return;
    upsertEntry({ id: uid(), type: 'daily', category: ui.cat, method: ui.method, ...c });
    toast(`已记 ${money(c.amount)} ${ui.cat}`);
    render();
  } else if (kind === 'settings') {
    saveSettings(form);
  } else if (kind === 'sheet') {
    const ok = sheetHandlers.onSubmit ? sheetHandlers.onSubmit(new FormData(form), form) : true;
    if (ok !== false) { closeSheet(); render(true); }
  }
});
document.addEventListener('change', (ev) => {
  const t = ev.target;
  if (t.matches('input[type="file"][data-import]')) handleImport(t);
  if (t.matches('select[data-fill-amount]')) {
    const it = db.settings.reserveItems.find((r) => r.name === t.value);
    const amt = t.form.querySelector('[name="amount"]');
    if (amt) amt.value = it ? it.amount : '';
  }
});

// ---------- boot ----------
render();
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('sw', e));
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
}
window.ledgerDebug = { get db() { return db; }, ui, render, mergeCsv, toCsv, parseCsv, projectedLeft, reserveBalance, netWorth, ccSpending, dailyBudget };
