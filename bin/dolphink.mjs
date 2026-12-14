#!/usr/bin/env node
/* dolphink4agent CLI —— Node 18+ 零依赖（内置 fetch/FormData/Blob）。
   所有请求带 X-Device-Mac + Authorization: Bearer <配对令牌>；令牌是全权凭证，不要打印到日志或贴进对话。 */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const VERSION = '0.1.0';
const DEFAULT_BASE_URL = 'https://dolphink.fun/dolphink';
const CONFIG_DIR = process.env.DOLPHINK_SHELF_HOME || path.join(os.homedir(), '.dolphink-shelf');
const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json');

const MAX_BOOK_BYTES = 20 * 1024 * 1024;   // 与服务端智能体通道一致
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;  // 屏保图上限
/* 图片类书籍要过 OCR，不对智能体开放 */
const BOOK_EXTS = ['txt', 'md', 'markdown', 'pdf', 'epub', 'docx', 'html', 'htm', 'mobi', 'azw3', 'azw', 'csv', 'json', 'xml'];
const REFRESH_PAGES = [10, 20, 30, 40, 50, 60];
const BOOL_FLAGS = new Set(['json', 'once', 'help', 'version']);

if (typeof fetch !== 'function' || typeof FormData !== 'function') {
  console.error('需要 Node 18 或更高版本（内置 fetch/FormData）。当前：' + process.version);
  process.exit(1);
}
/* Node 18 的 fetch 会打 ExperimentalWarning，污染给 agent 看的输出 */
process.removeAllListeners('warning');
process.on('warning', w => {
  if (w.name === 'ExperimentalWarning' && /fetch/i.test(w.message)) return;
  console.error(w.stack || String(w));
});

/* ---------- 基础工具 ---------- */
const out = s => console.log(s);
function die(msg, code = 1) { console.error(msg); process.exit(code); }

function parseArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    if (eq > 0) { flags[a.slice(2, eq)] = a.slice(eq + 1); continue; }
    const key = a.slice(2);
    const next = argv[i + 1];
    if (BOOL_FLAGS.has(key) || next === undefined || next.startsWith('--')) flags[key] = true;
    else { flags[key] = next; i++; }
  }
  return { flags, pos };
}

/* 取字符串型 flag；没传返回 null，传了但没给值（--x 后直接跟别的 flag）报错 */
function flagStr(flags, key) {
  const v = flags[key];
  if (v === undefined) return null;
  if (v === true) die(`--${key} 需要一个值`);
  return String(v);
}

function toInt(v) {
  if (v === '' || v === null || v === undefined || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
}

function parseBool(v) {
  const s = String(v).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(s)) return true;
  if (['false', '0', 'no', 'off'].includes(s)) return false;
  die(`需要 true 或 false，收到：${v}`);
}

function normalizeMac(input) {
  const hex = String(input || '').trim().replace(/[:-]/g, '').toUpperCase();
  if (!/^[0-9A-F]{12}$/.test(hex)) return null;
  return hex.match(/.{2}/g).join(':');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

function fmtBytes(n) {
  if (!Number.isFinite(n)) return '-';
  if (n < 1024) return n + 'B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + 'KB';
  return (n / 1024 / 1024).toFixed(1) + 'MB';
}

function fmtSec(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h && m) return `${h}小时${m}分`;
  if (h) return `${h}小时`;
  if (m) return `${m}分钟`;
  return `${s}秒`;
}

