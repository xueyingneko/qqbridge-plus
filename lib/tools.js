/**
 * QQbridge plus — 工具实现。
 *
 * 一个工具 + action 分发，而不是 N 个独立工具：
 * 工具面每多一个工具，每次请求都要多带一份 schema（本环境的模型上下文是稀缺资源）。
 *
 * 运行态一律从桥接控制台 HTTP 取（/api/status、/api/tokens/summary、/api/socialV2/states、
 * /api/dsh/model）；峰谷/价目判定用 vendored 的 lib/pricing.js（= 桥接 model-prices.js 的
 * 副本，见 bridge.js 头注释里"为什么 vendor 而不是 import"）。
 *
 * @module dsh-plugin-qqbridge-plus/tools
 */
import path from 'node:path';
import {
  callConsole,
  readBridgeConfig,
  looksLikeBridge
} from './bridge.js';
import {
  FEATURE_KEYS,
  FEATURE_LABELS,
  disabledMessage,
  isFeatureOn
} from './features.js';
import { actionMaimai, MAIMAI_ACTIONS } from './maimai/action.js';
import {
  beijingParts,
  isPeakAt,
  ratesAt,
  resolvePriceTable,
  CN_HOLIDAYS_2026,
  CN_HOLIDAYS_2027
} from './pricing.js';

/** 统一的失败返回（工具返回字符串，宿主会把它作为工具结果交给模型）。 */
function fail(msg) {
  return `❌ ${msg}`;
}

/** 一句话打印键值对。 */
function kv(label, value) {
  return `${label}：${value === undefined || value === null || value === '' ? '(空)' : value}`;
}

/** 金额：≥1 元保留两位小数，<1 元用 3 位有效数字（token 成本经常是几分钱）。 */
function fmtMoney(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v ?? 0);
  const abs = Math.abs(n);
  if (abs >= 1) return n.toFixed(2);
  return n.toPrecision(3);
}

/** token 数量：K / M 缩写。 */
function fmtTokens(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return String(n ?? 0);
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return String(v);
}

/** 百分比（输入是 0~1 的小数）。 */
function pct(v) {
  const n = Number(v);
  return Number.isFinite(n) ? `${(n * 100).toFixed(1)}%` : '(未知)';
}

/** 把控制台不可达的情形说清楚（含排查建议），而不是只报“失败”。 */
function offlineHint(ctx, extra) {
  return [
    `桥接控制台不可达：${ctx.base}`,
    extra ? `原因：${extra}` : '',
    '排查：① 桥接是否在跑（桥接目录下 `node src/bridge.js` 或双击 start.bat）；② 控制台端口是否与插件配置 consoleBase 一致；',
    `③ 令牌是否正确（可用 ${ctx.dir}\\state\\console-token，或在插件配置里填 consoleToken）。`
  ].filter(Boolean).join('\n');
}

/** 取一次控制台运行态，供各 action 复用（任一失败都在返回值里说明）。 */
async function gather(ctx) {
  const out = { config: readBridgeConfig(ctx.dir), console: {} };
  const [status, tokens, states, model] = await Promise.all([
    callConsole({ ...ctx, path: '/api/status' }),
    callConsole({ ...ctx, path: '/api/tokens/summary' }),
    callConsole({ ...ctx, path: '/api/socialV2/states' }),
    callConsole({ ...ctx, path: '/api/dsh/model' })
  ]);
  out.console = { status, tokens, states, model };
  out.consoleReachable = status.ok;
  return out;
}

// ── action 实现 ───────────────────────────────────────────────────────────────

