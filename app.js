'use strict';

// ---------- constants ----------
const KEY = 'ledger.v1';
const METHODS = [['cash', '现金'], ['debit', 'Debit Card'], ['tng', "Touch 'n Go"], ['cc', '信用卡']];
const METHOD_NAME = Object.fromEntries(METHODS);
const METHOD_SHORT = { cash: '现金', debit: 'Debit', tng: 'TNG / 电子钱包', cc: '信用卡' };
const TYPE_NAME = { daily: '日常', bill: '账单', reserve: '预留', ccpay: '还信用卡', debtpay: '还欠款', transfer: '转账', income: '收入' };
const INCOME_CATS = ['薪水', '花红', '其他收入'];
// Types that are real spending. ccpay / debtpay / transfer only move money around.
const SPEND_TYPES = new Set(['daily', 'bill', 'reserve']);
const DEFAULT_SETTINGS = {
  income: 0,
  dailyCategories: ['外食', '饮料零食', '买菜杂货', '车子交通', '孩子', '日用品', '个人护理', '娱乐', '其他'],
  bills: [],          // {key, name, amount, account, method, variable, toReserve}
  reserveItems: [],   // {name, month ('1'..'12' | '待定'), amount}
  cycleDay: 1,        // day of the month a budget month starts on (pay day)
  dailyBudget: null,  // null = income minus bills
  plans: [],          // older plans, see planOf()
  salaryAccount: '',  // account key the salary lands in ('' = first bank account)
  reserveAccount: '', // account key of the annual-reserve account ('' = name contains 预留)
  accounts: [         // {key, name, kind: 'asset' | 'liability', method: 'debit' (bank) | 'cash' | 'tng'; liabilities are credit cards}
    { key: 'cash', name: '现金', kind: 'asset', method: 'cash' },
    { key: 'tng', name: "Touch 'n Go", kind: 'asset', method: 'tng' },
  ],
  debts: [],          // {key, name, amount, due ('YYYY-MM' | '')}
  exportReminderDays: 7,
};

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const r2 = (n) => Math.round((+n || 0) * 100) / 100;
const sum = (arr) => r2(arr.reduce((a, e) => a + (+e.amount || 0), 0));
function today() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
// A "month" starts on settings.cycleDay (pay day). Days 1–15 name the month they start in;
// days 16–31 name the month they end in: with 29, 2026-11-29 .. 2026-12-28 is December 2026.
// When a month is too short to have that day, the cycle starts on the next 1st.
const cycleDay = () => db.settings.cycleDay;
const daysIn = (ym) => new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0).getDate();
function ymOf(s) {
  s = String(s);
  const ym = s.slice(0, 7), day = +s.slice(8, 10), c = cycleDay();
  if (c <= 15) return day < c ? addMonths(ym, -1) : ym;
  return day >= c ? addMonths(ym, 1) : ym;
}
function addMonths(ym, k) {
  let [y, m] = ym.split('-').map(Number);
  m += k;
  while (m > 12) { m -= 12; y++; }
  while (m < 1) { m += 12; y--; }
  return `${y}-${pad(m)}`;
}
function cycleStart(ym) {
  const c = cycleDay();
  if (c <= 15) return `${ym}-${pad(c)}`;
  const p = addMonths(ym, -1);
  return c > daysIn(p) ? `${ym}-01` : `${p}-${pad(c)}`;
}
const cycleEnd = (ym) => addDays(cycleStart(addMonths(ym, 1)), -1);
// "11/29 – 12/28" for a budget month.
const cycleRange = (ym) => `${dLabel(cycleStart(ym))} – ${dLabel(cycleEnd(ym))}`;
// Default date when recording into a month: today, or a day inside that month.
const dateInMonth = (ym) => (ym === thisMonth() ? today() : cycleDay() <= 15 ? cycleStart(ym) : `${ym}-01`);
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
  const had = d.settings || {};
  d.settings = Object.assign(structuredClone(DEFAULT_SETTINGS), had);
  // settings saved before the start day could be changed always used the 29th
  if (had.cycleDay === undefined && (had.income > 0 || (had.bills || []).length)) d.settings.cycleDay = 29;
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

// ---------- one-time cleanup (Dec 2026) ----------
// Removes entries that were recorded twice (once as a bill, once as a daily expense),
// moves some entries to the new categories, and fixes one bill's account.
// Every fix checks the record is still in its old state, so it is safe to run again
// (e.g. after restoring an old backup CSV).
const CLEANUP_2612 = {
  duplicates: [
    'd85facf6-9639-4419-877b-7de877f427ef',
    '803d0c85-9da1-4429-a282-f6ac1633a3cd',
    'de8cb69f-1a91-4cb0-bdc9-08b28d5a6838',
    '2d59cd42-e038-4fa2-b541-ea60010d5ef7',
    '5ad2dd93-4cf7-4015-91e3-7f6a74d5d0d1',
  ],
  recat: {
    '4ea56270-c600-4eac-b200-ea14dee1c70c': ['外食', '买菜杂货'],
    '62362fa6-db5a-47fe-b6f3-15a660a96f1e': ['其他', '买菜杂货'],
    'c001905b-6cad-4e74-b7d4-2aa405f10582': ['其他', '车子交通'],
    '2572bd81-e135-4939-a12e-1780fca89197': ['其他', '车子交通'],
    'ce31cc28-d005-4b64-8f7a-fa3d87fe092c': ['其他', '车子交通'],
    '9a5ddec1-7b72-4933-9071-aa371508ed19': ['其他', '车子交通'],
    '63c2b344-42af-4b68-bf5f-655d7fa968b6': ['其他', '个人护理'],
    '58017898-3220-4c2f-bf00-88ac3203c6a7': ['外食', '饮料零食'],
    'e0eaab70-4f05-4acd-a843-8f6af99d766b': ['外食', '饮料零食'],
    '23a995bf-d078-4367-a6d4-a9d9e8dc466e': ['外食', '饮料零食'],
  },
  // bill entries paid from the salary account although the bill is set to another account
  billAccount: ['93b41733-2e2f-4472-b7f4-800417cc27a3'],
};
const OLD_DEFAULT_CATS = ['外食', '饮料零食', '孩子', '日用品', '娱乐', '其他'];
function cleanupSettings() {
  const s = db.settings;
  if (s.dailyCategories.join() === OLD_DEFAULT_CATS.join()) s.dailyCategories = [...DEFAULT_SETTINGS.dailyCategories];
}
function runCleanup() {
  let n = 0;
  const t = nowIso();
  const touch = (x) => { x.updatedAt = t; n++; };
  for (const e of db.entries) {
    if (CLEANUP_2612.duplicates.includes(e.id) && !e.deleted && e.type === 'daily') { e.deleted = true; touch(e); }
    const rc = CLEANUP_2612.recat[e.id];
    if (rc && e.category === rc[0]) { e.category = rc[1]; touch(e); }
    if (CLEANUP_2612.billAccount.includes(e.id) && e.type === 'bill') {
      const b = billByKey(e.category);
      const to = b && b.account && accByKey(b.account) ? b.account : '';
      if (to && e.account === salaryAcc() && to !== e.account) { e.account = to; e.method = accMethod(accByKey(to)); touch(e); }
    }
  }
  if (!db.meta.cleanup2612) { cleanupSettings(); db.meta.cleanup2612 = true; n++; }
  if (n) save();
  return n;
}

// ---------- queries ----------
const live = () => db.entries.filter((e) => !e.deleted);
const entryMonth = (e) => (e.type === 'bill' ? e.month : ymOf(e.date));
const entriesIn = (type, ym) => live().filter((e) => e.type === type && entryMonth(e) === ym);
const byDateDesc = (a, b) => (b.date + (b.createdAt || '')).localeCompare(a.date + (a.createdAt || ''));
const billByKey = (k) => db.settings.bills.find((b) => b.key === k);
const billName = (k) => (billByKey(k) || {}).name || k;
// The plan (income, daily budget, bills) that applied in a month. Changing the plan first stores
// the old one in settings.plans as {until: last month it applied to, ...}, so past months keep theirs.
function planOf(ym) {
  const old = db.settings.plans.filter((p) => p.until >= ym).sort((a, b) => a.until.localeCompare(b.until))[0];
  return old || { income: db.settings.income, daily: db.settings.dailyBudget, bills: db.settings.bills };
}
function freezePast() {
  const s = db.settings, until = addMonths(thisMonth(), -1);
  if (!isSetUp() || s.plans.some((p) => p.until >= until)) return;
  s.plans.push({ until, income: s.income, daily: s.dailyBudget, bills: structuredClone(s.bills) });
}
// Old entries only stored a payment method. Write down the account they belong to now,
// so that changing accounts later can't move them to another one.
function stampAccounts() {
  if (!isSetUp()) return;
  for (const e of db.entries) {
    if (!e.account) { const a = entryAccount(e); if (a) e.account = a; }
    if (!e.to && e.type === 'ccpay' && ccTarget(e)) e.to = ccTarget(e);
    if (!e.to && e.type === 'bill' && isReserveBill(e) && reserveAcc()) e.to = reserveAcc();
  }
}
// Every settings change goes through here.
function change(fn) { freezePast(); stampAccounts(); fn(db.settings); save(); }

const billsIn = (ym) => planOf(ym || thisMonth()).bills.filter((b) => !b.off);
const billsBudget = (ym) => r2(billsIn(ym).reduce((a, b) => a + (+b.amount || 0), 0));
const autoBudget = (ym) => r2(planOf(ym || thisMonth()).income - billsBudget(ym));
const dailyBudget = (ym) => planOf(ym || thisMonth()).daily ?? autoBudget(ym);
const billEntry = (key, ym) => live().find((e) => e.type === 'bill' && e.category === key && e.month === ym);
const isReserveBill = (e) => !!(planOf(e.month).bills.find((b) => b.key === e.category) || billByKey(e.category) || {}).toReserve;
function reserveBalance() {
  const inflow = sum(live().filter((e) => e.type === 'bill' && isReserveBill(e)));
  const out = sum(live().filter((e) => e.type === 'reserve'));
  return r2(inflow - out);
}
function billsOutflow(ym) {
  // actual for paid items + budget for unpaid ones
  const paid = entriesIn('bill', ym);
  const paidKeys = new Set(paid.map((e) => e.category));
  const unpaid = billsIn(ym).filter((b) => !paidKeys.has(b.key));
  return r2(sum(paid) + unpaid.reduce((a, b) => a + (+b.amount || 0), 0));
}
const projectedLeft = (ym) => r2(planOf(ym).income - billsOutflow(ym) - sum(entriesIn('daily', ym)));
function ccSpending(ym) {
  return sum(live().filter((e) => e.method === 'cc' && SPEND_TYPES.has(e.type) && ymOf(e.date) === ym));
}
const liveBalances = () => db.balances.filter((b) => !b.deleted);
function latestBalance(acc, asOf) {
  const list = liveBalances().filter((b) => b.account === acc && (!asOf || b.date <= asOf)).sort((a, b) => (b.date + b.updatedAt).localeCompare(a.date + a.updatedAt));
  return list[0] || null;
}
const accByKey = (k) => db.settings.accounts.find((a) => a.key === k);
const accName = (k) => (accByKey(k) || {}).name || k;
// What kind of payment an account is: 'debit' (bank), 'cash', 'tng', or 'cc' (credit card = liability).
function accMethod(a) {
  if (!a) return '';
  if (a.kind === 'liability') return 'cc';
  if (a.method === 'cash' || a.method === 'tng') return a.method;
  if (!a.method && (a.key === 'cash' || a.key === 'tng')) return a.key;
  return 'debit';
}
// Accounts with off: true are stopped: kept for their history and balance, but not offered any more.
const activeAccs = () => db.settings.accounts.filter((a) => !a.off);
const activeAcc = (k) => activeAccs().find((a) => a.key === k);
const assetAccs = () => activeAccs().filter((a) => a.kind !== 'liability');
const firstAccOf = (m) => activeAccs().find((a) => accMethod(a) === m);
const defaultBank = () => (firstAccOf('debit') || assetAccs()[0] || {}).key || '';
const accForMethod = (m) => (!m || m === 'debit' ? defaultBank() : (firstAccOf(m) || {}).key || defaultBank());
const salaryAcc = () => (activeAcc(db.settings.salaryAccount) ? db.settings.salaryAccount : defaultBank());
const reserveAcc = () => (activeAcc(db.settings.reserveAccount) ? db.settings.reserveAccount : (activeAccs().find((a) => /预留/.test(a.name)) || {}).key || '');
const ccTarget = (e) => (e.to ? e.to : (firstAccOf('cc') || {}).key || '');
const billAccount = (b) => (b && activeAcc(b.account) ? b.account : accForMethod(b && b.method));
// Which account an entry moved money out of (or into, for income).
// Older entries only stored a payment method, so map that to an account.
function entryAccount(e) {
  if (e.account) return e.account;
  if (e.type === 'transfer') return '';
  if (e.type === 'income') return salaryAcc();
  if (e.type === 'ccpay') return defaultBank();
  return accForMethod(e.method);
}
function accShort(key) {
  const a = accByKey(key);
  if (!a) return '';
  if (/touch\s*.?n.?\s*go/i.test(a.name)) return 'TNG';
  return a.name.replace(/[（(].*?[)）]/g, '').trim() || a.name;
}
// How much this entry changes an account's balance. Credit-card balances are what you owe (positive).
function entryDelta(e, key) {
  const amt = +e.amount || 0;
  if (e.type === 'transfer') return (e.to === key ? amt : 0) - (e.account === key ? amt : 0);
  const src = entryAccount(e);
  if (e.type === 'income') return src === key ? amt : 0;
  if (e.type === 'ccpay') return (src === key ? -amt : 0) + (ccTarget(e) === key ? -amt : 0);
  let d = 0;
  if (src === key) d += accMethod(accByKey(key)) === 'cc' ? amt : -amt;
  // the monthly "annual reserve" bill moves money into the reserve account
  if (e.type === 'bill' && (e.to || reserveAcc()) === key && isReserveBill(e)) d += amt;
  return d;
}
// Latest snapshot, plus everything recorded after it.
function estimateBalance(a, asOf) {
  const snap = latestBalance(a.key, asOf);
  if (!snap) return null;
  let v = snap.amount, n = 0;
  const snapAt = snap.createdAt || snap.updatedAt || '';
  for (const e of live()) {
    if (asOf && e.date > asOf) continue;
    if (!(e.date > snap.date || (e.date === snap.date && (e.createdAt || '') > snapAt))) continue;
    const d = entryDelta(e, a.key);
    if (d) { v += d; n++; }
  }
  return { amount: r2(v), date: snap.date, n };
}
// After recording on an account that has no starting balance yet, ask for one (once per session).
const askedStart = new Set();
function maybeAskStart(keys) {
  const key = [].concat(keys).find((k) => k && accByKey(k) && !askedStart.has(k) && !latestBalance(k));
  if (!key) return;
  askedStart.add(key);
  const a = accByKey(key);
  const owe = a.kind === 'liability';
  setTimeout(() => openSheet({
    title: `${a.name} 的起始余额`,
    body: `<div class="muted small" style="margin-bottom:12px">这个户口还没有起点，所以余额还不会自动加减。打开${accMethod(a) === 'cash' ? '钱包数一数' : '银行 app'}，填<strong>现在</strong>的${owe ? '欠款（正数）' : '余额'}（刚才那笔已经算在里面了）。之后记账就会自动加减。</div>${amountField('')}`,
    submit: '保存起始余额',
    onSubmit: (fd) => {
      const v = parseAmount(fd.get('amount'));
      if (v == null) { toast('请输入金额'); return false; }
      const t = nowIso();
      db.balances.push({ id: uid(), date: today(), account: key, amount: v, createdAt: t, updatedAt: t });
      save();
      toast(`${a.name} 已设好，之后会自动加减`);
      return true;
    },
  }), 350);
}
const debts = () => db.settings.debts.filter((d) => !d.off);
const debtPays = (key, asOf) => live().filter((e) => e.type === 'debtpay' && e.category === key && (!asOf || e.date <= asOf));
const debtLeft = (d, asOf) => r2(d.amount - sum(debtPays(d.key, asOf)));
const debtsLeft = (asOf) => r2(debts().reduce((a, d) => a + Math.max(0, debtLeft(d, asOf)), 0));
function netWorth(asOf) {
  let total = 0, any = false;
  for (const a of db.settings.accounts) {
    const b = estimateBalance(a, asOf);
    if (!b) continue;
    any = true;
    total += a.kind === 'liability' ? -b.amount : b.amount;
  }
  return any ? r2(total - debtsLeft(asOf)) : null;
}
function daysSinceExport() {
  if (!db.meta.lastExport) return Infinity;
  return (Date.now() - new Date(db.meta.lastExport).getTime()) / 86400000;
}
const isSetUp = () => db.settings.income > 0 || db.settings.bills.length > 0 || db.settings.dailyBudget != null;