function fmtTime(v) {
  if (!v) return '-';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const fmtPct = p => (Number.isFinite(p) ? Math.round(p * 100) + '%' : '-');
const truncate = (s, n) => (s && s.length > n ? s.slice(0, n) + '…' : s || '');

/* ---------- 配置 ---------- */
async function loadConfig({ required = true } = {}) {
  let raw;
  try {
    raw = await fs.readFile(CONFIG_PATH, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') die(`读取配置失败：${CONFIG_PATH}（${e.message}）`);
    if (!required) return null;
    die('尚未初始化。请先在网页端「设备」页生成智能体接入令牌，然后运行：\n  dolphink init --mac <设备MAC> --token <令牌>');
  }
  let cfg;
  try { cfg = JSON.parse(raw); } catch { die(`配置文件损坏：${CONFIG_PATH}，请删除后重新 init`); }
  if (!cfg.mac || !cfg.token) die(`配置文件缺少 mac/token：${CONFIG_PATH}，请重新 init`);
  if (!cfg.baseUrl) cfg.baseUrl = DEFAULT_BASE_URL;
  return cfg;
}

async function saveConfig(cfg) {
  await fs.mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  await fs.writeFile(CONFIG_PATH, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  await fs.chmod(CONFIG_PATH, 0o600).catch(() => {});
}

/* ---------- HTTP ---------- */
class ApiError extends Error {
  constructor(status, message, hint) { super(message); this.status = status; this.hint = hint; }
}

function hintFor(status, msg) {
  if (status === 401) return '配对令牌无效、已撤销或已过期。请到网页端「设备」页重新生成令牌，再运行 dolphink init。';
  if (status === 403) {
    return /解绑/.test(msg)
      ? '设备已解绑，令牌已失效。请先在网页端重新绑定设备，再重新生成令牌。'
      : '该操作未对智能体开放，请在网页端完成。';
  }
  if (status === 413) return '超过智能体通道上限（书 20MB / 文本 512KB / 屏保图 10MB），请到网页端上传。';
  if (status === 422 && /OCR/.test(msg)) return '扫描版 PDF 需要 OCR，请到网页端上传并在弹窗中确认。';
  if (status === 429) return '请求太频繁，已被限流。稍等一会儿再试。';
  if (status >= 500) return '服务端出错了，稍后重试；持续失败请联系管理员。';
  return '';
}

async function request(method, apiPath, { cfg, body, form, query, auth = true, timeout = 30000 } = {}) {
  let url = String(cfg.baseUrl).replace(/\/+$/, '') + apiPath;
  if (query) {
    const qs = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null));
    if ([...qs].length) url += '?' + qs;
  }
  const headers = { 'X-Device-Mac': cfg.mac };
  if (auth) headers.Authorization = 'Bearer ' + cfg.token;
  const init = { method, headers, signal: AbortSignal.timeout(timeout) };
  if (form) init.body = form;
  else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(url, init);
  } catch (e) {
    const why = e.name === 'TimeoutError' ? '请求超时' : e.message;
    die(`网络请求失败：${why}\n地址：${url}\n请检查网络，或用 --base-url 指定正确的服务地址。`);
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || `HTTP ${res.status}`;
    throw new ApiError(res.status, msg, hintFor(res.status, msg));
  }
  return data;
}

/* agent 通道统一入口 */
const agent = (cfg, method, p, opts = {}) => request(method, '/api/agent' + p, { cfg, ...opts });

/* ---------- 输出 ---------- */
let JSON_OUT = false;
function emit(data, textFn) {
  if (JSON_OUT) { out(JSON.stringify(data, null, 2)); return; }
  out(textFn(data));
}