/** status：一次看全桥接运行态（模式/就绪/管理员/白名单/上游健康/会话）。 */
async function actionStatus(ctx) {
  const g = await gather(ctx);
  const lines = [];
  const features = ctx.features ?? {};
  lines.push('=== QQbridge plus · 运行态 ===');
  // 开关清单放最前面：关掉的段落会明确说明，先给读者一个"为什么这里少了一段"的答案。
  if (Object.keys(features).length) {
    lines.push('功能开关：' + FEATURE_KEYS.map((k) => `${isFeatureOn(features, k) ? '✅' : '⛔'}${k}`).join(' '));
  }
  lines.push(kv('桥接目录', ctx.dir));
  if (!looksLikeBridge(ctx.dir)) {
    lines.push('⚠️ 该目录不像 qq-bridge（缺少 config.json / src/bridge.js）');
  }
  if (!g.consoleReachable) {
    lines.push(offlineHint(ctx, g.console.status.error));
  } else {
    const s = g.console.status.data ?? {};
    lines.push(kv('模式', s.mode));
    lines.push(kv('角色', s.role ? `${s.role}（${s.roleMode ?? 'active'}）` : '(未设)'));
    lines.push(kv('DSH 就绪', s.dshReady));
    lines.push(kv('管理员 QQ', s.ownerQQ));
    lines.push(kv('二代 AI 暂停', s.socialV2Paused));
    lines.push(kv('白名单（群）', Array.isArray(s.allowGroups) ? s.allowGroups.join(', ') : ''));
    lines.push(kv('白名单（私聊）', Array.isArray(s.allowPrivate) ? s.allowPrivate.join(', ') : ''));
    // 上游（SnowLuma OneBot 网关）健康：只有管理端视图才有该字段。
    const sn = s.snowluma ?? {};
    lines.push(kv('SnowLuma 连接', sn.connected === true ? '已连接' : '未连接'));
    lines.push(kv('QQ 账号在线', sn.accountOnline === true ? '在线' : (sn.accountOnline === false ? '离线' : '(未知)')));
    if (sn.degraded) lines.push(`⚠️ SnowLuma 上游异常：${sn.hint ?? '(无详情)'}`);
  }

  // token 成本段：受 balance 开关控制（关掉就说明原因，而不是静默消失或白跑一次取数）
  lines.push('');
  if (!isFeatureOn(features, 'balance')) {
    lines.push('--- token 成本 ---');
    lines.push('  ⛔ 已关闭（features.balance=false）');
  } else {
    const tk = g.console.tokens.ok ? g.console.tokens.data : null;
    lines.push('--- token 成本 ---');
    if (tk?.ok) {
      const t = tk.totals ?? {};
      lines.push(`  累计成本：${tk.symbol ?? '¥'}${fmtMoney(t.cost)}｜当前时段：${tk.nowTier?.tierLabel ?? '(未知)'}｜${t.conversations ?? 0} 会话／${t.turns ?? 0} 轮`);
    } else {
      lines.push('  (控制台不可达，无法读取 token 成本)');
    }
  }

  // 会话
  const st = g.console.states.ok ? (g.console.states.data?.conversations ?? []) : [];
  lines.push('');
  lines.push('--- 会话 ---');
  if (!st.length) lines.push('  (无会话或控制台不可达)');
  for (const c of st) {
    const wc = c.wakeConfig || {};
    const last = c.lastAiReplyAt ? new Date(Number(c.lastAiReplyAt)).toLocaleString() : '从未';
    lines.push(`  ${c.key}：未读 ${c.unreadCount}｜上次发言 ${last}｜模式 ${wc.mode}｜anyMessage ${wc.triggers?.anyMessage ? 'on' : 'off'}`);
  }
  return lines.join('\n');
}

/** balance：token 成本账本（累计花费、当前峰谷、分时与分会话明细）。 */
async function actionBalance(ctx) {
  const tk = await callConsole({ ...ctx, path: '/api/tokens/summary' });
  if (!tk.ok) {
    return [
      fail(`控制台不可达或 /api/tokens/summary 不可用：${tk.error ?? '未知原因'}`),
      offlineHint(ctx, tk.error)
    ].join('\n');
  }
  const d = tk.data ?? {};
  if (!d.ok) return fail(`账本摘要失败：${d.error ?? '未知原因'}`);
  const t = d.totals ?? {};
  const nt = d.nowTier ?? {};
  const sym = d.symbol ?? '¥';
  const out = [
    '=== token 成本账本 ===',
    kv('累计成本', `${sym}${fmtMoney(t.cost)}`),
    kv('当前时段', `${nt.tierLabel ?? '(未知)'}（${nt.model ?? '(未知模型)'}）`),
    kv('分时', `高峰 ${sym}${fmtMoney(t.byTier?.peak)} ／ 空闲 ${sym}${fmtMoney(t.byTier?.off)}`),
    kv('token 总量', `${fmtTokens(t.totalTokens)}（输入 ${fmtTokens(t.inputTokens)}｜缓存命中率 ${pct(t.cacheHitRate)}）`),
    kv('规模', `${t.turns ?? 0} 轮／${t.steps ?? 0} 步／${t.conversations ?? 0} 会话`),
    kv('均摊', `每轮 ${sym}${fmtMoney(t.avgCostPerTurn)}｜每步 ${sym}${fmtMoney(t.avgCostPerStep)}`),
    kv('价目表', `v${d.priceVersion ?? '(未知)'}（生成于 ${d.generatedAt ? new Date(Number(d.generatedAt)).toLocaleString() : '(未知)'}）`)
  ];
  const convs = d.conversations ?? [];
  if (convs.length) {
    out.push('');
    out.push(`--- 会话成本明细（按花费降序，前 ${convs.length} 条）---`);
    for (const c of convs) {
      out.push(`  ${c.key}：${sym}${fmtMoney(c.cost)}｜${c.turns ?? 0} 轮｜${c.sessions ?? 0} 会话`);
    }
  }
  return out.join('\n');
}

