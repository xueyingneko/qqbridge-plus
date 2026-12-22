# dsh-plugin-qqbridge-plus (QQbridge plus)

A **maimai (maimai DX) chat-bot plugin**: it gives your QQ bot maimai DX score lookup (B50 / song
constants / song search / water-fish binding, with **cover-art result images**), and also brings
[qq-bridge](https://github.com/Derpyu520/qq-bridge)'s operational capabilities into the **native
DeepSeek Harness tool surface**.

English ｜ [中文](README.md)

---

> [!WARNING]
> ## ⚠️ Important warnings (from the upstream qq-bridge docs)
>
> - **Upstream archived**: qq-bridge was **archived on 2026-11-18** (repo read-only); its upstream
>   SnowLuma has stopped public service. No new-install support, compatibility adaptation or security
>   updates — new deployments are discouraged. See
>   [SUNSET.md](https://github.com/Derpyu520/qq-bridge/blob/main/SUNSET.md).
> - **Account risk is yours**: using a non-official QQ backend (SnowLuma / OneBot v11) may breach the
>   platform's terms of service and lead to account restriction.
> - **Data egress**: chat content is sent via DSH to the configured model service; slang auto-research is
>   on by default and may send extracted keywords to a search service. See
>   [NOTICE.md](https://github.com/Derpyu520/qq-bridge/blob/main/NOTICE.md).
> - **Protect tokens**: keep `config.json`, `state/` and the console token safe; never expose the DSH or
>   bridge ports to the public internet.
> - **Non-commercial license**: qq-bridge is [PolyForm Noncommercial 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0/),
>   non-commercial only; SnowLuma is likewise non-commercial.
> - **Independent third party**: qq-bridge / this plugin are independent third-party tools with no
>   affiliation, partnership or endorsement from Tencent / QQ, DeepSeek or SnowLuma; it does not inject
>   into or hook the QQ client, and only talks the public OneBot v11 protocol.

---

## What it is

This is a **maimai (maimai DX) chat-bot plugin**: the AI helps your group look up maimai DX scores —
B50, song constants, song search, own scores after water-fish binding, and **cover-art result images**.
It also gives the AI inside DSH eyes on your QQ bot, and lets the admin change bot settings **straight
from QQ**.

Once installed you can ask the AI "look up my B50" or "what's the constant of this song", or "what's
the bot's token cost?" / "what state is it in?"; the admin can send `#功能 balance off` in QQ to disable
a capability — **effective immediately, no file editing, no restart** (the QQ-side wiring depends on
your bridge version; see below).

| Capability | Description |
| --- | --- |
| **maimai DX lookup (core)** | B50 / song constants / song search / water-fish binding, with **cover-art result images** |
| **Runtime at a glance** | mode, DSH readiness, allowlist, owner, SnowLuma link, per-conversation unread & wake state |
| **Token cost ledger** | cumulative spend, current peak/off-peak, per-session & per-hour breakdown (reads the bridge token-ledger) |
| **Billing peak/off-peak & rates** | current unit price and peak/off-peak from the price table; `testAt` evaluates any moment |
| **Built-in holiday table** | bundled 2026/2027 statutory holidays; whether today is priced as a holiday |
| **Config summary** | bridge config, **tokens redacted** |
| **Feature toggles (read + write)** | one switch per feature, changeable from QQ |

---

## The one-line positioning

**It re-implements no decision logic.** Runtime state comes from the bridge console over HTTP; the
billing peak/off-peak and unit-price decisions use a **vendored price table**
(`lib/pricing.js` = a copy of the bridge's `model-prices.js`). The plugin only fetches, orchestrates
and formats.

```
qqbridge-plus  ──HTTP────▶  qq-bridge console 127.0.0.1:3100  (runtime: mode, sessions, token cost)
               ──vendor──▶  lib/pricing.js                    (price table / peak-off-peak, = bridge model-prices.js)
               ◀──HTTP────  QQ admin commands forwarded by qq-bridge
```

When the bridge is not running the plugin **degrades gracefully**: the tool reports
"console unreachable" plus troubleshooting steps instead of throwing.

---

## Why vendor instead of import

The old plugin `import`ed modules straight from the bridge directory (`src/wake-filters.mjs`,
`src/whale-balance.js`). That created a fragility: the bridge's module filenames change across
versions (the new bridge uses `model-prices.js` / `token-ledger.js`), so dynamically importing
modules from the bridge directory breaks the moment the filenames no longer match.

So we **vendor a fixed copy** (`lib/pricing.js`): the plugin is decoupled from the bridge, the price
table takes the bridge repo's `model-prices.js` as its single upstream to sync from, and runtime
state still trusts only the bridge console HTTP.

> ⚠️ **License note**: `lib/pricing.js` is a copy of qq-bridge's `model-prices.js`, from a repo under
> [PolyForm Noncommercial 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0/); that file
> carries the upstream (non-commercial) terms, separate from this plugin's own MIT license. Sync from
> the bridge repo.

This is not a theoretical concern — **it actually happened**: with a `NaN` balance, one
implementation judged `recovered` and the other `none`, and that was an **irreversible shutdown
decision**. So the "single source of truth for decisions" line is now held by "vendored copy +
single upstream" instead of "import the bridge module".

---

## Quick start

### 1. Prerequisites

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) installed;
- [qq-bridge](https://github.com/Derpyu520/qq-bridge) installed and runnable (the plugin reads its
  console HTTP).

### 2. Install (both steps required)

**① Register in the profile**: add the package to `~/.dsh/profiles/<profile>/package.json` under
`dependencies` (with `link:` pointing at this repo) and to the `bundles` array.

**② Add an entry to the profile's `cordis.patch.yml`**:

```yaml
- id: qqbridge-plus
  name: dsh-plugin-qqbridge-plus
  config:
    # bridgeDir: '/path/to/qq-bridge'      # ← optional: point at your qq-bridge checkout; leave empty to get a "console unreachable" hint
    consoleBase: 'http://127.0.0.1:3100'
    consoleToken: ''                        # ← the new bridge requires a console token; leave empty to auto-read bridgeDir/state/console-token
    personaSection: true
    sectionOrder: 7
    features:
      status: true
      balance: true
      schedule: true
      holidays: true
      config: true
```

> ⚠️ **Step ② is not optional.** A bundle's own `cordis.patch.yml` only *describes* the rows it
> carries; it is the **profile-level** patch that makes the loader create the entry. With only
> step ①, the plugin manager reports `installed=true` and lists the row, yet the tool **does not
> exist** — with no error at all.

**③ Restart DSH.**

### 3. Enable QQ-side toggling (bridge-version dependent)

The old qq-bridge forwarded `#功能` / `#帮助` to this plugin via `config.json`'s `featureCommand` /
`helpCommand`; the new bridge removed that trigger system. The plugin's HTTP endpoint remains
(`/qqbridge-plus/features`, mounted on the DSH web server) for a bridge with an equivalent mechanism
to call — wire it according to your bridge version.

---

## Tool surface (for the AI)

One tool `qqbridge` with 8 actions:

| action | Purpose |
| --- | --- |
| `maimai` | **Core**: maimai DX lookup `sub`=status/b50/song/search/bind/confirm/sync; own scores need water-fish OAuth (bind→confirm) |
| `status` | Overview: mode / readiness / owner / allowlist / SnowLuma / token cost / sessions |
| `balance` | Token cost ledger: cumulative spend, current peak/off-peak, per-session & per-hour |
| `schedule` | Billing peak/off-peak and unit price; `testAt=[ts…]` evaluates any moment |
| `holidays` | Bundled statutory holiday table (2026/2027); whether today is priced as a holiday |
| `config` | Bridge config summary (**tokens redacted**); `key="dsh"` etc. for a subtree |
| `features` | Feature toggles: view, or `set`/`enabled`, or `reset` |
| `firstRun` | Re-read the first-run guidance |

> Unlike the others, `maimai` depends only on [Diving-Fish](https://diving-fish.com), **not on
> qq-bridge** — it works even when `bridgeDir` is unset and the bridge isn't installed.
> Looking up your own scores needs OAuth credentials in `cordis.patch.yml` under
> `maimai.clientId / maimai.clientSecret` (apply at https://auth.diving-fish.com/apps);
> public lookups by username need none.

---

## Feature toggles

One boolean per feature, `false` = off, with `'*'` as a fallback. All on by default.

Precedence:

```
QQ / runtime override file  >  composition config  >  code default (all on)
```

"What the admin changed in QQ" beats "what's written in the config", which matches intuition.
Overrides live in `qq-bridge/state/plugin-features.json` (**atomic write**: temp file + rename, so
another process can never read half a JSON), survive a DSH restart, and `#功能 reset` clears them.
A corrupt state file **falls back to "no overrides" and records why** — it never prevents the
plugin from starting.

### Deliberate behaviour when a feature is off

- **The action stays in the enum** and answers clearly instead of being removed:

  ```
  ⛔ 功能「token 成本」已在插件配置里关闭。
  当前开启的功能：status（总览）、schedule（计费峰谷与单价）…
  ```

  Why not remove it from the enum: the tool schema is serialized at `defineTool()` time and cannot
  be added to or removed from later. Rather than fake "config changed but the enum didn't", the
  off state is made **discoverable**.

- **`status` annotates the reason** instead of silently leaving a gap:
  `⛔ 已关闭（features.balance=false）`.
- **The system prompt is generated from the toggles**, so disabled features are not advertised.
- **Misspelled toggle names are reported**, and recorded in `plugin-apply.json`'s trace — the most
  common trap with this kind of switch (`scheduler` instead of `schedule` looks like "set but not
  working").

---

## ⚠️ Three hard rules (all learned the hard way)

### 1. `inject` must list **every service you will touch**

Cordis hard rule: accessing a service not declared in `inject` **throws**:

```
Error: cannot get property "systemPrompt" without inject
```

I initially declared only `tools` and tried `if (ctx.systemPrompt)` as an "optional dependency"
fallback — but **reading the property itself throws**, so the fallback never runs. And in the
plugin manager this only shows up as `[failed]` / "did not activate", with no reason given.

### 2. Do not export `Config` unless it is a real schemastery schema

If the loader sees a `Config` export it validates against it, expecting `@deepseek-ai/schemastery`.
A plain object fails **before `apply`** (the entry is created, `apply` never runs). And schemastery
is a bare specifier the plugin directory may not resolve ⇒ the whole module fails at **import** time.

> **Another measured boundary: `volatile` fields make the loader evaluate config into `{}`.**
> A writable DSH settings panel requires `volatile`, but testing showed (raw evidence preserved in
> `lib/last-apply-config.json`) that after evaluation **every volatile field becomes `{}`** — so
> `sectionOrder` is no longer a number ⇒ `order must be a finite number` ⇒ the plugin never appears.
> Even bypassing that, hitting "Save" would corrupt the config.
> **A UI that can corrupt your config is worse than no writable UI** — so this plugin's settings
> panel is **intentionally read-only**, and changing switches is done via QQ commands or the config
> file. A test asserts this stays true.

### 3. `defineTool` must be a **top-level static import**

`lib/index.js` uses a static import of the absolute path (the same approach official plugins take).
I first used a runtime dynamic `import()` with 7 fallback paths as the "safer" option, and hit the
hardest failure of all: one path reported import success, yet the `.then()` on the chain **never
ran** (no throw, no catch) and the tool was never registered.

> A plain node subprocess cannot read inside `app.asar`, so this module cannot be imported by plain
> node. That is an Electron asar property, not a defect; use the tests under `test/`, which do not
> import that file.

**Self-check for troubleshooting**: assembly writes `qq-bridge/state/plugin-apply.json` (a `trace`
array). The host console is invisible in the GUI and loader startup failures give no reason — this
file is the only judge that requires no guessing.

---

## Version pairing

The plugin and qq-bridge are a cross-repo hard dependency. qq-bridge reports **both versions** at
startup (example):

```
[bridge] 版本：qq-bridge 0.2.0
[bridge]       插件：dsh-plugin-qqbridge-plus 1.1.2
```

Both sides take their version **solely from their own `package.json` `version`** — no second copy.
(Also learned the hard way: a hard-coded version constant once contradicted `package.json`, which
amounts to having no trustworthy version at all.)

---

## Tests

```bash
npm test                                             # plugin side: 54 + 21
node ../qq-bridge/scripts/test-feature-command.mjs   # bridge pure functions: 28
node ../qq-bridge/scripts/e2e-feature-command.mjs    # end-to-end: 10 (both sides running)
```

Key safety/correctness assertions:

| Assertion | Why it matters |
| --- | --- |
| `config` summary must not contain an unredacted `accessToken` | model context is retained long-term |
| A misspelled toggle must not disable any feature | "set but not working" is the hardest to diagnose |
| **No field may carry `volatile`** | it makes the loader evaluate config into `{}`, corrupting it on save |
| **The endpoint must reject / not register without a token** | it can widen the entire tool surface |
| **The vendored price table stays in sync with the bridge's `model-prices.js`** | peak/off-peak & rate decisions must not drift |

---

## License

[MIT](LICENSE). Third-party components and compliance boundaries (including the SnowLuma license
discussion and the data-egress list) are in the second half of LICENSE.