/* ---------- init / status / logout ---------- */
async function cmdInit(flags) {
  const macRaw = flagStr(flags, 'mac');
  const token = flagStr(flags, 'token');
  if (!macRaw || !token) die('用法：dolphink init --mac AA:BB:CC:DD:EE:FF --token dlk_ag_xxx [--base-url https://dolphink.fun/dolphink]', 2);
  const mac = normalizeMac(macRaw);
  if (!mac) die(`MAC 格式不对：${macRaw}（应为 AA:BB:CC:DD:EE:FF）`);
  if (!/^dlk_ag_/.test(token)) die('令牌格式不对（应以 dlk_ag_ 开头）。请在网页端「设备」页重新生成。');
  const baseUrl = (flagStr(flags, 'base-url') || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const cfg = { baseUrl, mac, token };

  /* 1) 设备必须已绑定账号（该接口只认 MAC） */
  const st = await request('GET', '/api/device/status', { cfg, auth: false });
  if (!st || st.bound !== true) die(`设备 ${mac} 还没有绑定任何账号。请先在网页端绑定设备，再生成令牌。`);

  /* 2) 令牌必须有效，且属于同一台设备 */
  const me = await agent(cfg, 'GET', '/me');
  if (normalizeMac(me.mac) !== mac) die(`令牌与设备不匹配：令牌属于 ${me.mac}，而你填的是 ${mac}。`);

  cfg.expiresAt = me.expiresAt || null;
  await saveConfig(cfg);
  out([
    `已初始化：设备 ${mac}`,
    `服务地址：${baseUrl}`,
    `令牌到期：${fmtTime(me.expiresAt)}${me.name ? '（' + me.name + '）' : ''}`,
    `配置已写入 ${CONFIG_PATH}（权限 600）`,
    '下一步：dolphink status 确认可用，或 dolphink books list 看书架。',
  ].join('\n'));
}

async function cmdStatus() {
  const cfg = await loadConfig();
  const me = await agent(cfg, 'GET', '/me');
  emit(me, m => {
    const days = m.expiresAt ? Math.ceil((new Date(m.expiresAt).getTime() - Date.now()) / 86400000) : null;
    const lines = [
      `设备：${m.mac}`,
      `服务地址：${cfg.baseUrl}`,
      `令牌：${String(cfg.token).slice(0, 12)}…${m.name ? '（' + m.name + '）' : ''}`,
      `到期：${fmtTime(m.expiresAt)}${days !== null ? `（还剩 ${days} 天）` : ''}`,
      `累计上传：${m.uploadCount ?? 0} 本`,
    ];
    if (days !== null && days <= 7) lines.push('⚠️ 令牌即将过期，建议到网页端重新生成后重新 init。');
    return lines.join('\n');
  });
}

async function cmdLogout() {
  const cfg = await loadConfig({ required: false });
  if (!cfg) return out('本地没有保存任何配置。');
  await fs.rm(CONFIG_PATH, { force: true });
  out(`已删除本地配置（${CONFIG_PATH}）。服务端令牌仍然有效，如需作废请到网页端撤销。`);
}

/* ---------- books ---------- */
async function cmdBooksPush(cfg, pos, flags) {
  const file = pos[0];
  if (!file) die('用法：dolphink books push <文件路径> [--title 书名]', 2);
  const st = await fs.stat(file).catch(() => null);
  if (!st || !st.isFile()) die(`找不到文件：${file}`);
  const ext = path.extname(file).slice(1).toLowerCase();
  if (!BOOK_EXTS.includes(ext)) {
    die(`不支持 .${ext || '未知'} 格式。\n智能体通道支持：${BOOK_EXTS.join(' ')}\n图片类（png/jpg/…）需要 OCR，请到网页端上传。`);
  }
  if (st.size > MAX_BOOK_BYTES) die(`文件 ${fmtBytes(st.size)}（${st.size} 字节）超过 20MB 上限，请到网页端上传。`);

  const title = (flagStr(flags, 'title') || '').trim();
  const name = path.basename(file);   // 走 name 字段避免中文文件名编码问题；服务端书名取文件名去扩展名
  const buf = await fs.readFile(file);
  const form = new FormData();
  form.append('name', name);
  if (title) form.append('title', title);
  form.append('file', new Blob([buf]), name);

  const data = await agent(cfg, 'POST', '/books', { form, timeout: 120000 });
  emit(data, d => {
    if (d.needsOcr) return `《${d.title}》是扫描版 PDF，需要 OCR：智能体通道不支持，请到网页端上传并在弹窗中确认。`;
    return [
      `已加入书架：#${d.id}《${d.title}》${d.format || ''} ${fmtBytes(d.size)}`,
      `状态：${d.status || 'converting'}（后台转换中）`,
      `查看进度：dolphink books status ${d.id}`,
    ].join('\n');
  });
}

async function cmdBooksPushText(cfg, pos, flags) {
  const title = (flagStr(flags, 'title') || '').trim();
  const fromFile = flagStr(flags, 'file');
  let text;
  if (fromFile) {
    text = await fs.readFile(fromFile, 'utf8').catch(() => die(`读不到文件：${fromFile}`));
  } else if (pos.length) {
    text = pos.join(' ');
  } else {
    text = await new Promise((resolve, reject) => {
      let buf = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', c => { buf += c; });
      process.stdin.on('end', () => resolve(buf));
      process.stdin.on('error', reject);
    });
  }
  if (!text || !text.trim()) die('文本内容为空。用法：dolphink books push-text --title 书名 < 内容，或 --file 路径');
  if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) die(`文本 ${fmtBytes(Buffer.byteLength(text, 'utf8'))} 超过 512KB 上限，请拆成多个文件或用 books push 上传。`);

  const data = await agent(cfg, 'POST', '/text', { body: { title: title || undefined, text }, timeout: 60000 });
  emit(data, d => [
    `已加入书架：#${d.id}《${d.title}》`,
    `状态：${d.status || 'converting'}`,
    `查看进度：dolphink books status ${d.id}`,
  ].join('\n'));
}