// ---------- ui state ----------
const thisMonth = () => ymOf(today());
const ui = {
  tab: 'daily',
  cat: null,
  account: db.meta.lastAccount || '',
  homeMonth: null, // null = the current budget month, so it rolls over by itself
  query: '',
  billMonth: thisMonth(),
  sumMonth: thisMonth(),
};

// ---------- rendering ----------
const TITLES = { daily: 'Sparefish', bills: '每月账单', reserve: '年度预留', accounts: '户口余额', summary: '总结', settings: '设置', search: '搜索', cats: '日常分类', setup: 'Sparefish' };
function render(keepScroll) {
  document.body.classList.toggle('in-setup', ui.tab === 'setup');
  const navTab = ui.tab === 'reserve' ? 'accounts' : ui.tab; // 年度预留 lives under 户口
  document.querySelectorAll('.tabs [data-tab]').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === navTab ? 'page' : 'false'));
  $('#title').innerHTML = ui.tab === 'daily' || ui.tab === 'setup' ? `<span class="brand"><span class="brand-ic">${FISH}</span>${TITLES.daily}</span>` : esc(TITLES[ui.tab]);
  const view = $('#view');
  const top = view.scrollTop;
  view.innerHTML = VIEWS[ui.tab]();
  if (ui.tab === 'search') runSearch();
  view.scrollTop = keepScroll ? top : 0;
}

function setupBanner() {
  if (isSetUp()) return '';
  return `<div class="banner info"><span>还没有设置收入、账单和预算，大概 2 分钟。</span><button data-action="setupStart">开始设置</button></div>`;
}
// Asked once: the automatic budget (income minus bills) is often not a useful target.
function budgetCard() {
  if (!isSetUp() || db.meta.budgetAsked || db.settings.dailyBudget != null) return '';
  return `<section class="card ask-card"><strong>日常预算可以自己定了</strong><span class="muted small">现在是收入减账单，自动算出来的 ${money(autoBudget())}。</span><div class="row"><button class="btn ghost small" data-action="budgetKeep">继续自动算</button><button class="btn small" data-action="planDaily">自己定预算</button></div></section>`;
}
// Some phones never report that sharing finished, so an export stays "pending" until it is confirmed.
function pendingExportBanner() {
  if (!db.meta.exportPending) return '';
  return `<div class="banner info"><span>刚才导出的备份，存好了吗？</span><button data-action="exportSaved">存好了</button><button data-action="export">重新导出</button></div>`;
}
function markExported() {
  db.meta.lastExport = db.meta.exportPending || nowIso();
  delete db.meta.exportPending;
  save(); toast('备份已记录'); render(true);
}
function exportBanner() {
  if (!db.entries.length && !db.balances.length) return '';
  if (db.meta.exportPending) return pendingExportBanner();
  // a new user gets three days before the first reminder
  const first = [...db.entries, ...db.balances].map((e) => e.createdAt || '').sort()[0];
  if (!db.meta.lastExport && first && Date.now() - new Date(first).getTime() < 3 * 86400000) return '';
  const d = daysSinceExport();
  if (d < db.settings.exportReminderDays) return '';
  const msg = d === Infinity ? '资料还没备份过。' : `已经 ${Math.floor(d)} 天没备份了。`;
  return `<div class="banner ${d >= 14 ? 'warn' : 'info'}"><span>${msg}资料只存在这部手机里。</span><button data-action="export">导出</button></div>`;
}
// Accounts in picker order: cash, TNG, banks, then credit cards.
const PICK_ORDER = { cash: 0, tng: 1, debit: 2, cc: 3 };
const pickAccs = (assetsOnly) => activeAccs().filter((a) => !assetsOnly || a.kind !== 'liability')
  .map((a, i) => ({ a, i })).sort((x, y) => PICK_ORDER[accMethod(x.a)] - PICK_ORDER[accMethod(y.a)] || x.i - y.i).map((x) => x.a);
