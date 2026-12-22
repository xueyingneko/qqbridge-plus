/**
 * QQbridge plus — 与 qq-bridge 通信的底层适配层。
 *
 * 设计要点（为什么这么做）：
 *
 * 1) **运行态一律从桥接控制台 HTTP 取**，不从 state/*.json 猜、也不再 import 桥接的
 *    内部模块。桥接是运行态的唯一权威。控制台不可达时优雅降级成 { ok:false }，
 *    而不是抛错——本插件不该让宿主因为桥接没开就报错。
 *
 * 2) **价目/峰谷判定 vendor 在 lib/pricing.js**（= qq-bridge 的 model-prices.js 的副本）。
 *    为什么 vendor 而不是 import：桥接的模块路径随版本改（旧 wake-filters.mjs /
 *    whale-balance.js → 新 model-prices.js / token-ledger.js），动态 import 桥接目录
 *    里的模块会因"文件名对不上"在升级后直接失效。vendor 一份固定副本，插件与桥接
 *    解耦；需要跟价时以桥接仓库的 model-prices.js 为唯一上游同步。
 *
 * @module dsh-plugin-qqbridge-plus/bridge
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 默认桥接目录：**空**。
 *
 * 之前写死 `F:/router/qq-bridge` 是"这台机器"的路径，会让插件在别的机器上指向一个
 * 不存在的目录。空值表示"未配置 qq-bridge"——工具据此给出"控制台不可达 / 找不到桥接
 * 目录"的可读提示，而不是硬编码一条错误路径。
 */
export const DEFAULT_BRIDGE_DIR = '';

/**
 * 把可能是相对路径的 bridgeDir 归一成绝对路径；空值保持空。
 *
 * 注意：不能用 `path.resolve('')`——它会把空串解析成 CWD，那不是"未配置"的正确语义。
 * @param {string} [dir]
 * @returns {string}
 */
export function resolveBridgeDir(dir) {
  const d = String(dir ?? '').trim();
  return d ? path.resolve(d) : '';
}

/** 桥接是否像一个 qq-bridge 目录（用几个必须存在的文件判断）。 */
export function looksLikeBridge(dir) {
  try {
    return fs.existsSync(path.join(dir, 'config.json'))
      && fs.existsSync(path.join(dir, 'src', 'bridge.js'));
  } catch {
    return false;
  }
}

/**
 * 读桥接的控制台令牌。
 *
 * 顺序：显式配置 → 环境变量 → 桥接 state/console-token（qq-bridge 未在 config 里
 * 配 consoleToken 时会把自动生成的令牌持久化到这里）。
 *
 * @param {string} dir 桥接根目录
 * @param {string} [explicit]
 * @returns {string}
 */
export function resolveConsoleToken(dir, explicit) {
  const fromCfg = String(explicit ?? '').trim();
  if (fromCfg) return fromCfg;
  const fromEnv = String(process.env.QQBRIDGE_CONSOLE_TOKEN ?? '').trim();
  if (fromEnv) return fromEnv;
  try {
    const p = path.join(dir, 'state', 'console-token');
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8').trim();
  } catch {}
  return '';
}

/** 读桥接的 config.json（读不到返回 null，不抛）。 */
export function readBridgeConfig(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 调桥接控制台的一个接口。
 *
 * 失败一律转成 { ok:false, error } —— 调用方（工具）据此给出可读提示，
 * 而不是把网络异常抛到宿主里。
 *
 * @param {object} opts
 * @param {string} opts.base  控制台基址，如 http://127.0.0.1:3100
 * @param {string} opts.token 控制台令牌
 * @param {string} opts.path  形如 /api/status
 * @param {'GET'|'POST'} [opts.method]
 * @param {object} [opts.body]
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<{ok:boolean, status?:number, data?:any, error?:string}>}
 */
export async function callConsole({ base, token, path: apiPath, method = 'GET', body, timeoutMs = 8000 }) {
  const url = new URL(apiPath, base);
  if (token) url.searchParams.set('token', token);
  const init = {
    method,
    signal: AbortSignal.timeout(timeoutMs),
    headers: {}
  };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  if (token) init.headers['x-console-token'] = token;
  try {
    const res = await fetch(url, init);
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text.slice(0, 2000); }
    if (!res.ok) {
      const msg = (data && typeof data === 'object' && (data.error || data.message)) || `HTTP ${res.status}`;
      return { ok: false, status: res.status, error: String(msg), data };
    }
    return { ok: true, status: res.status, data };
  } catch (error) {
    const msg = error?.name === 'TimeoutError' ? `控制台无响应（超时 ${timeoutMs}ms）` : (error?.message ?? String(error));
    return { ok: false, error: msg };
  }
}

/** 拼出插件运行所需的上下文（目录、令牌、基址、插件自检目录）。 */
export function makeContext(config = {}) {
  const dir = resolveBridgeDir(config.bridgeDir);
  const token = resolveConsoleToken(dir, config.consoleToken);
  const base = String(config.consoleBase ?? '').trim() || 'http://127.0.0.1:3100';
  return {
    dir,
    token,
    base,
    timeoutMs: Number(config.timeoutMs) > 0 ? Number(config.timeoutMs) : 8000,
    // 插件自检/状态落盘目录：优先 bridgeDir/state（与 qq-bridge 其它状态同处、
    // 已有 ACL 加固）；bridgeDir 未配置或不像桥接目录时，回落到用户目录，
    // 避免把状态写进 CWD 或一个不存在的路径。
    stateDir: dir && looksLikeBridge(dir)
      ? path.join(dir, 'state')
      : path.join(os.homedir() || process.cwd(), '.dsh', 'qqbridge-plus'),
    // maimai 查分配置：原样传给 actionMaimai（那边用 normalizeConfig 补默认值）。
    // 与桥接无关——即便 bridgeDir 未配置，maimai 子操作也照常可用。
    maimai: config.maimai ?? {},
  };
}