async function cmdBooksList(cfg, flags) {
  const limit = toInt(flagStr(flags, 'limit')) ?? 30;
  const data = await agent(cfg, 'GET', '/books');
  emit(data, d => {
    const books = d.books || [];
    if (!books.length) return '书架是空的。用 dolphink books push <文件> 推第一本书。';
    const rows = books.slice(0, limit).map(b => {
      const status = b.status || 'ready';
      const extra = status === 'failed' && b.error ? `  失败：${truncate(b.error, 40)}` : '';
      return `#${b.id}  《${truncate(b.title, 30)}》  ${(b.format || '').padEnd(6)} ${status.padEnd(10)} ${fmtPct(b.progress).padStart(4)}  ${fmtBytes(b.size)}${extra}`;
    });
    const more = books.length > limit ? `\n…共 ${books.length} 本，只显示前 ${limit} 本（--limit N 看更多）` : `\n共 ${books.length} 本`;
    return rows.join('\n') + more;
  });
}

async function cmdBooksStatus(cfg, pos, flags) {
  const id = pos[0];
  if (!id) die('用法：dolphink books status <书籍id> [--once]', 2);
  if (!/^\d+$/.test(id)) die(`书籍 id 应为数字：${id}`);
  const once = flags.once === true;
  const timeoutSec = toInt(flagStr(flags, 'timeout')) ?? 600;
  const deadline = Date.now() + timeoutSec * 1000;
  let last = null;
  for (;;) {
    last = await agent(cfg, 'GET', `/books/${id}`);
    const s = last.status || 'ready';
    if (once || s === 'ready' || s === 'failed' || s === 'pending') break;
    if (Date.now() > deadline) break;
    await sleep(3000);
  }
  emit(last, d => {
    const s = d.status || 'ready';
    const head = `#${d.id}《${d.title}》${d.format || ''} ${fmtBytes(d.size)}`;
    if (s === 'ready') return `${head}\n状态：已完成，可以推到设备上读了。`;
    if (s === 'failed') return `${head}\n状态：转换失败${d.error ? '：' + d.error : ''}`;
    if (s === 'pending') return `${head}\n状态：等待网页端确认 OCR（扫描书）。请到网页端上传并在弹窗中确认。`;
    return `${head}\n状态：${s}（仍在转换，可稍后再查）`;
  });
}

/* ---------- screensaver ---------- */
async function readImageForm(file) {
  const st = await fs.stat(file).catch(() => null);
  if (!st || !st.isFile()) die(`找不到图片：${file}`);
  if (st.size > MAX_IMAGE_BYTES) die(`图片 ${fmtBytes(st.size)} 超过 10MB 上限。`);
  const buf = await fs.readFile(file);
  const form = new FormData();
  form.append('image', new Blob([buf]), path.basename(file));
  return form;
}