/** schedule：计费峰谷与单价（testAt 可试算任意时刻），价目来自 vendored 价目表。 */
async function actionSchedule(ctx, args) {
  const cfg = readBridgeConfig(ctx.dir);
  const table = resolvePriceTable(cfg?.pricing ?? null);
  const lines = ['=== DeepSeek 计费峰谷（价目表）==='];
  const windows = (table.peakWindows ?? []).map(([a, b]) => `${a}:00-${b}:00`).join('、') || '(无)';
  lines.push(`价目表：v${table.version}｜货币 ${table.currency}｜高峰倍率 ×${table.peakMultiplier}`);
  lines.push(`高峰窗口：${windows}（仅周一至周五，且不含法定节假日）`);
  const holidayCount = table.holidays instanceof Set ? table.holidays.size : (table.holidays?.length ?? 0);
  lines.push(`法定节假日：${holidayCount} 天（内置 2026 年 ${CN_HOLIDAYS_2026.length} 天 + 2027 年 ${CN_HOLIDAYS_2027.length} 天）`);
  const modelNames = Object.keys(table.models ?? {});
  lines.push(`模型单价（空闲，元/百万 token）：${modelNames.map((m) => {
    const o = table.models[m].off;
    return `${m}=命中${o.cacheHit}/未命中${o.cacheMiss}/输出${o.output}`;
  }).join('；')}`);

  const now = Date.now();
  const cur = ratesAt(undefined, now, table);
  const bp = beijingParts(now);
  lines.push('');
  lines.push(`现在（北京时间 ${bp.date} 周${'日一二三四五六'[bp.weekday]} ${bp.clock}）：${cur.tierLabel}（未命中 ${cur.symbol}${fmtMoney(cur.cacheMiss)} / 百万 token）`);

  if (args?.testAt) {
    const times = Array.isArray(args.testAt) ? args.testAt : [args.testAt];
    lines.push('');
    lines.push('试算：');
    for (const t of times) {
      const ts = Number(t);
      if (!Number.isFinite(ts)) { lines.push(`  ${t} → 不是合法时间戳`); continue; }
      const r = ratesAt(undefined, ts, table);
      const p = beijingParts(ts);
      lines.push(`  ${new Date(ts).toLocaleString()}（北京时间 ${p.date} 周${'日一二三四五六'[p.weekday]} ${p.clock}）→ ${r.tierLabel}`);
    }
  }
  return lines.join('\n');
}

/** holidays：内置法定节假日表（新版桥接把节假日内置进价目表，不再读 config、不再自动抓取）。 */
async function actionHolidays(ctx) {
  const cfg = readBridgeConfig(ctx.dir);
  const table = resolvePriceTable(cfg?.pricing ?? null);
  const holidays = table.holidays ?? [];
  const holidaySet = holidays instanceof Set ? holidays : new Set(holidays);
  const bp = beijingParts(Date.now());
  const today = bp.date;
  const lines = ['=== 内置法定节假日 ==='];
  lines.push('说明：新版 qq-bridge 把节假日内置在价目表里（model-prices.js），不再读 config.json、也不再自动抓取维护。');
  lines.push(`当前表：${holidaySet.size} 天（2026 年 ${CN_HOLIDAYS_2026.length} 天／2027 年 ${CN_HOLIDAYS_2027.length} 天）`);
  lines.push(`今天（北京时间）：${today} 周${'日一二三四五六'[bp.weekday]} → ${holidaySet.has(today) ? '法定节假日（全天空闲计价）' : '非法定节假日'}`);
  lines.push(`今天峰值判定：${isPeakAt(Date.now(), table) ? '高峰' : '空闲'}`);
  lines.push('');
  lines.push('2026 年：' + CN_HOLIDAYS_2026.join('、'));
  lines.push('2027 年：' + CN_HOLIDAYS_2027.join('、'));
  lines.push('');
  lines.push('提示：价目表缺失节假日时表现是**静默高估**（节假日按高峰 2 倍计价）；官方公布次年安排后，用 config.json 的 pricing.holidays 覆盖，或等桥接升级内置表。');
  return lines.join('\n');
}