function accountSelect(name, current, assetsOnly) {
  const accs = pickAccs(assetsOnly);
  if (current && !accs.some((a) => a.key === current)) accs.push(accByKey(current) || { key: current, name: current }); // a stopped account on an old record
  return `<select class="input" name="${name}">${accs.map((a) => `<option value="${esc(a.key)}" ${a.key === current ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select>`;
}
// One scrolling row, most used accounts first.
function accountChips(current) {
  const used = {};
  for (const e of live()) if (e.type === 'daily') { const k = entryAccount(e); used[k] = (used[k] || 0) + 1; }
  const accs = pickAccs().sort((a, b) => (used[b.key] || 0) - (used[a.key] || 0));
  if (current && !accs.some((a) => a.key === current)) accs.unshift(accByKey(current) || { key: current, name: current });
  return `<div class="acc-row" role="group" aria-label="从哪个户口付">${accs.map((a) => `<button type="button" class="chip" data-chip="acc" data-value="${esc(a.key)}" aria-pressed="${a.key === current}">${esc(accShort(a.key) || a.name)}</button>`).join('')}</div>`;
}
// Scrolls only the row itself, so the sheet doesn't jump.
function showPickedAccount() {
  const on = sheet.querySelector('.acc-row [aria-pressed="true"]');
  if (on) { const row = on.parentElement; row.scrollLeft = on.offsetLeft - row.offsetLeft - (row.clientWidth - on.offsetWidth) / 2; }
}
function entryRow(e, opts = {}) {
  const title = opts.title || (e.type === 'bill' ? billName(e.category) : e.category || TYPE_NAME[e.type]);
  const sub = [dLabel(e.date), e.note].filter(Boolean).map(esc).join(' · ');
  const acc = entryAccount(e);
  const badge = acc ? `<span class="badge ${accMethod(accByKey(acc)) === 'cc' ? 'cc' : ''}">${esc(accShort(acc))}</span>` : '';
  return `<li><button class="item" data-action="edit" data-id="${e.id}">
    <span class="main"><span class="t">${esc(title)}${badge}</span><span class="s">${sub}</span></span>
    <span class="amount">${money(e.amount)}</span></button></li>`;
}
function monthNav(which, ym, atEnd) {
  return `<div class="month-nav"><button data-action="month" data-which="${which}" data-step="-1" aria-label="上个月">‹</button><strong>${ymLabel(ym)}<small class="muted" style="display:block;font-weight:400">${cycleRange(ym)}</small></strong><button data-action="month" data-which="${which}" data-step="1" aria-label="下个月" ${atEnd ? 'disabled' : ''}>›</button></div>`;
}

const VIEWS = {};

// One line in a list of mixed records. withDate adds the date, for lists that aren't grouped by day.
function flowRow(e, withDate) {
  const d = withDate ? dLabel(e.date) : '';
  const acc = esc(accShort(entryAccount(e)));
  const name = e.type === 'bill' ? billName(e.category) : e.category || TYPE_NAME[e.type];
  const sub = (...p) => [d, ...p].filter(Boolean).join(' · ');
  const btn = (icon, t, s, amount) => `<li><button class="item" data-action="edit" data-id="${e.id}">${icon}
      <span class="main"><span class="t">${t}</span><span class="s">${s}</span></span>${amount}</button></li>`;
  const ic = (tint, glyph) => `<span class="cat-ic ${tint}" aria-hidden="true">${glyph}</span>`;
  const moved = `<span class="amount muted">${money(e.amount)}<small>不算开销</small></span>`;
  if (e.type === 'transfer') return btn(ic('t7', icon('swap')), esc(e.note || '转账'), sub(`${esc(accName(e.account))} → ${esc(accName(e.to))}`), moved);
  if (e.type === 'ccpay' || e.type === 'debtpay') return btn(ic('t7', icon('swap')), esc(e.note || TYPE_NAME[e.type]), sub(e.note ? TYPE_NAME[e.type] : '', acc), moved);
  if (e.type === 'income') return btn(ic('t4', icon('coin')), esc(e.note || e.category), sub(e.note ? esc(e.category) : '', `进 ${acc}`), `<span class="amount down">+${money(e.amount)}<small>收入</small></span>`);
  const plain = `<span class="amount">${money(e.amount)}</span>`;
  if (e.type === 'bill') return btn(ic('t3', icon('bill')), esc(name), sub('账单', esc(e.note), acc), plain);
  return btn(catIcon(e.category), esc(e.note || name), sub(e.note ? esc(name) : '', acc), plain);
}
function addDays(s, n) {
  const d = new Date(s + 'T12:00'); d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
// Reminder after two days without a daily expense; the button starts on the first missing day.
function gapBanner() {
  const last = live().filter((e) => e.type === 'daily' && e.date <= today()).map((e) => e.date).sort().pop();
  if (!last) return '';
  const days = Math.round((new Date(today() + 'T12:00') - new Date(last + 'T12:00')) / 86400000);
  if (days < 2) return '';
  return `<div class="banner ${days >= 5 ? 'warn' : 'info'}"><span>已经 ${days} 天没记了，最后一笔是 ${dLabel(last)}。</span><button data-action="add" data-date="${addDays(last, 1)}">补记</button></div>`;
}
// Balances at a glance on the home screen: what the cards owe first, then salary bank, TNG and cash.
function balanceStrip() {
  const accs = activeAccs();
  const pick = [...accs.filter((a) => a.kind === 'liability'), accByKey(salaryAcc()), firstAccOf('tng'), firstAccOf('cash')];
  const cells = [...new Set(pick.filter(Boolean))].map((a) => ({ a, b: estimateBalance(a) })).filter((x) => x.b).slice(0, 4);
  if (!cells.length) return '';
  return `<button class="bal-strip" data-action="tab" data-tab="accounts" aria-label="看户口余额">${cells.map(({ a, b }) => {
    const owe = a.kind === 'liability';
    return `<span><small>${esc(accShort(a.key))}${owe ? ' 欠' : ''}</small><b class="${(owe && b.amount > 0) || b.amount < 0 ? 'up' : ''}">${Math.round(b.amount).toLocaleString('en-MY')}</b></span>`;
  }).join('')}</button>`;
}

// Line icons on a 24 × 24 grid, drawn with the current text colour.
const ICONS = {
  bowl: '<path d="M3 11h18a9 9 0 0 1-5.500 8.300V21h-7v-1.700A9 9 0 0 1 3 11zM9 7.500c0-2 1.500-2 1.500-4M14 7.500c0-2 1.500-2 1.500-4"/>',
  cup: '<path d="M6 8h12l-1.500 13h-9zM5 8h14M12 8l2-5h3M7 13h10"/>',
  bag: '<path d="M4.500 8h15L18 20.500H6zM8.500 11V7a3.500 3.500 0 0 1 7 0v4"/>',
  car: '<path d="M3.500 17v-5l2.200-5.500h12.600l2.200 5.500v5zM3.500 12h17M6.500 17v2.500M17.500 17v2.500M7 14.500h.01M17 14.500h.01"/>',
  child: '<circle cx="12" cy="12" r="8.500"/><path d="M9 11h.01M15 11h.01M9 15c1.800 1.600 4.200 1.600 6 0M12 3.500c0 2-1.500 2.500-2.500 2"/>',
  bottle: '<path d="M7 10h10v11H7zM9.500 10V7h5v3M12 7V4h4M7 15h10"/>',
  scissors: '<circle cx="6" cy="6.500" r="2.800"/><circle cx="6" cy="17.500" r="2.800"/><path d="M8.400 8 20 17M8.400 16 20 7"/>',
  ticket: '<path d="M3.500 7h17v3.500a1.800 1.800 0 0 0 0 3.500V17h-17v-3a1.800 1.800 0 0 0 0-3.500zM14 7v10"/>',
  box: '<path d="M4 8l8-4.500L20 8v8.500L12 21l-8-4.500zM4 8l8 4.500L20 8M12 12.500V21"/>',
  coin: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7.500v9M8.500 13l3.500 3.500 3.500-3.500"/>',
  swap: '<path d="M4 8.500h15M15.500 5 19 8.500 15.500 12M20 15.500H5M8.500 12 5 15.500 8.500 19"/>',
  bill: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6"/>',
};
const icon = (n) => `<svg viewBox="0 0 24 24" class="ic" aria-hidden="true">${ICONS[n]}</svg>`;
const FISH = '<svg viewBox="85 130 350 250" class="fish" aria-hidden="true"><path class="body" d="M93 264c44-84 132-112 206-62 24 16 42 38 56 62-14 24-32 46-56 62-74 50-162 22-206-62z"/><path class="fin" d="M331 264c22-44 52-70 88-80-12 30-16 54-16 80s4 50 16 80c-36-10-66-36-88-80zM189 188c22-34 56-48 96-42-14 16-20 32-20 52-26-12-50-16-76-10z"/><path class="arc" d="M207 222c22 26 22 58 0 84M255 216c26 30 26 66 0 96"/><circle class="eye" cx="155" cy="250" r="13"/></svg>';
const CAT_ICON = { '外食': 'bowl', '饮料零食': 'cup', '买菜杂货': 'bag', '车子交通': 'car', '孩子': 'child', '日用品': 'bottle', '个人护理': 'scissors', '娱乐': 'ticket', '其他': 'box' };
const CAT_TINTS = ['t1', 't2', 't3', 't4', 't5', 't6'];
function catIcon(c) {
  const i = Math.max(0, db.settings.dailyCategories.indexOf(c));
  const glyph = CAT_ICON[c] ? icon(CAT_ICON[c]) : esc(String(c || '?').slice(0, 1));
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
  const now = thisMonth();
  const ym = ui.homeMonth || now;
  const isNow = ym === now;
  const list = entriesIn('daily', ym);
  const spent = sum(list);
  const budget = dailyBudget(ym);
  const left = r2(budget - spent);
  const pct = budget > 0 ? Math.min(100, (spent / budget) * 100) : spent > 0 ? 100 : 0;
  const todaySpent = sum(list.filter((e) => e.date === today()));
  const shown = [...list, ...live().filter((e) => (e.type === 'transfer' || e.type === 'income') && ymOf(e.date) === ym)].sort(byDateDesc);
  const paidSalary = entriesIn('income', ym).some((e) => e.category === '薪水');
  const sAcc = salaryAcc();
  const payCard = isNow && !paidSalary && db.settings.income > 0 && sAcc
    ? `<section class="card pay-card"><span class="cat-ic t4" aria-hidden="true">${icon('coin')}</span><span class="main"><strong>这个月的薪水进了吗？</strong><span class="muted small">${money(db.settings.income)} → ${esc(accName(sAcc))}，金额可以改</span></span><button class="btn small" data-action="income">记入</button></section>`
    : '';
  const days = [];
  for (const e of shown) {
    const last = days[days.length - 1];
    if (last && last.date === e.date) last.items.push(e); else days.push({ date: e.date, items: [e] });
  }
  const dayHtml = days.map((d) => {
    const spentDay = sum(d.items.filter((e) => e.type === 'daily'));
    return `<section class="day">
      <div class="day-head"><span>${dayHeading(d.date)}</span><span class="num">${spentDay ? '−' + money(spentDay) : ''}</span></div>
      <ul class="list">${d.items.map((e) => flowRow(e)).join('')}</ul></section>`;
  }).join('');
  const hero = isNow
    ? `<div class="hero-top"><span>日常开销还剩</span><span>今天 ${money(todaySpent)}</span></div>
    <div class="big ${left < 0 ? 'neg' : ''}">${money(left)}</div>`
    : `<div class="hero-top"><span>日常开销</span><span>${list.length} 笔</span></div>
    <div class="big">${money(spent)}</div>`;
  const heroSub = isNow
    ? `<span>已用 ${money(spent)}</span><span>预算 ${money(budget)}</span>`
    : `<span>预算 ${money(budget)}</span><span>${left < 0 ? '超出' : '剩下'} ${money(Math.abs(left))}</span>`;
  return `${isNow ? setupBanner() + budgetCard() + gapBanner() + exportBanner() : ''}
  ${monthNav('homeMonth', ym, isNow)}
  <section class="hero-card">
    ${hero}
    <div class="bar ${left < 0 ? 'over' : ''}"><i style="width:${pct}%"></i></div>
    <div class="hero-sub">${heroSub}</div>
  </section>
  ${isNow ? balanceStrip() : ''}
  ${payCard}
  ${dayHtml || `<div class="empty-state"><div class="empty-ic">${FISH}</div><div>这个月还没有记录</div>${isNow ? '<div class="muted small">按下面的 ＋ 记第一笔</div>' : ''}</div>`}`;
};

// ---------- search ----------
// A note like "KL Trip｜午餐" carries the tag "KL Trip".
const tagOf = (e) => { const m = /^([^｜]+)｜/.exec(e.note || ''); return m ? m[1].trim() : ''; };
const PENDING = '待确认';
function searchEntries(q) {
  const s = String(q || '').trim().toLowerCase();
  if (!s) return [];
  const tagged = live().filter((e) => tagOf(e).toLowerCase() === s);
  if (tagged.length) return tagged.sort(byDateDesc);
  const words = s.split(/\s+/);
  return live().filter((e) => {
    const text = [e.note, e.type === 'bill' ? billName(e.category) : e.category, TYPE_NAME[e.type], accName(entryAccount(e)), e.to ? accName(e.to) : '', e.amount, e.date, dLabel(e.date)].join(' ').toLowerCase();
    return words.every((w) => text.includes(w));
  }).sort(byDateDesc);
}
VIEWS.search = () => {
  const tags = [...new Set(live().sort(byDateDesc).map(tagOf).filter(Boolean))].slice(0, 8);
  if (live().some((e) => (e.note || '').includes(PENDING))) tags.push(PENDING);
  return `<input class="input" id="q" type="search" enterkeyhint="search" autocomplete="off" placeholder="备注、分类、户口、金额或日期（12/24）" aria-label="搜索记录" value="${esc(ui.query)}">
  ${tags.length ? `<div class="chips search-tags">${tags.map((t) => `<button class="chip" data-action="tag" data-value="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
  <div id="results"></div>`;
};
function runSearch() {
  const box = $('#results');
  if (!box) return;
  document.querySelectorAll('[data-action="tag"]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.value === ui.query.trim())));
  if (!ui.query.trim()) { box.innerHTML = '<div class="empty">可以找所有月份的记录</div>'; return; }
  const hits = searchEntries(ui.query);
  if (!hits.length) { box.innerHTML = '<div class="empty">找不到符合的记录</div>'; return; }
  const spend = sum(hits.filter((e) => SPEND_TYPES.has(e.type)));
  const inc = sum(hits.filter((e) => e.type === 'income'));
  const MAX = 200;
  box.innerHTML = `<section class="card"><div class="row"><span>${hits.length} 笔</span><span class="num">${inc ? `<span class="down">收入 ${money(inc)}</span>　` : ''}开销 <b>${money(spend)}</b></span></div></section>
    <section class="card"><ul class="list">${hits.slice(0, MAX).map((e) => flowRow(e, true)).join('')}</ul>${hits.length > MAX ? `<div class="empty">只显示最近 ${MAX} 笔，总数已包括全部</div>` : ''}</section>`;
}
function openCategory(cat) {
  const list = entriesIn('daily', ui.sumMonth).filter((e) => e.category === cat).sort(byDateDesc);
  openSheet({
    title: `${cat} · ${ymLabel(ui.sumMonth)}`,
    body: `<div class="row muted small"><span>${list.length} 笔</span><span class="num">${money(sum(list))}</span></div><ul class="list">${list.map((e) => flowRow(e, true)).join('')}</ul>`,
    submit: null,
  });
}

// ---------- add / edit a daily entry (keypad sheet) ----------
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'del'];
const keypadHtml = () => `<div class="keypad">${KEYS.map((k) => `<button type="button" data-action="key" data-key="${k}" ${k === 'del' ? 'aria-label="删除"' : ''}>${k === 'del' ? '⌫' : k}</button>`).join('')}</div>`;
// fresh = the amount is a suggestion: the first digit typed replaces it
const amountHead = (amt, fresh) => `<input type="hidden" name="amount" value="${amt}" ${fresh ? 'data-fresh="1"' : ''}><div class="amt-display"><span>RM</span><b data-amt>${amt || '0'}</b></div>`;
const MODES = [['expense', '开销'], ['transfer', '转账'], ['income', '收入']];
const modeSwitch = (mode) => `<div class="seg mode-seg" role="group" aria-label="类型">${MODES.map(([k, v]) => `<button type="button" data-action="addMode" data-mode="${k}" aria-pressed="${mode === k}">${v}</button>`).join('')}</div>`;

// Notes used at least twice in the last 60 days, most frequent first, with their latest details.
function frequentEntries() {
  const since = addDays(today(), -60);
  const groups = new Map();
  for (const e of live().filter((x) => x.type === 'daily' && x.note && x.date >= since && !x.note.includes('｜') && !x.note.includes(PENDING)).sort(byDateDesc)) {
    const k = normNote(e.note);
    const g = groups.get(k);
    if (g) g.n++; else groups.set(k, { e, n: 1 });
  }
  return [...groups.values()].filter((g) => g.n >= 2).sort((a, b) => b.n - a.n).slice(0, 6).map((g) => g.e);
}
function useFrequent(id) {
  const e = db.entries.find((x) => x.id === id);
  const form = sheet.querySelector('form');
  if (!e || !form) return;
  form.note.value = e.note;
  // keep an amount that was already typed; otherwise suggest the last one
  if (!form.amount.value || form.amount.dataset.fresh) {
    form.amount.value = String(e.amount); form.amount.dataset.fresh = '1';
    sheet.querySelector('[data-amt]').textContent = form.amount.value;
  }
  for (const [g, v] of [['cat', e.category], ['acc', entryAccount(e)]]) {
    const hit = [...form.querySelectorAll(`[data-chip="${g}"]`)].find((c) => c.dataset.value === v);
    if (hit) hit.click();
  }
  showPickedAccount();
}
// New expenses go to today, or to the end of the past month being viewed.
function defaultDate() {
  if (ui.tab !== 'daily' || !ui.homeMonth) return today();
  const end = cycleEnd(ui.homeMonth);
  return end < today() ? end : today();
}

// next = { date, saved }: set when adding several in a row or filling in a missed day
function openAdd(id, mode, keepAmount, next = {}) {
  const e = id ? db.entries.find((x) => x.id === id) : null;
  if ((e && e.type === 'transfer') || (!e && mode === 'transfer')) return openTransfer(e, keepAmount);
  if ((e && e.type === 'income') || (!e && mode === 'income')) return openIncome(e, keepAmount);
  if (!activeAccs().length) { toast('先去户口页添加户口'); return; }
  const cats = [...new Set([...db.settings.dailyCategories, ...(e ? [e.category] : [])])];
  const cat = e ? e.category : (cats.includes(ui.cat) ? ui.cat : cats[0]);
  const acc = e ? entryAccount(e) : (activeAcc(ui.account) ? ui.account : accForMethod(db.meta.lastMethod || 'cash'));
  const amt = e ? String(e.amount) : (keepAmount || '');
  const date = e ? e.date : (next.date || defaultDate());
  const often = e ? [] : frequentEntries();
  let savedDate = date, savedText = '';
  openSheet({
    title: e ? '修改记录' : (next.saved || '记一笔'),
    body: `${e ? '' : modeSwitch('expense')}${amountHead(amt)}
      ${often.length ? `<div class="often" role="group" aria-label="常用">${often.map((x) => `<button type="button" class="chip" data-action="often" data-id="${x.id}">${esc(x.note)}</button>`).join('')}</div>` : ''}
      <div class="cat-grid">${cats.map((c) => `<button type="button" class="cat-btn" data-chip="cat" data-value="${esc(c)}" aria-pressed="${c === cat}">${catIcon(c)}<span>${esc(c)}</span></button>`).join('')}</div>
      ${accountChips(acc)}
      <div class="note-row"><input class="input" name="note" value="${esc(e ? e.note : '')}" placeholder="备注，例如：麦当劳" enterkeyhint="done"><input class="input date-chip" type="date" name="date" value="${date}" max="${today()}" aria-label="日期"></div>
      ${keypadHtml()}`,
    submit: e ? '保存' : '记下来',
    more: e ? null : '再记一笔',
    onMore: () => openAdd(null, 'expense', '', { date: savedDate, saved: savedText }),
    danger: e ? '删除' : null,
    onDanger: () => { if (confirm('确定删除这笔记录？')) { deleteEntry(e.id); toast('已删除'); return true; } return false; },
    onSubmit: (fd, form) => {
      const c = readCommon(fd);
      if (!c) return false;
      const pick = (g) => (form.querySelector(`[data-chip="${g}"][aria-pressed="true"]`) || {}).dataset;
      const category = (pick('cat') || {}).value || cats[0];
      const a = (pick('acc') || {}).value || acc;
      ui.cat = category; ui.account = a; db.meta.lastAccount = a;
      savedDate = c.date;
      const handled = !e && guardDuplicate(c, a);
      savedText = handled === 'skipped' ? '上一笔没有记' : `已记 ${money(c.amount)}，下一笔`;
      if (handled) return true;
      upsertEntry(Object.assign(e ? { ...e } : { id: uid(), type: 'daily' }, { category, account: a, method: accMethod(accByKey(a)) }, c));
      toast(e ? '已更新' : `已记 ${money(c.amount)} ${category} · ${accShort(a)}`);
      maybeAskStart(a);
      return true;
    },
    noAutofocus: true,
  });
  sheet.classList.add('keypad-sheet');
  showPickedAccount();
}

// A daily expense that looks like a bill or a card payment is usually a double entry.
// Returns false to record it as daily as usual, or a truthy value when it was handled here.
const CC_NOTE = /信用卡|还卡|credit\s*card|\buob\b/i;
const normNote = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
function billFromNote(note) {
  const n = normNote(note);
  if (!n) return null;
  let best = null, len = 0;
  for (const b of billsIn()) {
    for (const w of [b.key, b.name.replace(/[（(].*?[)）]/g, '')]) {
      const k = normNote(w);
      if (k && n.includes(k) && k.length > len) { best = b; len = k.length; }
    }
  }
  return best;
}
function guardDuplicate(c, a) {
  const ym = ymOf(c.date);
  if (CC_NOTE.test(c.note) && firstAccOf('cc')) {
    if (!confirm(`还信用卡不算开销，应该记成“信用卡还款”，不然会算两次。\n\n确定 = 记成信用卡还款（从 ${accShort(a)} 还）\n取消 = 仍然记成日常开销`)) return false;
    const to = ccTarget({});
    upsertEntry({ id: uid(), type: 'ccpay', category: '还信用卡', account: a, to, method: '', ...c });
    toast(`已记信用卡还款 ${money(c.amount)}`);
    return 'ccpay';
  }
  let b = billFromNote(c.note);
  // no name in the note: a big amount equal to a bill already paid this month is also suspicious
  if (!b && c.amount >= 50) {
    const same = entriesIn('bill', ym).find((x) => Math.abs(x.amount - c.amount) < 0.01);
    if (same) b = billByKey(same.category) || { key: same.category, name: same.category };
  }
  if (!b) return false;
  const paid = billEntry(b.key, ym);
  if (paid) {
    if (confirm(`「${b.name}」${ymLabel(ym)} 已经在账单页记过了（${money(paid.amount)}）。\n这笔很可能是重复的。\n\n确定 = 不记这笔\n取消 = 仍然记成日常开销`)) { toast('没有记，避免重复'); return 'skipped'; }
    return false;
  }
  if (!billByKey(b.key)) return false;
  if (!confirm(`这笔像是每月账单「${b.name}」。\n账单要在账单页记，不然会算两次。\n\n确定 = 记到账单页（${ymLabel(ym)} 已付 ${money(c.amount)}）\n取消 = 仍然记成日常开销`)) return false;
  upsertEntry({ id: uid(), type: 'bill', month: ym, category: b.key, account: a, method: accMethod(accByKey(a)), ...c });
  toast(`${b.name} 已付 ${money(c.amount)}`);
  return 'bill';
}

function openTransfer(e, keepAmount) {
  const assets = db.settings.accounts.filter((a) => a.kind !== 'liability' && (!a.off || (e && (e.account === a.key || e.to === a.key))));
  if (assets.length < 2) { toast('先在户口页添加至少两个户口'); return; }
  const last = db.meta.lastTransfer || {};
  const cashKey = (assets.find((a) => accMethod(a) === 'cash') || assets[1]).key;
  const from = e ? e.account : (accByKey(last.from) ? last.from : assets[0].key);
  let to = e ? e.to : (accByKey(last.to) ? last.to : cashKey);
  if (to === from) to = (assets.find((a) => a.key !== from) || {}).key;
  const opts = (sel) => assets.map((a) => `<option value="${esc(a.key)}" ${a.key === sel ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
  const amt = e ? String(e.amount) : (keepAmount || '');
  openSheet({
    title: e ? '修改转账' : '记一笔',
    body: `${e ? '' : modeSwitch('transfer')}${amountHead(amt)}
      <div class="xfer-row"><select class="input" name="from" aria-label="从">${opts(from)}</select><span class="xfer-arrow" aria-hidden="true">→</span><select class="input" name="to" aria-label="到">${opts(to)}</select></div>
      <div class="muted small xfer-hint">例如：银行 → 现金（提款）、银行 → 电子钱包（充值）。转账不算开销。</div>
      <div class="note-row"><input class="input" name="note" value="${esc(e ? e.note : '')}" placeholder="备注，例如：ATM 提款" enterkeyhint="done"><input class="input date-chip" type="date" name="date" value="${e ? e.date : today()}" max="${today()}" aria-label="日期"></div>
      ${keypadHtml()}`,
    submit: e ? '保存' : '记下来',
    danger: e ? '删除' : null,
    onDanger: () => { if (confirm('确定删除这笔转账？')) { deleteEntry(e.id); toast('已删除'); return true; } return false; },
    onSubmit: (fd) => {
      const c = readCommon(fd);
      if (!c) return false;
      const f = fd.get('from'), t = fd.get('to');
      if (f === t) { toast('转出和转入不能是同一个户口'); return false; }
      db.meta.lastTransfer = { from: f, to: t };
      upsertEntry(Object.assign(e ? { ...e } : { id: uid(), type: 'transfer', method: '' }, { account: f, to: t, category: '转账' }, c));
      toast(e ? '已更新' : `已记转账 ${money(c.amount)}：${accName(f)} → ${accName(t)}`);
      maybeAskStart([f, t]);
      return true;
    },
    noAutofocus: true,
  });
  sheet.classList.add('keypad-sheet');
}

function openIncome(e, keepAmount) {
  const assets = pickAccs(true);
  if (!assets.length) { toast('先去户口页添加户口'); return; }
  const cat = e ? e.category : '薪水';
  const cats = [...new Set([...INCOME_CATS, cat])];
  const acc = e ? entryAccount(e) : salaryAcc();
  const suggested = !e && !keepAmount && db.settings.income > 0;
  const amt = e ? String(e.amount) : (keepAmount || (suggested ? String(db.settings.income) : ''));
  openSheet({
    title: e ? '修改收入' : '记一笔',
    body: `${e ? '' : modeSwitch('income')}${amountHead(amt, suggested)}
      <div class="seg" role="group" aria-label="收入种类" style="grid-template-columns:repeat(${cats.length},minmax(0,1fr))">${cats.map((c) => `<button type="button" data-chip="icat" data-value="${esc(c)}" aria-pressed="${c === cat}">${esc(c)}</button>`).join('')}</div>
      <label class="field"><span>进哪个户口</span>${accountSelect('account', acc, true)}</label>
      <div class="muted small xfer-hint">${suggested ? `已填每月薪水 ${money(db.settings.income)}，金额不一样就直接按数字改。` : '收入不算进日常开销，只会加到户口余额。'}</div>
      <div class="note-row"><input class="input" name="note" value="${esc(e ? e.note : '')}" placeholder="备注，例如：12月薪水" enterkeyhint="done"><input class="input date-chip" type="date" name="date" value="${e ? e.date : today()}" max="${today()}" aria-label="日期"></div>
      ${keypadHtml()}`,
    submit: e ? '保存' : '记下来',
    danger: e ? '删除' : null,
    onDanger: () => { if (confirm('确定删除这笔收入？')) { deleteEntry(e.id); toast('已删除'); return true; } return false; },
    onSubmit: (fd, form) => {
      const c = readCommon(fd);
      if (!c) return false;
      const category = (form.querySelector('[data-chip="icat"][aria-pressed="true"]') || {}).dataset?.value || '薪水';
      const a = fd.get('account');
      upsertEntry(Object.assign(e ? { ...e } : { id: uid(), type: 'income' }, { category, account: a, method: '' }, c));
      toast(e ? '已更新' : `已记 ${category} +${money(c.amount)} → ${accShort(a)}`);
      maybeAskStart(a);
      return true;
    },
    noAutofocus: true,
  });
  sheet.classList.add('keypad-sheet');
}
function keyPress(k) {
  const form = sheet.querySelector('form');
  if (!form || !form.amount) return;
  if (form.amount.dataset.fresh) { delete form.amount.dataset.fresh; if (k !== 'del') form.amount.value = ''; }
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
  const plan = billsIn(ym);
  // a bill that was deleted after it was paid this month still shows
  const bills = [...plan, ...entriesIn('bill', ym).filter((e) => !plan.some((b) => b.key === e.category)).map((e) => billByKey(e.category) || { key: e.category, name: e.category, amount: e.amount })];
  const addBtn = '<button class="btn ghost block" data-action="billEdit" style="margin-bottom:12px">＋ 添加账单</button>';
  if (!bills.length) return `${setupBanner()}<div class="empty">还没有账单。加进来以后，付了按一下就记好。</div>${addBtn}`;
  const row = (b) => {
    const e = billEntry(b.key, ym);
    const diff = e ? r2(e.amount - b.amount) : 0;
    const right = e
      ? `${money(e.amount)}<small>${diff === 0 ? '已付' : diff > 0 ? `<span class="up">比预算多 ${money(diff)}</span>` : `<span class="down">比预算少 ${money(-diff)}</span>`}</small>`
      : `<span class="muted">${money(b.amount)}</span><small>未付</small>`;
    const sub = e ? [dLabel(e.date), accShort(entryAccount(e)), e.note].filter(Boolean).map(esc).join(' · ') : `预算 · ${esc(accShort(billAccount(b)))}${b.variable ? ' · 金额会变' : ''}`;
    return `<li><button class="item" data-action="bill" data-key="${esc(b.key)}"><span class="dot ${e ? 'on' : ''}"></span>
      <span class="main"><span class="t">${esc(b.name)}</span><span class="s">${sub}</span></span><span class="amount">${right}</span></button></li>`;
  };
  const isCcBill = (b) => accMethod(accByKey(billAccount(b))) === 'cc';
  const direct = bills.filter((b) => !isCcBill(b));
  const cc = bills.filter(isCcBill);
  const paid = entriesIn('bill', ym);
  const unpaidFixed = bills.filter((b) => !b.variable && !billEntry(b.key, ym));
  const pays = entriesIn('ccpay', ym).sort(byDateDesc);
  const prev = addMonths(ym, -1);
  const prevCc = ccSpending(prev);
  const paidTotal = sum(pays);
  const gap = r2(paidTotal - prevCc);
  return `${monthNav('billMonth', ym)}
  <section class="card"><div class="kv">
    <span>预算</span><span class="v">${money(billsBudget(ym))}</span>
    <span>已付 ${paid.length}/${bills.length} 项</span><span class="v">${money(sum(paid))}</span>
  </div>
  ${unpaidFixed.length ? `<div style="margin-top:10px"><button class="btn ghost small block" data-action="payFixed">把 ${unpaidFixed.length} 项固定账单按预算记为已付</button></div>` : ''}
  </section>
  ${direct.length ? `<section class="card"><h2>直接付<small>银行转账 / Debit</small></h2><ul class="list">${direct.map(row).join('')}</ul></section>` : ''}
  ${cc.length ? `<section class="card"><h2>扣信用卡</h2><ul class="list">${cc.map(row).join('')}</ul></section>` : ''}
  ${addBtn}
  ${pays.length || firstAccOf('cc') ? `<section class="card"><h2>还信用卡<small>不算开销，只是还钱</small></h2>
    ${pays.length ? `<ul class="list">${pays.map((e) => entryRow(e, { title: '还信用卡' })).join('')}</ul>` : '<div class="muted small" style="margin-bottom:10px">这个月还没记录还款</div>'}
    <button class="btn ghost small block" data-action="ccpay">记录还款</button>
    ${pays.length && prevCc ? `<div class="kv small" style="margin-top:12px">
      <span>${ymLabel(prev)} 记录的信用卡开销</span><span class="v">${money(prevCc)}</span>
      <span>${ymLabel(ym)} 还款</span><span class="v">${money(paidTotal)}</span>
      <span class="total">${gap > 0 ? '可能漏记了' : gap < 0 ? '记录比账单多' : '刚好对上'}</span><span class="v total ${gap > 0 ? 'up' : ''}">${money(Math.abs(gap))}</span>
    </div><div class="muted small" style="margin-top:6px">账单周期跟月份不完全一样，有小差距是正常的。</div>` : ''}
  </section>` : ''}`;
};

VIEWS.reserve = () => {
  const bal = reserveBalance();
  const year = today().slice(0, 4);
  const spends = live().filter((e) => e.type === 'reserve').sort(byDateDesc);
  const items = db.settings.reserveItems;
  const monthly = sum(billsIn().filter((b) => b.toReserve));
  const doneThisYear = (name) => spends.filter((e) => e.category === name && e.date.startsWith(year));
  return `<button class="back" data-action="tab" data-tab="accounts">‹ 户口</button>
  <section class="card hero">
    <div class="label">预留的钱应该还有</div>
    <div class="big ${bal < 0 ? 'neg' : ''}">${money(bal)}</div>
    <div class="muted small">每月存入 ${money(monthly)}（在账单页记已付），减去下面的开销。</div>
    <button class="text-btn left" data-action="resAccount">放在：${reserveAcc() ? esc(accName(reserveAcc())) : '没有分开放'} · 更改</button>
  </section>
  <button class="btn block" data-action="reserveAdd" style="margin-bottom:12px">记一笔预留开销</button>
  <section class="card"><h2>${year} 年的项目</h2>
    ${items.length ? `<ul class="list">${items.map((it, i) => {
      const done = doneThisYear(it.name);
      return `<li><button class="item" data-action="resEdit" data-i="${i}"><span class="dot ${done.length ? 'on' : ''}"></span><span class="main"><span class="t">${esc(it.name)}</span><span class="s">${it.month === '待定' ? '月份待定' : esc(it.month) + '月'}</span></span>
        <span class="amount">${done.length ? money(sum(done)) + '<small>已花</small>' : `<span class="muted">${money(it.amount)}</span><small>预计</small>`}</span></button></li>`;
    }).join('')}</ul>` : '<div class="empty">还没有项目</div>'}
    <button class="btn ghost small block" data-action="resEdit">＋ 添加项目</button>
  </section>
  <section class="card"><h2>开销记录</h2>${spends.length ? `<ul class="list">${spends.map((e) => entryRow(e)).join('')}</ul>` : '<div class="empty">还没有记录</div>'}</section>`;
};

VIEWS.accounts = () => {
  const accs = activeAccs();
  const stopped = db.settings.accounts.filter((a) => a.off);
  const accRow = (a) => {
    const b = estimateBalance(a);
    const sub = !b ? '还没填余额，点这里填一次' : b.n ? `${b.date} 起自动加减了 ${b.n} 笔` : `更新于 ${b.date}`;
    return `<li><button class="item" data-action="accEdit" data-key="${esc(a.key)}"><span class="main"><span class="t">${esc(a.name)}${a.kind === 'liability' ? '<span class="badge cc">欠款</span>' : ''}</span><span class="s">${sub}</span></span><span class="amount">${b ? money(a.kind === 'liability' ? -b.amount : b.amount) : '—'}</span></button></li>`;
  };
  const nw = netWorth();
  const dates = [...new Set(liveBalances().map((b) => b.date))].sort().reverse().slice(0, 12);
  const hist = dates.map((d, i) => {
    const v = netWorth(d);
    const prevD = dates[i + 1];
    const pv = prevD ? netWorth(prevD) : null;
    const diff = pv == null ? null : r2(v - pv);
    return `<li><div class="item"><span class="main"><span class="t">${d}</span></span><span class="amount">${money(v)}${diff == null ? '' : `<small class="${diff < 0 ? 'up' : 'down'}">${diff >= 0 ? '+' : ''}${money(diff)}</small>`}</span></div></li>`;
  }).join('');
  const ds = debts();
  const left = debtsLeft();
  const orig = r2(ds.reduce((a, d) => a + (+d.amount || 0), 0));
  const debtRow = (d) => {
    const l = Math.max(0, debtLeft(d));
    const paid = r2(d.amount - l);
    const pct = d.amount > 0 ? Math.min(100, (paid / d.amount) * 100) : 0;
    const due = d.due ? `目标 ${ymLabel(d.due)}${d.due < thisMonth() && l > 0 ? '（已过期）' : ''}` : '没有设目标日期';
    return `<li><button class="item debt-item" data-action="debt" data-key="${esc(d.key)}">
      <span class="main"><span class="row"><span class="t">${esc(d.name)}</span><span class="amount">${l > 0 ? money(l) : '<span class="down">已还清 ✓</span>'}</span></span>
      <span class="bar thin"><i style="width:${pct}%"></i></span>
      <span class="row s"><span>${due}</span><span>已还 ${money(paid)} / ${money(d.amount)}</span></span></span></button></li>`;
  };
  return `<section class="hero-card">
    <div class="hero-top"><span>净资产</span><span>不含公积金</span></div>
    <div class="big ${nw != null && nw < 0 ? 'neg' : ''}">${nw == null ? '—' : money(nw)}</div>
    <div class="hero-sub"><span>户口 − 信用卡 − 欠款</span>${ds.length ? `<span>欠款还剩 ${money(left)}</span>` : ''}</div>
  </section>
  <button class="btn block" data-action="balances" style="margin-bottom:12px">更新余额</button>
  <section class="card"><h2>户口</h2><ul class="list">${accs.map(accRow).join('')}</ul>
  ${stopped.length ? `<details class="more"><summary>已停用 ${stopped.length} 个</summary><ul class="list">${stopped.map(accRow).join('')}</ul></details>` : ''}
  <button class="btn ghost small block" data-action="accEdit" style="margin-top:6px">＋ 添加户口</button>
  <div class="muted small" style="margin-top:6px">记开销、账单、转账、收入、还款时选的户口都会自动加减。偶尔跟银行 app 对一下，不一样就按“更新余额”。点户口可以改名或停用。</div></section>
  <button class="card link-card" data-action="tab" data-tab="reserve"><span><strong>年度预留</strong><small class="muted">路税、校服、生日等一年才付几次的钱</small></span><b class="num">${money(reserveBalance())} ›</b></button>
  <section class="card"><h2>欠款${ds.length ? `<small>还剩 ${money(left)} / ${money(orig)}</small>` : ''}</h2>
    ${ds.length ? `<ul class="list">${ds.map(debtRow).join('')}</ul><div class="muted small" style="margin-top:6px">点一笔欠款记录还款。还款不算开销。</div>` : '<div class="empty">没有欠款</div>'}
    <button class="btn ghost small block" data-action="debtEdit" style="margin-top:6px">＋ 添加欠款</button>
  </section>
  <section class="card"><h2>净资产变化</h2>${hist ? `<ul class="list">${hist}</ul>` : '<div class="empty">更新过两次余额后，这里会显示变化</div>'}</section>`;
};

function openDebt(key) {
  const d = debts().find((x) => x.key === key);
  if (!d) return;
  const pays = debtPays(key).sort(byDateDesc);
  const l = Math.max(0, debtLeft(d));
  openSheet({
    title: `还 ${d.name}`,
    body: `<div class="kv small" style="margin-bottom:12px"><span>原本欠</span><span class="v">${money(d.amount)}</span><span>已还</span><span class="v">${money(r2(d.amount - l))}</span><span class="total">还剩</span><span class="v total">${money(l)}</span></div>
      ${pays.length ? `<ul class="list" style="margin-bottom:12px">${pays.map((e) => entryRow(e, { title: '还款' })).join('')}</ul>` : ''}
      ${amountField('')}<label class="field"><span>从哪个户口付</span>${accountSelect('account', defaultBank())}</label>${commonFields({})}<button type="button" class="text-btn left" data-action="debtEdit" data-key="${esc(key)}">修改或删除这笔欠款</button>`,
    submit: '记录还款',
    onSubmit: (fd) => {
      const c = readCommon(fd);
      if (!c) return false;
      if (c.amount > l && !confirm(`还款 ${money(c.amount)} 比剩下的 ${money(l)} 多，确定吗？`)) return false;
      const a = fd.get('account');
      upsertEntry({ id: uid(), type: 'debtpay', category: key, account: a, method: accMethod(accByKey(a)), ...c });
      toast(`已记录还 ${d.name} ${money(c.amount)}`);
      maybeAskStart(a);
      return true;
    },
  });
}

VIEWS.summary = () => {
  const ym = ui.sumMonth;
  // actual salary if recorded this month, otherwise the planned amount (bonus etc. is left out)
  const salary = entriesIn('income', ym).filter((e) => e.category === '薪水');
  const income = salary.length ? sum(salary) : planOf(ym).income;
  const daily = entriesIn('daily', ym);
  const bills = entriesIn('bill', ym);
  const res = entriesIn('reserve', ym);
  const isSaving = (e) => isReserveBill(e) || /存款/.test(billName(e.category));
  const fixedT = sum(bills.filter((e) => !isSaving(e)));
  const saveT = sum(bills.filter(isSaving));
  const dailyT = sum(daily);
  const debtT = sum(entriesIn('debtpay', ym));
  const used = r2(fixedT + saveT + dailyT + debtT);
  const rest = r2(income - used);
  const paidKeys = new Set(bills.map((e) => e.category));
  const unpaid = billsIn(ym).filter((b) => !paidKeys.has(b.key));
  const unpaidT = r2(unpaid.reduce((a, b) => a + (+b.amount || 0), 0));

  // 1) where the income went: one part-to-whole bar, 3 series + neutral remainder
  const base = Math.max(income, used, 1);
  const segs = [
    { k: 's1', label: '固定账单', v: fixedT, hint: '房贷、车贷、家用、水电、保险等' },
    { k: 's2', label: '存钱', v: saveT, hint: '存款 + 年度预留' },
    { k: 's3', label: '日常开销', v: dailyT, hint: `预算 ${money(dailyBudget(ym))}` },
    ...(debtT > 0 ? [{ k: 's4', label: '还欠款', v: debtT, hint: '不算开销，但钱从收入出' }] : []),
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
  const budget = dailyBudget(ym);
  const catHtml = cats.map((x) => `<button class="cbar" data-action="category" data-value="${esc(x.c)}">${catIcon(x.c)}<div class="cbar-main"><div class="row small"><span>${esc(x.c)} <span class="muted">${x.n} 笔</span></span><span class="num"><b>${money(x.v)}</b> <span class="muted" aria-hidden="true">›</span></span></div>
      <div class="bar thin"><i style="width:${(x.v / cmax) * 100}%"></i></div></div></button>`).join('');

  // 3) bills that differ from budget
  const diffs = billsIn(ym).map((b) => { const e = billEntry(b.key, ym); return e ? { b, e, d: r2(e.amount - b.amount) } : null; })
    .filter((x) => x && x.d !== 0).sort((a, b) => b.d - a.d);
  // small differences are noise: under RM20 and under 10% of the budget
  const small = (x) => Math.abs(x.d) < 20 && Math.abs(x.d) < x.b.amount * 0.1;
  const diffRow = ({ b, e, d }) => `<div class="diff-row"><span class="diff-ic ${d > 0 ? 'up-bg' : 'down-bg'}" aria-hidden="true">${d > 0 ? '▲' : '▼'}</span>
      <span class="lg-main"><span>${esc(b.name)}</span><small>预算 ${money(b.amount)} · 实际 ${money(e.amount)}</small></span>
      <span class="lg-v ${d > 0 ? 'up' : 'down'}">${d > 0 ? '多' : '少'} ${money(Math.abs(d))}</span></div>`;
  const bigD = diffs.filter((x) => !small(x)), smallD = diffs.filter(small);
  const diffHtml = bigD.map(diffRow).join('') + (smallD.length ? `<details class="more"><summary>${smallD.length} 项只差一点点</summary>${smallD.map(diffRow).join('')}</details>` : '');

  // 4) variable bills: last 6 months, bars + dashed budget line
  const months = [-5, -4, -3, -2, -1, 0].map((k) => addMonths(ym, k));
  const trend = billsIn(ym).filter((b) => b.variable).map((b) => {
    const vals = months.map((m) => { const e = billEntry(b.key, m); return e ? e.amount : null; });
    if (vals.filter((v) => v != null).length < 2) return ''; // one month is not a trend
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
    <div class="hero-top"><span>${ymLabel(ym)} ${rest >= 0 ? '还剩' : '超支'}</span><span>${salary.length ? '薪水' : '收入（预计）'} ${money(income)}</span></div>
    <div class="big ${rest < 0 ? 'neg' : ''}">${money(Math.abs(rest))}</div>
    <div class="hero-sub"><span>已用 ${money(used)}（含存钱${debtT > 0 ? '、还债' : ''}）</span>${res.length ? `<span>预留户口用掉 ${money(sum(res))}</span>` : ''}</div>
  </section>
  <section class="card"><h2>收入分去了哪里</h2>
    <div class="stack-bar" role="img" aria-label="${segs.map((s) => s.label + ' ' + money(s.v)).join('，')}">${bar}</div>
    <div class="legend">${legend}</div>
  </section>
  <section class="card"><h2>日常开销<small>${money(dailyT)} / 预算 ${money(budget)}</small></h2>
    ${catHtml || '<div class="empty">这个月没有日常开销记录</div>'}
  </section>
  <section class="card"><h2>账单跟预算不一样的</h2>
    ${diffHtml || `<div class="empty">${bills.length ? '已付的账单都跟预算一样' : '这个月还没记账单'}</div>`}
  </section>
  ${trend ? `<section class="card"><h2>会变的账单<small>最近 6 个月</small></h2>${trend}</section>` : ''}
  ${methods.length ? `<section class="card"><h2>付款方式</h2><div class="kv">${methods.map((x) => `<span>${esc(x.k)}</span><span class="v">${money(x.v)}</span>`).join('')}</div></section>` : ''}`;
};

// ---------- settings: a short menu; each item is edited in its own sheet ----------
const menuRow = (action, title, value, attrs = '') => `<li><button class="item" data-action="${action}" ${attrs}><span class="main"><span class="t">${title}</span></span><span class="amount menu-v">${value} ›</span></button></li>`;
VIEWS.settings = () => {
  const s = db.settings;
  const last = db.meta.lastExport ? new Date(db.meta.lastExport).toLocaleString('zh-CN') : '从来没有';
  return `<section class="card"><h2>我的计划</h2><ul class="list">
      ${menuRow('planIncome', '每月收入和发薪日', `${s.income ? money(s.income) : '还没填'} · ${s.cycleDay} 号`)}
      ${menuRow('planDaily', '日常预算', `${money(dailyBudget())}${s.dailyBudget == null ? '（自动）' : ''}`)}
      ${menuRow('tab', '每月账单', `${billsIn().length} 项`, 'data-tab="bills"')}
      ${menuRow('tab', '户口和欠款', `${activeAccs().length} 个户口`, 'data-tab="accounts"')}
      ${menuRow('tab', '年度预留', `${s.reserveItems.length} 项`, 'data-tab="reserve"')}
      ${menuRow('tab', '日常分类', `${s.dailyCategories.length} 个`, 'data-tab="cats"')}
    </ul></section>
  <section class="card"><h2>备份</h2>${pendingExportBanner()}
    <div class="muted small" style="margin-bottom:10px">最后导出：${esc(last)}<br>共 ${live().length} 笔记录、${liveBalances().length} 个余额记录。备份里包括记录和设置。${db.meta.persisted ? '' : '<br>提示：把 app 加到主画面，资料会保存得更稳。'}</div>
    <div class="stack">
      <button class="btn block" data-action="export">导出备份（存到 Google Drive）</button>
      <label class="btn ghost block">从备份恢复 / 合并<input type="file" data-import="any" hidden></label>
    </div></section>
  <details class="card more"><summary>更多</summary><div class="stack">
      <button class="btn ghost block" data-action="exportSettings">只导出设置文件</button>
      <button class="btn ghost block" data-action="pasteSettings">贴上设置内容（导入不了时用）</button>
      <button class="btn danger block" data-action="wipe">清除这部手机上的所有资料</button>
    </div></details>
  <div class="muted small" style="text-align:center">Sparefish · 资料只存在这部手机</div>`;
};
VIEWS.cats = () => `<button class="back" data-action="tab" data-tab="settings">‹ 设置</button>
  <section class="card"><ul class="list">${db.settings.dailyCategories.map((c, i) => `<li class="cat-line"><button class="item" data-action="catEdit" data-i="${i}">${catIcon(c)}<span class="main"><span class="t">${esc(c)}</span></span></button>
    <button class="icon-btn" data-action="catUp" data-i="${i}" aria-label="把${esc(c)}往上移" ${i ? '' : 'disabled'}>↑</button></li>`).join('')}</ul>
    <div class="muted small" style="margin:6px 0 10px">点分类可以改名或删除。常用的放上面。</div>
    <button class="btn ghost block" data-action="catEdit">＋ 添加分类</button></section>`;

const textField = (label, name, v, ph = '') => `<label class="field"><span>${label}</span><input class="input" name="${name}" value="${esc(v ?? '')}" placeholder="${esc(ph)}" maxlength="40"></label>`;
const moneyField = (label, name, v, ph = '') => `<label class="field"><span>${label}</span><div class="amount-wrap"><input class="input money-in" name="${name}" inputmode="decimal" value="${v ?? ''}" placeholder="${esc(ph)}"></div></label>`;
const checkField = (name, label, hint, on) => `<label class="check"><input type="checkbox" name="${name}" ${on ? 'checked' : ''}><span>${label}<small class="muted">${hint}</small></span></label>`;
const fromNow = () => `<div class="muted small" style="margin-bottom:12px">从${ymLabel(thisMonth())}开始算，以前的月份不变。</div>`;
// Reads an amount field: '' → null; anything that isn't a number ≥ 0 → undefined, with a message.
function readMoney(fd, name) {
  const raw = String(fd.get(name) || '').trim();
  if (!raw) return null;
  const v = parseAmount(raw);
  if (v == null || v < 0) { toast('金额不对，请检查'); return undefined; }
  return v;
}
function readName(fd, others, what) {
  const name = String(fd.get('name') || '').trim();
  if (!name) { toast(`请填${what}`); return ''; }
  if (others.some((o) => o === name)) { toast(`已经有「${name}」了`); return ''; }
  return name;
}
const dayOptions = (cur) => Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}" ${i + 1 === +cur ? 'selected' : ''}>${i + 1} 号</option>`).join('');

function planIncome() {
  const s = db.settings;
  openSheet({
    title: '每月收入和发薪日',
    body: moneyField('每月到手收入', 'income', s.income || '') +
      `<label class="field"><span>每个月从几号开始算（一般是发薪日）</span><select class="input" name="day">${dayOptions(s.cycleDay)}</select></label>
      <label class="field"><span>薪水进哪个户口</span>${accountSelect('acc', salaryAcc(), true)}</label>
      <div class="muted small" style="margin-bottom:12px">收入从${ymLabel(thisMonth())}开始算，以前的月份不变。改了日期，以前的记录会照新日期重新分月份。</div>`,
    onSubmit: (fd) => {
      const v = readMoney(fd, 'income');
      if (v === undefined) return false;
      const day = +fd.get('day') || 1;
      if (day !== s.cycleDay && live().length && !confirm(`改成每月 ${day} 号开始？\n\n以前的记录会照新日期重新分月份，金额和余额不变。`)) return false;
      change(() => { s.income = v || 0; s.cycleDay = day; if (fd.get('acc')) s.salaryAccount = fd.get('acc'); });
      ui.homeMonth = null; ui.billMonth = ui.sumMonth = thisMonth();
      toast('已保存');
      return true;
    },
  });
}
function planDaily() {
  const s = db.settings;
  openSheet({
    title: '日常预算',
    body: moneyField('每个月日常最多花多少', 'daily', s.dailyBudget ?? '', `自动：${autoBudget()}`) +
      `<div class="muted small" style="margin-bottom:12px">收入 ${money(s.income)} − 账单 ${money(billsBudget())} = ${money(autoBudget())}。空着就用这个数。</div>` + fromNow(),
    onSubmit: (fd) => {
      const v = readMoney(fd, 'daily');
      if (v === undefined) return false;
      change(() => { s.dailyBudget = v; });
      db.meta.budgetAsked = true; save();
      toast(`日常预算 ${money(dailyBudget())}`);
      return true;
    },
  });
}
function billEdit(key) {
  const b = key ? billByKey(key) : null;
  const used = b && live().some((e) => e.type === 'bill' && e.category === b.key);
  openSheet({
    noAutofocus: true,
    title: b ? '修改账单' : '添加账单',
    body: textField('账单名字', 'name', b && b.name, '例如：电费') + moneyField('每月大概多少', 'amount', b ? b.amount : '') +
      `<label class="field"><span>从哪个户口付</span>${accountSelect('account', b ? billAccount(b) : defaultBank())}</label>` +
      checkField('variable', '金额每个月不一样', '例如水电费，付的时候再填实际金额', b && b.variable) +
      checkField('toReserve', '这是存进年度预留的钱', '会加到预留户口，不是花掉', b && b.toReserve) + fromNow(),
    danger: b ? '删除' : null,
    onDanger: () => {
      if (!confirm(`删除账单「${b.name}」？${used ? '\n\n以前付过的记录会保留。' : ''}`)) return false;
      change((s) => { if (used) b.off = true; else s.bills = s.bills.filter((x) => x !== b); });
      toast('已删除'); return true;
    },
    onSubmit: (fd) => {
      const name = readName(fd, db.settings.bills.filter((x) => x !== b && !x.off).map((x) => x.name), '账单名字');
      if (!name) return false;
      const amount = readMoney(fd, 'amount');
      if (amount === undefined) return false;
      if (amount === null) { toast('请填金额'); return false; }
      const account = fd.get('account');
      const v = { name, amount, account, method: accMethod(accByKey(account)) || 'debit', variable: fd.has('variable'), toReserve: fd.has('toReserve') };
      change((s) => { if (b) Object.assign(b, v); else s.bills.push({ key: slug(name, new Set(s.bills.map((x) => x.key))), ...v }); });
      toast(b ? '已更新' : `已添加 ${name}`);
      return true;
    },
  });
}
const ACC_TYPES = [['debit', '银行户口'], ['cash', '现金'], ['tng', '电子钱包'], ['cc', '信用卡']];
const accUsed = (key) => live().some((e) => entryAccount(e) === key || e.to === key) || liveBalances().some((b) => b.account === key);
function addBalance(key, amount) { const t = nowIso(); db.balances.push({ id: uid(), date: today(), account: key, amount, createdAt: t, updatedAt: t }); }
function accEdit(key) {
  const a = key ? accByKey(key) : null;
  const used = a && accUsed(a.key);
  const est = a && estimateBalance(a);
  const owe = a && a.kind === 'liability';
  const type = used ? `<div class="muted small" style="margin:-4px 0 12px">类型：${Object.fromEntries(ACC_TYPES)[accMethod(a)]}（已经有记录，不能改）</div>`
    : `<label class="field"><span>类型</span><select class="input" name="type">${ACC_TYPES.map(([k, v]) => `<option value="${k}" ${k === (a ? accMethod(a) : 'debit') ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`;
  openSheet({
    title: a ? (a.off ? '已停用的户口' : '修改户口') : '添加户口',
    body: textField('户口名字', 'name', a && a.name, '例如：Maybank') + type +
      moneyField(a ? (owe ? '现在欠多少（不用改就空着）' : '现在余额（不用改就空着）') : '现在余额（信用卡填欠多少）', 'bal', '', est ? String(est.amount) : ''),
    submit: a && a.off ? '重新启用' : '保存',
    danger: a && !a.off ? (used ? '停用' : '删除') : null,
    onDanger: () => stopAccount(a, used),
    onSubmit: (fd) => {
      const name = readName(fd, db.settings.accounts.filter((x) => x !== a && !x.off).map((x) => x.name), '户口名字');
      if (!name) return false;
      const bal = readMoney(fd, 'bal');
      if (bal === undefined) return false;
      const t = fd.get('type');
      if (a && !used && t === 'cc' && !a.off && a.kind !== 'liability' && assetAccs().length < 2) { toast('至少要留一个不是信用卡的户口'); return false; }
      const k = a ? a.key : slug(name, new Set(db.settings.accounts.map((x) => x.key)));
      change((s) => {
        const v = { name, ...(t ? { kind: t === 'cc' ? 'liability' : 'asset', method: t } : {}) };
        if (a) { Object.assign(a, v); delete a.off; } else s.accounts.push({ key: k, ...v });
        if (bal !== null) addBalance(k, bal);
      });
      toast(a ? '已更新' : `已添加 ${name}`);
      return true;
    },
  });
}
// An account with records is only hidden, so its records and balance stay where they are.
function stopAccount(a, used) {
  if (a.kind !== 'liability' && assetAccs().length < 2) { toast('至少要留一个户口'); return false; }
  const bills = db.settings.bills.filter((b) => !b.off && billAccount(b) === a.key);
  const est = estimateBalance(a);
  const lines = [`${used ? '停用' : '删除'}「${a.name}」？`];
  if (used) lines.push('以前的记录和余额都会保留，随时可以重新启用。');
  if (est && est.amount) lines.push(`这个户口还有 ${money(est.amount)}${a.kind === 'liability' ? ' 欠款' : ''}，会继续算在净资产里。`);
  if (bills.length) lines.push(`${bills.length} 项账单（${bills.map((b) => b.name).join('、')}）会改成从别的户口付，请到账单页检查。`);
  if (salaryAcc() === a.key) lines.push('薪水会改进别的户口。');
  if (!confirm(lines.join('\n\n'))) return false;
  change((s) => {
    if (used) a.off = true; else s.accounts = s.accounts.filter((x) => x !== a);
    for (const b of bills) { b.account = defaultBank(); b.method = accMethod(accByKey(b.account)); }
    if (s.salaryAccount === a.key) s.salaryAccount = '';
    if (s.reserveAccount === a.key) s.reserveAccount = '';
  });
  toast(used ? '已停用' : '已删除');
  return true;
}
function debtEdit(key) {
  const d = key ? debts().find((x) => x.key === key) : null;
  const used = d && debtPays(d.key).length;
  openSheet({
    noAutofocus: true,
    title: d ? '修改欠款' : '添加欠款',
    body: textField('欠谁', 'name', d && d.name, '例如：爸爸') + moneyField('原本欠多少', 'amount', d ? d.amount : '') +
      `<label class="field"><span>目标还清月份（可以空着）</span><input class="input" type="month" name="due" value="${esc(d ? d.due || '' : '')}"></label>`,
    danger: d ? '删除' : null,
    onDanger: () => {
      if (!confirm(`删除欠款「${d.name}」？${used ? '\n\n已经还的记录会保留。' : ''}`)) return false;
      change((s) => { if (used) d.off = true; else s.debts = s.debts.filter((x) => x !== d); });
      toast('已删除'); return true;
    },
    onSubmit: (fd) => {
      const name = readName(fd, debts().filter((x) => x !== d).map((x) => x.name), '欠谁');
      if (!name) return false;
      const amount = readMoney(fd, 'amount');
      if (amount === undefined) return false;
      if (!amount) { toast('请填金额'); return false; }
      const v = { name, amount, due: fd.get('due') || '' };
      change((s) => { if (d) Object.assign(d, v); else s.debts.push({ key: slug(name, new Set(s.debts.map((x) => x.key))), ...v }); });
      toast(d ? '已更新' : `已添加 ${name}`);
      return true;
    },
  });
}
// Moves records to a renamed category or reserve item.
function renameIn(type, from, to) {
  const t = nowIso();
  for (const e of db.entries) if (e.type === type && e.category === from) { e.category = to; e.updatedAt = t; }
}
function resEdit(i) {
  const items = db.settings.reserveItems;
  const r = i === undefined ? null : items[+i];
  openSheet({
    noAutofocus: true,
    title: r ? '修改预留项目' : '添加预留项目',
    body: textField('项目', 'name', r && r.name, '例如：路税') + moneyField('大概多少', 'amount', r ? r.amount : '') +
      `<label class="field"><span>几月要付</span><select class="input" name="month">${['待定', ...Array.from({ length: 12 }, (_, k) => String(k + 1))].map((m) => `<option value="${m}" ${r && String(r.month) === m ? 'selected' : ''}>${m === '待定' ? '待定' : m + '月'}</option>`).join('')}</select></label>`,
    danger: r ? '删除' : null,
    onDanger: () => {
      if (!confirm(`删除「${r.name}」？\n\n已经花的记录会保留。`)) return false;
      change((s) => { s.reserveItems = items.filter((x) => x !== r); });
      toast('已删除'); return true;
    },
    onSubmit: (fd) => {
      const name = readName(fd, items.filter((x) => x !== r && !(r && x.name === r.name)).map((x) => x.name), '项目');
      if (!name) return false;
      const amount = readMoney(fd, 'amount');
      if (amount === undefined) return false;
      const v = { name, month: fd.get('month'), amount: amount || 0 };
      change(() => {
        if (!r) return items.push(v);
        if (r.name !== name && !items.some((x) => x !== r && x.name === r.name)) renameIn('reserve', r.name, name);
        Object.assign(r, v);
      });
      toast(r ? '已更新' : `已添加 ${name}`);
      return true;
    },
  });
}
function resAccount() {
  openSheet({
    title: '预留的钱放哪个户口',
    body: `<label class="field"><span>户口</span><select class="input" name="acc"><option value="">没有分开放</option>${assetAccs().map((a) => `<option value="${esc(a.key)}" ${a.key === reserveAcc() ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
      <div class="muted small" style="margin-bottom:12px">以后“存进年度预留”的账单记为已付时，钱会加到这个户口。</div>`,
    onSubmit: (fd) => { change((s) => { s.reserveAccount = fd.get('acc'); }); toast('已保存'); return true; },
  });
}
function catEdit(i) {
  const cats = db.settings.dailyCategories;
  const c = i === undefined ? null : cats[+i];
  openSheet({
    title: c ? '修改分类' : '添加分类',
    body: textField('分类名字', 'name', c, '例如：宠物'),
    danger: c && cats.length > 1 ? '删除' : null,
    onDanger: () => {
      if (!confirm(`删除分类「${c}」？\n\n以前的记录会保留这个分类。`)) return false;
      change((s) => { s.dailyCategories = cats.filter((x) => x !== c); });
      toast('已删除'); return true;
    },
    onSubmit: (fd) => {
      const name = readName(fd, cats.filter((x) => x !== c), '分类名字');
      if (!name) return false;
      change(() => { if (c === null) cats.push(name); else if (c !== name) { cats[+i] = name; renameIn('daily', c, name); } });
      toast(c ? '已更新' : `已添加 ${name}`);
      return true;
    },
  });
}

// ---------- first-time setup (4 steps) ----------
const BANKS = ['Maybank', 'Public Bank', 'CIMB', 'RHB', 'Hong Leong', 'AmBank', 'UOB'];
const COMMON_BILLS = ['房贷', '房租', '车贷', '电费', '水费', '网络', '手机费', '保险', '家用', '学费', '车油', '订阅', '存款'];
const VARIES = new Set(['电费', '水费', '车油']);
function startSetup() {
  ui.setup = db.meta.setupDraft || {
    step: 1, income: '', day: db.settings.cycleDay, daily: '', bills: [], n: 0,
    accs: activeAccs().map((a) => ({ id: a.key, key: a.key, name: a.name, m: accMethod(a), bal: '' })),
  };
  ui.tab = 'setup';
  render();
}
const setupBillsTotal = () => r2(ui.setup.bills.reduce((a, b) => a + (parseAmount(b.amount) || 0), 0));
VIEWS.setup = () => {
  const d = ui.setup;
  const addChips = (names, kind) => `<div class="chips">${names.map((n) => `<button type="button" class="chip" data-action="setupAdd" data-kind="${kind}" data-value="${esc(n)}">＋ ${esc(n)}</button>`).join('')}</div>`;
  const has = (list) => new Set(list.map((x) => x.name));
  let title, sub, body;
  if (d.step === 1) {
    title = '先从收入开始'; sub = '知道每个月有多少钱进来，才能算还剩多少。';
    body = moneyField('每月到手收入', 'income', d.income) + `<label class="field"><span>几号发薪（每个月从这天开始算）</span><select class="input" name="day">${dayOptions(d.day)}</select></label>`;
  } else if (d.step === 2) {
    title = '你有哪些户口？'; sub = '填现在的余额，以后记账会自动加减。不记得可以先空着。';
    body = `<div class="set-rows">${d.accs.map((a) => `<div class="set-row" data-id="${esc(a.id)}"><input class="input" name="name" value="${esc(a.name)}" aria-label="户口名字" maxlength="40"><div class="amount-wrap"><input class="input money-in" name="val" inputmode="decimal" value="${esc(a.bal)}" placeholder="${a.m === 'cc' ? '欠多少' : '余额'}" aria-label="${esc(a.name)} ${a.m === 'cc' ? '欠多少' : '余额'}"></div><button type="button" class="x" data-action="setupDel" aria-label="删除${esc(a.name)}">×</button></div>`).join('')}</div>
      <div class="muted small set-label">点一下加进来</div>${addChips([...BANKS, '信用卡', '其他银行', '电子钱包'].filter((n) => !has(d.accs).has(n)), 'acc')}`;
  } else if (d.step === 3) {
    title = '每个月固定要付什么？'; sub = '点一下加进来，填大概的金额。';
    const opts = (cur) => d.accs.map((a) => `<option value="${esc(a.id)}" ${a.id === cur ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
    body = `<div class="set-rows">${d.bills.map((b) => `<div class="set-row" data-id="${esc(b.id)}"><input class="input" name="name" value="${esc(b.name)}" aria-label="账单名字" maxlength="40"><div class="amount-wrap"><input class="input money-in" name="val" inputmode="decimal" value="${esc(b.amount)}" placeholder="金额" aria-label="${esc(b.name)} 金额"></div><button type="button" class="x" data-action="setupDel" aria-label="删除${esc(b.name)}">×</button><label class="set-from">从 <select name="acc" class="mini-select">${opts(b.acc)}</select> 付</label></div>`).join('')}</div>
      <div class="muted small set-label">常见账单</div>${addChips([...COMMON_BILLS.filter((n) => !has(d.bills).has(n)), '其他'], 'bill')}`;
  } else {
    const inc = parseAmount(d.income) || 0, tot = setupBillsTotal(), left = r2(inc - tot);
    title = '日常想花多少？'; sub = '吃饭、买菜、打油、娱乐这些，每个月最多花多少。';
    body = `<div class="kv" style="margin-bottom:14px"><span>收入</span><span class="v">${money(inc)}</span><span>账单</span><span class="v">−${money(tot)}</span><span class="total">剩下</span><span class="v total ${left < 0 ? 'up' : ''}">${money(left)}</span></div>
      ${moneyField('每月日常预算', 'daily', d.daily, left > 0 ? String(left) : '')}<div class="muted small">空着就用剩下的全部。想存钱就填少一点。</div>`;
  }
  return `<form data-form="setup" autocomplete="off" class="setup-form">
    <div class="set-progress" role="img" aria-label="第 ${d.step} 步，共 4 步">${[1, 2, 3, 4].map((i) => `<i class="${i <= d.step ? 'on' : ''}"></i>`).join('')}</div>
    <h2 class="set-title">${title}</h2><p class="muted set-sub">${sub}</p>
    <section class="card">${body}</section>
    <div class="sheet-actions">${d.step > 1 ? '<button type="button" class="btn ghost" data-action="setupBack">上一步</button>' : ''}<button class="btn" type="submit">${d.step === 4 ? '完成' : '下一步'}</button></div>
    <button type="button" class="text-btn" data-action="setupSkip">跳过这一步</button>
    ${d.step === 1 ? `<label class="text-btn">我有 Sparefish 备份，直接恢复<input type="file" data-import="any" hidden></label><button type="button" class="text-btn" data-action="setupLater">以后再设置，先看看</button>` : ''}
  </form>`;
};
// Copies what is on screen into the draft.
function setupRead() {
  const d = ui.setup, f = $('[data-form="setup"]');
  if (d.step === 1) { d.income = f.income.value.trim(); d.day = +f.day.value; }
  if (d.step === 4) d.daily = f.daily.value.trim();
  f.querySelectorAll('.set-row').forEach((row) => {
    const x = (d.step === 2 ? d.accs : d.bills).find((i) => i.id === row.dataset.id);
    x.name = row.querySelector('[name="name"]').value.trim();
    x[d.step === 2 ? 'bal' : 'amount'] = row.querySelector('[name="val"]').value.trim();
    if (d.step === 3) x.acc = row.querySelector('[name="acc"]').value;
  });
}
function setupCheck() {
  const d = ui.setup;
  const bad = (v) => v !== '' && (parseAmount(v) == null || parseAmount(v) < 0);
  const dup = (list) => { const n = list.map((x) => x.name); return n.find((x, i) => n.indexOf(x) !== i); };
  if (d.step === 1) return !d.income ? '请填收入，或者按“跳过这一步”' : bad(d.income) ? '收入的金额不对' : '';
  if (d.step === 4) return bad(d.daily) ? '金额不对，请检查' : '';
  const list = d.step === 2 ? d.accs : d.bills;
  if (list.some((x) => !x.name)) return '有一项还没填名字';
  if (dup(list)) return `「${dup(list)}」重复了，请改名字`;
  const wrong = list.find((x) => bad(d.step === 2 ? x.bal : x.amount));
  if (wrong) return `${wrong.name} 的金额不对`;
  if (d.step === 2 && !d.accs.some((a) => a.m !== 'cc')) return '至少要有一个不是信用卡的户口';
  const empty = d.step === 3 && d.bills.find((b) => !b.amount);
  return empty ? `${empty.name} 还没填金额` : '';
}
function setupGo(step) { ui.setup.step = step; db.meta.setupDraft = ui.setup; save(); render(); }
function setupNext() {
  setupRead();
  const msg = setupCheck();
  if (msg) return toast(msg);
  if (ui.setup.step < 4) setupGo(ui.setup.step + 1); else setupFinish();
}
function setupSkip() {
  const d = ui.setup;
  if (d.step === 1) d.income = '';
  if (d.step === 2) d.accs = activeAccs().map((a) => ({ id: a.key, key: a.key, name: a.name, m: accMethod(a), bal: '' }));
  if (d.step === 3) d.bills = [];
  if (d.step === 4) { d.daily = ''; return setupFinish(); }
  setupGo(d.step + 1);
}
function setupAdd(el) {
  setupRead();
  const d = ui.setup, v = el.dataset.value, id = `n${++d.n}`;
  if (el.dataset.kind === 'acc') d.accs.push({ id, name: v === '其他银行' ? '' : v, m: v === '信用卡' ? 'cc' : v === '电子钱包' ? 'tng' : 'debit', bal: '' });
  else d.bills.push({ id, name: v === '其他' ? '' : v, amount: '', variable: VARIES.has(v), acc: (d.accs.find((a) => a.m === 'debit') || d.accs[0] || {}).id });
  render(true);
  const row = document.querySelector(`.set-row[data-id="${id}"]`);
  row.querySelector(row.querySelector('[name="name"]').value ? '[name="val"]' : '[name="name"]').focus();
}
function setupDel(el) {
  setupRead();
  const d = ui.setup, id = el.closest('.set-row').dataset.id, k = d.step === 2 ? 'accs' : 'bills';
  d[k] = d[k].filter((x) => x.id !== id);
  render(true);
}
function setupFinish() {
  const d = ui.setup;
  change((s) => {
    const keyOf = {}, taken = new Set(s.accounts.map((a) => a.key));
    for (const a of activeAccs()) {
      if (d.accs.some((x) => x.key === a.key)) continue;
      if (accUsed(a.key)) a.off = true; else s.accounts = s.accounts.filter((x) => x !== a);
    }
    for (const x of d.accs) {
      const old = x.key && accByKey(x.key);
      const key = old ? old.key : slug(x.name, taken);
      if (old) old.name = x.name; else s.accounts.push({ key, name: x.name, kind: x.m === 'cc' ? 'liability' : 'asset', method: x.m });
      keyOf[x.id] = key;
      if (x.bal !== '') addBalance(key, parseAmount(x.bal));
    }
    const billKeys = new Set(s.bills.map((b) => b.key));
    for (const b of d.bills) {
      const account = keyOf[b.acc] || defaultBank();
      s.bills.push({ key: slug(b.name, billKeys), name: b.name, amount: parseAmount(b.amount), account, method: accMethod(accByKey(account)), variable: !!b.variable, toReserve: false });
    }
    s.income = parseAmount(d.income) || 0; s.cycleDay = d.day;
    s.dailyBudget = d.daily === '' ? null : parseAmount(d.daily);
  });
  db.meta.budgetAsked = true;
  setupDone('设置好了，按 ＋ 记第一笔');
}
function setupDone(msg) {
  db.meta.onboarded = true; delete db.meta.setupDraft; ui.setup = null; save();
  ui.tab = 'daily'; ui.homeMonth = null; ui.billMonth = ui.sumMonth = thisMonth();
  render(); if (msg) toast(msg);
}

// ---------- sheet (bottom dialog) ----------
const sheet = $('#sheet');
let sheetHandlers = {};
let wantMore = false; // the sheet was submitted with “再记一笔”
function openSheet({ title, body, submit = '保存', onSubmit, danger, onDanger, more, onMore, noAutofocus }) {
  sheet.classList.remove('keypad-sheet');
  sheet.innerHTML = `<form class="sheet-body" data-form="sheet" autocomplete="off" tabindex="-1">
    <div class="sheet-head"><h3>${esc(title)}</h3><button type="button" class="icon-btn" data-action="sheetClose" aria-label="关闭">✕</button></div>
    ${body}
    ${submit ? `<div class="sheet-actions">${danger ? `<button type="button" class="btn danger" data-action="sheetDanger">${esc(danger)}</button>` : ''}${more ? `<button type="button" class="btn ghost" data-action="sheetMore">${esc(more)}</button>` : ''}<button class="btn" type="submit">${esc(submit)}</button></div>` : ''}
  </form>`;
  sheetHandlers = { onSubmit, onDanger, onMore };
  wantMore = false;
  if (!sheet.open) sheet.showModal();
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
    body: amountField(e.amount) + catField +
      `<label class="field"><span>${e.type === 'ccpay' ? '从哪个户口还' : '从哪个户口付'}</span>${accountSelect('account', entryAccount(e), e.type === 'ccpay')}</label>` +
      (e.type === 'ccpay' ? ccTargetField(ccTarget(e)) : '') + commonFields(e) + (e.type === 'bill' ? billLink(e.category) : ''),
    danger: '删除',
    onDanger: () => { if (confirm('确定删除这笔记录？')) { deleteEntry(id); toast('已删除'); return true; } return false; },
    onSubmit: (fd) => {
      const c = readCommon(fd);
      if (!c) return false;
      const n = Object.assign({}, e, c);
      if (fd.has('category')) n.category = fd.get('category');
      if (fd.has('account')) { n.account = fd.get('account'); n.method = e.type === 'ccpay' ? '' : accMethod(accByKey(n.account)); }
      if (fd.has('to')) n.to = fd.get('to');
      upsertEntry(n);
      toast('已更新');
      return true;
    },
  });
}

const billLink = (key) => ((billByKey(key) || { off: true }).off ? '' : `<button type="button" class="text-btn left" data-action="billEdit" data-key="${esc(key)}">修改或删除这项账单（名字、预算、户口）</button>`);
function openBill(key) {
  const ym = ui.billMonth;
  const e = billEntry(key, ym);
  const b = planOf(ym).bills.find((x) => x.key === key) || billByKey(key);
  if (!b && !e) return;
  if (e) return editEntry(e.id);
  openSheet({
    title: `${b.name} · ${ymLabel(ym)}`,
    body: amountField(b.amount) + `<div class="muted small" style="margin:-6px 0 12px">预算 ${money(b.amount)}${b.variable ? '，这项金额会变，请填实际金额' : ''}</div>` +
      (billAccount(b) !== salaryAcc() && accMethod(accByKey(billAccount(b))) === 'debit'
        ? `<div class="muted small" style="margin:-6px 0 12px">这项从 ${esc(accShort(billAccount(b)))} 扣。记得先用“转账”把钱从 ${esc(accShort(salaryAcc()))} 转过去（转账不算开销）。</div>` : '') +
      `<label class="field"><span>从哪个户口付</span>${accountSelect('account', billAccount(b))}</label>` + commonFields({}) + billLink(key),
    submit: '记为已付',
    onSubmit: (fd) => {
      const c = readCommon(fd);
      if (!c) return false;
      const a = fd.get('account');
      upsertEntry({ id: uid(), type: 'bill', month: ym, category: key, account: a, method: accMethod(accByKey(a)), ...c });
      toast(`${b.name} 已付 ${money(c.amount)}`);
      maybeAskStart(b.toReserve ? [a, reserveAcc()] : a);
      return true;
    },
  });
}

function payFixed() {
  const ym = ui.billMonth;
  const list = billsIn(ym).filter((b) => !b.variable && !billEntry(b.key, ym));
  if (!list.length) return;
  if (!confirm(`把这些按预算记为已付？\n\n${list.map((b) => `${b.name}  ${money(b.amount)}`).join('\n')}`)) return;
  const date = dateInMonth(ym);
  const used = new Set();
  for (const b of list) {
    const a = billAccount(b);
    used.add(a);
    upsertEntry({ id: uid(), type: 'bill', month: ym, category: b.key, account: a, method: accMethod(accByKey(a)), amount: r2(b.amount), date, note: '' });
  }
  toast(`已记 ${list.length} 项`);
  render(true);
  maybeAskStart([...used]);
}

// Only shown when there's more than one credit card.
function ccTargetField(cur) {
  const cards = db.settings.accounts.filter((a) => a.kind === 'liability' && (!a.off || a.key === cur));
  if (cards.length < 2) return '';
  return `<label class="field"><span>还哪张卡</span><select class="input" name="to">${cards.map((a) => `<option value="${esc(a.key)}" ${a.key === cur ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>`;
}
function ccPay() {
  openSheet({
    title: '记录还信用卡',
    body: amountField('') + `<div class="muted small" style="margin:-6px 0 12px">填信用卡账单的金额。这笔不算开销：户口少了，信用卡欠款也少了。</div>` +
      `<label class="field"><span>从哪个户口还</span>${accountSelect('account', defaultBank(), true)}</label>` + ccTargetField(ccTarget({})) +
      commonFields({ date: dateInMonth(ui.billMonth) }),
    onSubmit: (fd) => {
      const c = readCommon(fd);
      if (!c) return false;
      const a = fd.get('account');
      const to = fd.get('to') || ccTarget({});
      upsertEntry({ id: uid(), type: 'ccpay', category: '还信用卡', account: a, to, method: '', ...c });
      toast('已记录还款');
      maybeAskStart([a, to]);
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
      amountField(items[0] ? items[0].amount : '') + `<label class="field"><span>从哪个户口付</span>${accountSelect('account', reserveAcc() || defaultBank())}</label>` + commonFields({}),
    onSubmit: (fd) => {
      const c = readCommon(fd);
      if (!c) return false;
      const a = fd.get('account');
      upsertEntry({ id: uid(), type: 'reserve', category: fd.get('category'), account: a, method: accMethod(accByKey(a)), ...c });
      toast('已记录');
      maybeAskStart(a);
      return true;
    },
  });
}

function updateBalances() {
  const accs = activeAccs();
  if (!accs.length) return toast('先去户口页添加户口');
  openSheet({
    title: '更新余额',
    body: `<div class="muted small" style="margin-bottom:12px">打开银行 app，把现在的余额填进来。信用卡填欠多少（正数）。不想更新的就留空。</div>` +
      accs.map((a) => { const b = estimateBalance(a); return `<label class="field"><span>${esc(a.name)}${a.kind === 'liability' ? '（欠款）' : ''}${b ? ` · ${b.n ? '现在估计' : '上次'} ${money(b.amount)}` : ''}</span><div class="amount-wrap"><input class="input" style="padding-left:52px" name="acc_${esc(a.key)}" inputmode="decimal" placeholder="${b ? b.amount : ''}"></div></label>`; }).join('') +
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

function slug(name, taken) {
  let base = String(name).trim() || 'item';
  let k = base, i = 2;
  while (taken.has(k)) k = `${base}-${i++}`;
  taken.add(k);
  return k;
}
// ---------- CSV ----------
// account = balance account, or a transfer's source; to_account = a transfer's destination
const CSV_COLS = ['record', 'id', 'type', 'date', 'month', 'category', 'amount', 'method', 'note', 'account', 'to_account', 'created_at', 'updated_at', 'deleted'];
function csvCell(v) { return '"' + String(v ?? '').replace(/"/g, '""') + '"'; }
function toCsv() {
  const lines = [CSV_COLS.join(',')];
  for (const e of db.entries) {
    lines.push([ 'entry', e.id, e.type, e.date, e.type === 'bill' ? e.month : ymOf(e.date), e.category, e.amount, e.method, e.note, e.account || '', e.to || '', e.createdAt, e.updatedAt, e.deleted ? 1 : 0 ].map(csvCell).join(','));
  }
  for (const b of db.balances) {
    lines.push([ 'balance', b.id, '', b.date, ymOf(b.date), '', b.amount, '', '', b.account, '', b.createdAt, b.updatedAt, b.deleted ? 1 : 0 ].map(csvCell).join(','));
  }
  lines.push(['settings', 'settings', '', today(), '', '', '', '', JSON.stringify(db.settings), '', '', '', '', ''].map(csvCell).join(','));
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
  let added = 0, updated = 0, settings = '';
  for (const r of rows) {
    if (r.record === 'settings') { settings = r.note; continue; } // the settings travel in the backup too
    if (!r.id) continue;
    const isEntry = r.record === 'entry';
    const list = isEntry ? db.entries : db.balances;
    const obj = isEntry
      ? { id: r.id, type: r.type, date: r.date, category: r.category, amount: r2(r.amount), method: r.method, note: r.note, createdAt: r.created_at, updatedAt: r.updated_at, ...(r.type === 'bill' ? { month: r.month } : {}), ...(r.account ? { account: r.account } : {}), ...(r.to_account ? { to: r.to_account } : {}) }
      : { id: r.id, date: r.date, account: r.account, amount: r2(r.amount), createdAt: r.created_at, updatedAt: r.updated_at };
    if (r.deleted === '1') obj.deleted = true;
    const i = list.findIndex((x) => x.id === r.id);
    if (i < 0) { list.push(obj); added++; }
    else if ((r.updated_at || '') > (list[i].updatedAt || '')) { list[i] = obj; updated++; }
  }
  save();
  return { added, updated, total: rows.length, settings };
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
  db.meta.exportPending = nowIso(); save(); render(true);
  if (await shareOrDownload(`记账备份-${stamp()}.csv`, toCsv(), 'text/csv')) markExported();
}
async function exportSettings() {
  await shareOrDownload(`记账设置-${stamp()}.json`, JSON.stringify({ app: 'family-ledger', settings: db.settings }, null, 2), 'application/json');
}
// quiet: restoring a backup on a phone that isn't set up yet, so there is nothing to confirm
function applySettingsText(text, quiet) {
  let obj;
  try { obj = JSON.parse(String(text).replace(/^﻿/, '').trim()); }
  catch (e) { throw new Error('内容不是正确的设置格式（JSON）。请确认整个文件都复制了。'); }
  const s = obj.settings || obj;
  if (!Array.isArray(s.bills)) throw new Error('这不是设置文件（找不到账单项目）');
  if (!quiet && !confirm(`用这个设置替换现在的？（记录不会被删除）\n\n收入 ${money(s.income || 0)}，${s.bills.length} 项账单，${(s.accounts || []).length} 个户口`)) return false;
  const was = isSetUp() ? db.settings : null;
  const next = normalize({ settings: structuredClone(s) }).settings;
  const use = (now) => {
    // an older file doesn't know these yet: keep what this phone has
    if (now) for (const k of ['cycleDay', 'dailyBudget', 'plans']) if (!(k in s)) next[k] = now[k];
    // keep accounts and bills that have records, or their records would belong to nothing
    if (now) {
      for (const a of now.accounts) if (!next.accounts.some((x) => x.key === a.key) && accUsed(a.key)) next.accounts.push({ ...a, off: true });
      for (const b of now.bills) if (!next.bills.some((x) => x.key === b.key) && live().some((e) => e.type === 'bill' && e.category === b.key)) next.bills.push({ ...b, off: true });
    }
  };
  if (was) change(use); else use(null);
  db.settings = next;
  cleanupSettings();
  db.meta.onboarded = true; delete db.meta.setupDraft;
  ui.homeMonth = null; ui.billMonth = ui.sumMonth = thisMonth();
  if (ui.tab === 'setup') ui.tab = 'daily';
  save(); toast('设置已导入'); render();
  return true;
}
function pasteSettings() {
  openSheet({
    title: '贴上设置内容',
    body: `<div class="muted small" style="margin-bottom:10px">在 Google Drive 打开设置文件 → 全选 → 复制，再贴在下面。</div>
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
    if (/^\s*\{/.test(text.replace(/^\uFEFF/, ''))) { applySettingsText(text); return; }
    const r = mergeCsv(text);
    if (!r.total) throw new Error('这不是 Sparefish 的备份文件');
    // on a phone that isn't set up yet, the backup brings its settings along
    const restored = r.settings && !isSetUp() && applySettingsText(r.settings, true);
    runCleanup();
    toast(`${restored ? '设置已恢复，' : ''}新增 ${r.added} 笔，更新 ${r.updated} 笔`); render();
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
  tab: (el) => { ui.tab = el.dataset.tab; ui.homeMonth = null; render(); if (ui.tab === 'search') $('#q').focus(); },
  tag: (el) => { ui.query = ui.query.trim() === el.dataset.value ? '' : el.dataset.value; $('#q').value = ui.query; runSearch(); },
  category: (el) => openCategory(el.dataset.value),
  often: (el) => useFrequent(el.dataset.id),
  sheetMore: () => { wantMore = true; sheet.querySelector('form').requestSubmit(); wantMore = false; },
  edit: (el) => { const e = db.entries.find((x) => x.id === el.dataset.id); if (e && (e.type === 'daily' || e.type === 'transfer' || e.type === 'income')) openAdd(e.id); else editEntry(el.dataset.id); },
  add: (el) => openAdd(null, 'expense', '', { date: el.dataset.date }),
  income: () => openAdd(null, 'income'),
  addMode: (el) => { const f = sheet.querySelector('form'); openAdd(null, el.dataset.mode, f && f.amount ? f.amount.value : ''); },
  debt: (el) => openDebt(el.dataset.key),
  key: (el) => keyPress(el.dataset.key),
  bill: (el) => openBill(el.dataset.key),
  payFixed,
  ccpay: ccPay,
  reserveAdd,
  balances: updateBalances,
  month: (el) => {
    const w = el.dataset.which;
    const to = addMonths(ui[w] || thisMonth(), +el.dataset.step);
    if (w !== 'homeMonth') { ui[w] = to; return render(true); }
    ui.homeMonth = to >= thisMonth() ? null : to;
    render();
  },
  export: doExport,
  exportSaved: markExported,
  exportSettings,
  pasteSettings,
  planIncome, planDaily, resAccount, setupAdd, setupDel,
  budgetKeep: () => { db.meta.budgetAsked = true; save(); render(true); },
  billEdit: (el) => billEdit(el.dataset.key),
  accEdit: (el) => accEdit(el.dataset.key),
  debtEdit: (el) => debtEdit(el.dataset.key),
  resEdit: (el) => resEdit(el.dataset.i),
  catEdit: (el) => catEdit(el.dataset.i),
  catUp: (el) => { const i = +el.dataset.i; change((s) => { const c = s.dailyCategories; [c[i - 1], c[i]] = [c[i], c[i - 1]]; }); render(true); },
  setupStart: startSetup,
  setupBack: () => { setupRead(); setupGo(ui.setup.step - 1); },
  setupSkip,
  setupLater: () => setupDone(''),
  wipe: () => {
    if (prompt('这会删除这部手机上的所有记录和设置，不能恢复。确定的话请输入：删除') !== '删除') return;
    localStorage.removeItem(KEY); db = load(); ui.homeMonth = null; ui.billMonth = ui.sumMonth = thisMonth(); startSetup(); toast('已清除');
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
    if (group === 'acc') ui.account = chip.dataset.value;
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
  if (kind === 'setup') {
    setupNext();
  } else if (kind === 'sheet') {
    const again = wantMore ? sheetHandlers.onMore : null;
    wantMore = false;
    const ok = sheetHandlers.onSubmit ? sheetHandlers.onSubmit(new FormData(form), form) : true;
    if (ok !== false) { closeSheet(); render(true); if (again) again(); }
  }
});
document.addEventListener('input', (ev) => { if (ev.target.id === 'q') { ui.query = ev.target.value; runSearch(); } });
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
runCleanup();
if (!isSetUp() && !db.meta.onboarded && !db.entries.length) startSetup(); else render();
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch((e) => console.warn('sw', e));
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
}
window.ledgerDebug = { get db() { return db; }, ui, render, mergeCsv, toCsv, parseCsv, projectedLeft, reserveBalance, netWorth, ccSpending, dailyBudget, estimateBalance, planOf };