async function cmdScreensaver(cfg, sub, pos, flags) {
  switch (sub) {
    case 'info': {
      const [ss, conf] = await Promise.all([agent(cfg, 'GET', '/screensaver'), agent(cfg, 'GET', '/config')]);
      emit({ screensaver: ss, config: conf }, () => [
        `要求分辨率：${ss.requiredWidth}×${ss.requiredHeight}`,
        ss.exists ? `当前屏保图：已设置（${fmtBytes(ss.size)}，更新于 ${fmtTime(ss.updatedAt)}）` : '当前屏保图：未设置',
        `屏保模式：${conf.screensaver_mode}（1~4）`,
      ].join('\n'));
      return;
    }
    case 'mode': {
      const n = toInt(pos[0]);
      if (n === null || n < 1 || n > 4) die('用法：dolphink screensaver mode <1-4>', 2);
      const data = await agent(cfg, 'PUT', '/config', { body: { screensaver_mode: n } });
      emit(data, d => `屏保模式已设为 ${d.screensaver_mode}（设备下次开机/同步时生效，配置版本 ${d.version}）。`);
      return;
    }
    case 'set': {
      if (!pos[0]) die('用法：dolphink screensaver set <图片路径>（分辨率须与设备一致，不自动裁切）', 2);
      const data = await agent(cfg, 'POST', '/screensaver', { form: await readImageForm(pos[0]), timeout: 60000 });
      emit(data, d => `屏保已更新（${d.requiredWidth}×${d.requiredHeight}，${fmtBytes(d.size)}）。`);
      return;
    }
    case 'photo': {
      if (!pos[0]) die('用法：dolphink screensaver photo <图片路径>（任意尺寸，自动居中裁切）', 2);
      const data = await agent(cfg, 'POST', '/screensaver/photo', { form: await readImageForm(pos[0]), timeout: 60000 });
      emit(data, d => `屏保已更新（${d.requiredWidth}×${d.requiredHeight}，${fmtBytes(d.size)}）。`);
      return;
    }
    case 'gallery': {
      const data = await agent(cfg, 'GET', '/screensaver/gallery');
      emit(data, items => {
        if (!items.length) return '屏保广场暂时没有适配你设备的图片。';
        return items.map(g => `${String(g.id).padEnd(14)} ${truncate(g.name, 16).padEnd(18)} ${g.attribution || '官方预设'}  热度 ${g.applies}  ${g.width}×${g.height}`).join('\n')
          + '\n一键设置：dolphink screensaver apply <id>';
      });
      return;
    }
    case 'apply': {
      if (!pos[0]) die('用法：dolphink screensaver apply <galleryId>', 2);
      const data = await agent(cfg, 'POST', `/screensaver/gallery/${encodeURIComponent(pos[0])}/apply`, { timeout: 60000 });
      emit(data, d => `已把广场图片设为屏保（${d.requiredWidth}×${d.requiredHeight}）。`);
      return;
    }
    case 'clear': {
      const data = await agent(cfg, 'DELETE', '/screensaver');
      emit(data, () => '已清除自定义屏保图（屏保模式不受影响）。');
      return;
    }
    default:
      die('用法：dolphink screensaver <info|mode|set|photo|gallery|apply|clear>', 2);
  }
}