/** config：按需回显桥接配置（默认脱敏，避免把令牌带进模型上下文）。 */
async function actionConfig(ctx, args) {
  const cfg = readBridgeConfig(ctx.dir);
  if (!cfg) return fail(`读不到 ${ctx.dir}/config.json`);
  const SENSITIVE = new Set(['authToken', 'accessToken', 'consoleToken', 'agentToken']);
  const redact = (node, depth = 0) => {
    if (Array.isArray(node)) return node.map((x) => redact(x, depth + 1));
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) {
        if (SENSITIVE.has(k) && typeof v === 'string' && v) out[k] = `***(${v.length}字符)`;
        else out[k] = depth > 4 ? '(太深，截断)' : redact(v, depth + 1);
      }
      return out;
    }
    return node;
  };
  const key = String(args?.key ?? '').trim();
  if (!key) {
    // 不带 key：只给顶层结构 + 几个关键子段，避免整份配置灌进上下文
    const summary = {
      顶层键: Object.keys(cfg),
      dsh: redact(cfg.dsh),
      role: redact(cfg.role),
      pricing: redact(cfg.pricing),
      socialV2: redact(cfg.socialV2)
    };
    return `=== 桥接配置摘要（脱敏）===\n${JSON.stringify(summary, null, 2)}\n\n提示：用 key 参数取某一子段，例如 key="pricing"。`;
  }
  const seg = key.split('.').reduce((acc, k) => (acc == null ? acc : acc[k]), cfg);
  if (seg === undefined) return fail(`配置里没有 ${key}`);
  return `=== config.json · ${key} ===\n${JSON.stringify(redact(seg), null, 2)}`;
}

/**
 * features：功能开关的查看与运行时修改（自身不受开关控制，否则关掉就再也查不到了）。
 *
 * 支持 set / reset：管理员在 QQ 里能开关功能，模型侧却只能看就没有道理。
 * 修改走 featureStore（落盘 + 就地生效），所以**不需要重启 DSH**。
 */
async function actionFeatures(ctx, args = {}) {
  const store = ctx.featureStore;
  const features = ctx.features ?? {};
  const setKey = args.set ? String(args.set).trim() : '';
  const doReset = args.reset === true;

  // ── 修改路径 ──
  if (setKey || doReset) {
    if (!store) {
      return fail('本插件的开关存储不可用（未装配 featureStore），无法在运行时修改。请改 profile 的 cordis.patch.yml。');
    }
    if (doReset) {
      const r = store.reset();
      if (!r.ok) return fail(`重置失败：${r.error}`);
      return `已重置所有运行时覆盖（回到配置文件/默认值）。\n\n${store.render()}`;
    }
    if (!FEATURE_KEYS.includes(setKey)) {
      return fail(`未知功能键「${setKey}」。可用：${FEATURE_KEYS.join(' / ')}`);
    }
    if (typeof args.enabled !== 'boolean') {
      return fail('修改开关需要同时给出 enabled（true=开启 / false=关闭）。');
    }
    const r = store.set(setKey, args.enabled);
    if (!r.ok) return fail(`修改失败：${r.error}`);
    return `已${args.enabled ? '开启' : '关闭'}「${FEATURE_LABELS[setKey]}」（${setKey}）。立即生效，已落盘。\n\n${store.render()}`;
  }

  // ── 查看路径 ──
  if (store) {
    const lines = [store.render()];
    lines.push('');
    lines.push('修改方式（立即生效，无需重启 DSH）：');
    lines.push('  · 本工具：action=features, set="balance", enabled=false');
    lines.push(`  · 运行时覆盖文件：${store.file}`);
    const notice = firstRunNotice(ctx);
    if (notice) lines.push('', notice);
    return lines.join('\n');
  }

  // 兜底：没有 store（极端情况）时仍给出只读清单
  const lines = ['=== QQbridge plus · 功能开关 ==='];
  for (const k of FEATURE_KEYS) {
    lines.push(`${isFeatureOn(features, k) ? '✅ 开启' : '⛔ 关闭'}  ${k.padEnd(9)} ${FEATURE_LABELS[k]}`);
  }
  lines.push('');
  const off = FEATURE_KEYS.filter((k) => !isFeatureOn(features, k));
  lines.push(off.length ? `已关闭：${off.join('、')}` : '全部功能已开启。');
  lines.push('（开关存储不可用，只能查看；请改 profile 的 cordis.patch.yml）');
  // 首次运行的引导在**任何**分支都要给：这是最需要被看到的时刻。
  const notice = firstRunNotice(ctx);
  if (notice) lines.push('', notice);
  return lines.join('\n');
}