/* ---------- config ---------- */
async function cmdConfig(cfg, sub, pos, flags) {
  if (sub === 'get' || !sub) {
    const data = await agent(cfg, 'GET', '/config');
    emit(data, d => [
      `音量：${d.volume}`,
      `晃动翻页：${d.tilt_turn ? '开' : '关'}`,
      `自动关机：${d.shutdown_sec} 秒`,
      `屏保模式：${d.screensaver_mode}`,
      `全刷页数：${d.full_refresh_pages}`,
      `自定义位置：${d.custom_city || '（未设置）'}`,
      `配置版本：${d.version}  更新于 ${fmtTime(d.updatedAt)}`,
    ].join('\n'));
    return;
  }
  if (sub !== 'set') die('用法：dolphink config <get|set>', 2);

  const body = {};
  const volume = flagStr(flags, 'volume');
  if (volume !== null) {
    const v = toInt(volume);
    if (v === null || v < 0 || v > 100) die('--volume 需为 0-100 的整数');
    body.volume = v;
  }
  const tilt = flagStr(flags, 'tilt-turn');
  if (tilt !== null) body.tilt_turn = parseBool(tilt);
  const shutdown = flagStr(flags, 'shutdown-sec');
  if (shutdown !== null) {
    const v = toInt(shutdown);
    if (v === null || v < 60 || v > 86400) die('--shutdown-sec 需为 60-86400 的整数（秒）');
    body.shutdown_sec = v;
  }
  const refresh = flagStr(flags, 'refresh-pages');
  if (refresh !== null) {
    const v = toInt(refresh);
    if (v === null || !REFRESH_PAGES.includes(v)) die(`--refresh-pages 只能是 ${REFRESH_PAGES.join('/')}`);
    body.full_refresh_pages = v;
  }
  const city = flagStr(flags, 'city');
  if (city !== null) {
    if ([...city.trim()].length > 7) die('--city 不能超过 7 个字（清空位置请传空字符串：--city ""）');
    body.custom_city = city;
  }
  if (!Object.keys(body).length) {
    die('没有要修改的字段。可用：--volume N --tilt-turn true|false --shutdown-sec N --refresh-pages N --city 城市', 2);
  }
  const data = await agent(cfg, 'PUT', '/config', { body });
  emit(data, d => `已更新（配置版本 ${d.version}，设备下次开机/同步时生效）：\n`
    + `音量 ${d.volume}｜晃动翻页 ${d.tilt_turn ? '开' : '关'}｜关机 ${d.shutdown_sec}s｜屏保模式 ${d.screensaver_mode}｜全刷 ${d.full_refresh_pages} 页｜位置 ${d.custom_city || '未设置'}`);
}

/* ---------- reading ---------- */
async function cmdReading(cfg, sub, pos, flags) {
  if (sub && sub !== 'stats') die('用法：dolphink reading stats [--year YYYY]', 2);
  const yearStr = flagStr(flags, 'year');
  let year;
  if (yearStr !== null) {
    year = toInt(yearStr);
    if (year === null || year < 2000 || year > 2100) die('--year 需为四位年份，例如 --year 2026');
  }
  const data = await agent(cfg, 'GET', '/reading/stats', { query: { year } });
  emit(data, d => {
    const lines = [];
    if (d.today) {
      const rank = d.today.rank ? `（今日排名 ${d.today.rank}/${d.today.readers}）` : '';
      lines.push(`今日：${fmtSec(d.today.sec)}${rank}`);
      if (d.todayTop) lines.push(`今日读得最久：《${d.todayTop.title}》${fmtSec(d.todayTop.sec)}`);
    }
    if (d.week) lines.push(`本周：${fmtSec(d.week.sec)}（${d.week.days} 天）`);
    if (d.month) {
      const delta = d.month.deltaPct === null ? '无上月基线' : `${d.month.deltaPct >= 0 ? '+' : ''}${d.month.deltaPct}%`;
      lines.push(`本月：${fmtSec(d.month.sec)}（较上月 ${delta}）`);
    }
    lines.push(`连续阅读：${d.streak ?? 0} 天`);
    if (d.total) lines.push(`累计：${fmtSec(d.total.sec)} / ${d.total.days} 天 / 读完 ${d.total.finishedBooks} 本`);
    if (d.recent) lines.push(`最近在读：《${d.recent.title}》${fmtPct(d.recent.progress)}（${fmtTime(d.recent.lastReadAt)}）`);
    if (d.heatmap) {
      const sec = d.heatmap.reduce((a, h) => a + (h.sec || 0), 0);
      lines.push(`${d.year} 年：${d.heatmap.length} 天有阅读，共 ${fmtSec(sec)}`);
    }
    if (d.books && d.books.length) {
      lines.push('读得最多的书：');
      for (const b of d.books.slice(0, 5)) lines.push(`  《${truncate(b.title, 24)}》${fmtSec(b.activeSec)}${b.finished ? '（已读完）' : ''}`);
    }
    return lines.join('\n');
  });
}

/* ---------- meetings ---------- */
async function cmdMeetings(cfg, sub, pos, flags) {
  if (sub === 'list' || !sub) {
    const limit = toInt(flagStr(flags, 'limit')) ?? 20;
    const data = await agent(cfg, 'GET', '/meetings');
    emit(data, d => {
      const list = d.meetings || [];
      if (!list.length) return '还没有录音纪要。';
      const rows = list.slice(0, limit).map(m => {
        const status = m.status === 'ready' ? '' : ` [${m.status}]`;
        return `#${m.id}  ${fmtTime(m.recordedAt || m.createdAt)}  ${fmtSec(m.durationSec)}  《${truncate(m.title || '（生成中）', 24)}》${status}\n      ${truncate(m.summary || '（无摘要）', 80)}`;
      });
      const more = list.length > limit ? `\n…共 ${list.length} 条（--limit N 看更多）` : `\n共 ${list.length} 条`;
      return rows.join('\n') + more + '\n看转写全文：dolphink meetings show <id>';
    });
    return;
  }
  if (sub === 'show') {
    const id = pos[0];
    if (!id) die('用法：dolphink meetings show <会议id> [--max-chars N]', 2);
    if (!/^\d+$/.test(id)) die(`会议 id 应为数字：${id}`);
    const maxChars = toInt(flagStr(flags, 'max-chars')) ?? 2000;
    const data = await agent(cfg, 'GET', `/meetings/${id}`);
    emit(data, d => {
      const t = d.transcript || '';
      const head = [
        `#${d.id}《${d.title || '（生成中）'}》`,
        `时间：${fmtTime(d.recordedAt || d.createdAt)}  时长：${fmtSec(d.durationSec)}  状态：${d.status}`,
        d.summary ? `摘要：${d.summary}` : '摘要：（无）',
        '',
      ];
      if (!t) return head.concat('转写：（空）').join('\n');
      if (maxChars > 0 && t.length > maxChars) {
        return head.concat([
          `转写（共 ${t.length} 字，已截断到 ${maxChars} 字；--max-chars 0 看全文）：`,
          t.slice(0, maxChars) + '…',
        ]).join('\n');
      }
      return head.concat([`转写（共 ${t.length} 字）：`, t]).join('\n');
    });
    return;
  }
  die('用法：dolphink meetings <list|show>', 2);
}

/* ---------- todos ---------- */
async function cmdTodos(cfg, sub, pos) {
  switch (sub) {
    case 'list':
    case undefined: {
      const data = await agent(cfg, 'GET', '/todos');
      emit(data, d => {
        const todos = d.todos || [];
        if (!todos.length) return '没有待办。用 dolphink todos add <内容> 添加。';
        const pending = todos.filter(t => t.status !== 'done');
        const done = todos.filter(t => t.status === 'done');
        const lines = [];
        if (pending.length) {
          lines.push(`待办（${pending.length}）`);
          for (const t of pending) lines.push(`  #${t.id}  ${t.content}`);
        }
        if (done.length) {
          lines.push(`已完成（${done.length}）`);
          for (const t of done) lines.push(`  #${t.id}  ${t.content}  （${fmtTime(t.completedAt)}）`);
        }
        return lines.join('\n');
      });
      return;
    }
    case 'add': {
      const content = pos.join(' ').trim();
      if (!content) die('用法：dolphink todos add <内容>', 2);
      const data = await agent(cfg, 'POST', '/todos', { body: { content } });
      emit(data, d => `已添加待办 #${d.todo.id}：${d.todo.content}`);
      return;
    }
    case 'done':
    case 'undone': {
      const id = pos[0];
      if (!id) die(`用法：dolphink todos ${sub} <待办id>`, 2);
      if (!/^\d+$/.test(id)) die(`待办 id 应为数字：${id}`);
      const data = await agent(cfg, 'PATCH', `/todos/${id}/status`, { body: { done: sub === 'done' } });
      emit(data, d => `#${d.todo.id} 已标记为${d.todo.status === 'done' ? '完成' : '未完成'}：${d.todo.content}`);
      return;
    }
    case 'edit': {
      const id = pos.shift();
      const content = pos.join(' ').trim();
      if (!id || !content) die('用法：dolphink todos edit <待办id> <新内容>', 2);
      if (!/^\d+$/.test(id)) die(`待办 id 应为数字：${id}`);
      const data = await agent(cfg, 'PATCH', `/todos/${id}`, { body: { content } });
      emit(data, d => `#${d.todo.id} 已改为：${d.todo.content}`);
      return;
    }
    default:
      die('用法：dolphink todos <list|add|done|undone|edit>', 2);
  }
}