/**
 * 首次运行引导文案。
 *
 * 为什么是文案而不是弹窗：DSH 的配置面板由设置页按 `entry id + Config + volatile`
 * 推导，**纯 host 插件无法命令前端弹窗**（本项目没有 client 半部）。
 * 所以"跳出菜单"落地成：
 *   · 首次装配时**自动**把引导挂在 features 输出里（用户查开关时必然看到）；
 *   · 之后可用 `firstRun` action 随时重看——否则为了看说明还得去删状态文件。
 * @param {object} ctx
 * @returns {string} 非首次运行返回空串
 */
function firstRunNotice(ctx) {
  // 注意判据要同时看 isFirstRun 与 firstRunAt：
  // 首次那一轮 isFirstRun=true，但 firstRunAt 是本次才写入的；
  // 之后的轮次反过来只有 firstRunAt。只看其中一个都会漏掉该显示的时刻。
  if (!ctx.isFirstRun && !ctx.firstRunAt) return '';
  return [
    '🎉 首次运行 · 功能开关这样改：',
    '  ① 改配置（推荐）：profile 的 cordis.patch.yml → 该 entry 的 config.features',
    '  ② 看开关：本页（action=features）',
    '',
    '  注意：DSH 设置页里的 qqbridge-plus 面板**只能查看、不能修改**——',
    '  原因见 lib/config-schema.js（volatile 会让 loader 把配置求值成 {}，保存即损坏）。',
    '  关掉的功能调用时会明确回答"已关闭"，不会静默失败；留空 = 全开。',
    ctx.firstRunAt ? `  首次装配时间：${ctx.firstRunAt}` : '',
    '  重看这份引导：action=firstRun',
  ].filter(Boolean).join('\n');
}

/** firstRun：随时重看首次运行引导（引导自身不该有开关，否则关掉就找不回来了）。 */
async function actionFirstRun(ctx) {
  const notice = firstRunNotice(ctx);
  // 首次那一轮 isFirstRun=true、firstRunAt 有值；之后只有 firstRunAt。
  if (notice) return `=== QQbridge plus · 首次运行引导 ===\n${notice}`;
  return [
    '=== QQbridge plus · 首次运行引导 ===',
    '本插件不是首次运行（未记录到首次装配时间）。',
    '确实需要重看引导时，可删除状态文件后重启 DSH：',
    `  ${path.join(ctx.stateDir ?? '(bridgeDir)/state', 'plugin-first-run.json')}`,
    '',
    '当前开关状态：action=features',
  ].join('\n');
}

// ── 分发 ─────────────────────────────────────────────────────────────────────

export const ACTIONS = ['status', 'balance', 'schedule', 'holidays', 'config', 'features', 'firstRun', 'maimai'];

/**
 * 执行一个 action。
 * @param {object} ctx  makeContext() 的结果
 * @param {string} action
 * @param {object} [args]
 * @returns {Promise<string>}
 */
export async function runAction(ctx, action, args = {}) {
  // 功能开关门禁：**在分发之前**拦截，而不是每个 action 内部各判一次——
  // 集中一处才能保证"新增 action 时不会忘记加开关"。
  // 注意 ctx.features 是可变对象：重载配置后无需重启即可生效。
  const features = ctx.features ?? {};
  if (typeof action === 'string' && action in features && features[action] === false) {
    return disabledMessage(action, features);
  }
  try {
    // 不依赖 qq-bridge 的 action 先走，**不要**让它们被下面的 bridgeDir 门禁误伤：
    //   · maimai 只依赖水鱼查分器（diving-fish），与桥接进程/目录完全无关；
    //   · features / firstRun 只读插件自身的开关状态与装配记录。
    switch (action) {
      case 'maimai': return await actionMaimai(ctx, args);
      case 'features': return await actionFeatures(ctx, args);
      case 'firstRun': return await actionFirstRun(ctx);
      default: break;
    }

    // 其余 action 依赖 qq-bridge 目录（控制台 HTTP 据此定位令牌与基址）。
    if (!looksLikeBridge(ctx.dir)) {
      return fail(`bridgeDir 不像 qq-bridge 目录：${ctx.dir}\n请把插件配置 bridgeDir 指向 qq-bridge 根目录（含 config.json 与 src/bridge.js）。`);
    }
    switch (action) {
      case 'status': return await actionStatus(ctx);
      case 'balance': return await actionBalance(ctx);
      case 'schedule': return await actionSchedule(ctx, args);
      case 'holidays': return await actionHolidays(ctx, args);
      case 'config': return await actionConfig(ctx, args);
      default: return fail(`未知 action「${action}」。可用：${ACTIONS.join(' / ')}`);
    }
  } catch (error) {
    // 工具绝不让宿主因为桥接侧问题抛异常
    return fail(`执行 ${action} 失败：${error?.message ?? error}`);
  }
}