/* ---------- 入口 ---------- */
const USAGE = `dolphink4agent ${VERSION} —— 用命令行操作 Dolphink 云书架与设备

用法：dolphink [--json] <命令>

初始化
  init --mac AA:BB:CC:DD:EE:FF --token dlk_ag_xxx [--base-url URL]
  status                      校验令牌并显示设备/到期信息
  logout                      删除本地配置（服务端令牌仍有效）

书架
  books push <文件> [--title 书名]      推书（≤20MB，文档类格式）
  books push-text --title 书名 [--file 路径]   推纯文本（stdin 或文件，≤512KB）
  books list [--limit N]
  books status <id> [--once] [--timeout 秒]    轮询转换进度直到完成/失败

屏保
  screensaver info | mode <1-4> | set <图片> | photo <图片> | gallery | apply <id> | clear

设备设置
  config get
  config set [--volume N] [--tilt-turn true|false] [--shutdown-sec N] [--refresh-pages N] [--city 城市]

阅读记录
  reading stats [--year YYYY]

录音纪要
  meetings list [--limit N]
  meetings show <id> [--max-chars N]

待办
  todos list | add <内容> | done <id> | undone <id> | edit <id> <内容>

通用
  --json      输出原始 JSON（默认是简洁中文文本）
  --help / --version

配置：${CONFIG_PATH}（权限 600）。令牌是全权凭证，不要贴进对话或提交到仓库。`;

async function main() {
  const { flags, pos } = parseArgs(process.argv.slice(2));
  JSON_OUT = flags.json === true;
  if (flags.version) return out(`dolphink4agent ${VERSION}`);
  const group = pos.shift();
  if (!group || flags.help || group === 'help') return out(USAGE);

  switch (group) {
    case 'init': return cmdInit(flags);
    case 'status': return cmdStatus();
    case 'logout': return cmdLogout();
  }

  const cfg = await loadConfig();
  switch (group) {
    case 'books': {
      const sub = pos.shift();
      if (sub === 'push') return cmdBooksPush(cfg, pos, flags);
      if (sub === 'push-text') return cmdBooksPushText(cfg, pos, flags);
      if (sub === 'list') return cmdBooksList(cfg, flags);
      if (sub === 'status') return cmdBooksStatus(cfg, pos, flags);
      die('用法：dolphink books <push|push-text|list|status>', 2);
      break;
    }
    case 'screensaver': return cmdScreensaver(cfg, pos.shift(), pos, flags);
    case 'config': return cmdConfig(cfg, pos.shift(), pos, flags);
    case 'reading': return cmdReading(cfg, pos.shift(), pos, flags);
    case 'meetings': return cmdMeetings(cfg, pos.shift(), pos, flags);
    case 'todos': return cmdTodos(cfg, pos.shift(), pos);
    default:
      die(`未知命令：${group}\n\n${USAGE}`, 2);
  }
}

main().catch(e => {
  if (e instanceof ApiError) {
    console.error(`错误：${e.message}`);
    if (e.hint) console.error(e.hint);
  } else {
    console.error(`错误：${e && e.message ? e.message : e}`);
  }
  process.exit(1);
});
