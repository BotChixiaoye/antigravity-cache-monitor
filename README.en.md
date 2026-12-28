# Cache Hit Monitor for Antigravity

[简体中文](./README.md) | English

A **simple, focused little tool** for **Google Antigravity** — right in the side pane, it shows your real **context window usage**, **turn uncached input & step-level cache drops**, and **native Orchestration (`Plan ↔ Execute`) and compaction (`CHECKPOINT`) status**.

- **Zero data leakage / 100% local**: Makes **zero network requests**, collects no telemetry, requires no API keys, and never uploads or injects your conversation data anywhere.
- **Lightweight, restrained, easy to audit**: Just 1 runtime dependency (`@modelcontextprotocol/sdk`) and readable code you can review in minutes.
- **macOS-friendly**: Built and tested natively on **macOS** out of the box (also works on Linux; on Windows, ensure `python3` is available in `PATH`).
- **A practical plugin starter example**: Cleanly demonstrates how to combine an Antigravity `aux_pane` MCP App, an `app-only` polling tool, and a silent `PostInvocation` hook.

> Note: The side-pane UI labels are currently in Simplified Chinese.

<!-- Optional: add a screenshot later, e.g. ![Cache Monitor](./assets/screenshot.png) -->

## Key Features

- **Zero Context Intrusion & Low-Overhead Polling**: Runs via an `app-only` MCP tool invisible to the model, while the silent `PostInvocation` hook only logs the active transcript path locally and returns `{}`. The server caches parsed transcripts by `(mtimeMs, size)` and the UI skips redraws when poll payloads are unchanged so hover tooltips never flicker.
- **Native Orchestration View (Multi-Model Perspective)**: Automatically detects `Plan ↔ Execute` handoffs and embeds a clickable relay chain in the context card. The main progress bar strictly displays the selected model's own real measured `totalInput / limit` (never mixing numerator and denominator across models), defaulting to the latest call while keeping a live projection line for the primary model (e.g. `512k`).
- **Turn Uncached Input & Step-Level Drop Detection**: The hit-rate card aggregates turn-level efficiency, cumulative uncached input, request count, and clickable per-model breakdown pills. Expanded steps group by phase/model and pinpoint real prefix drops using drop delta, uncached volume, and actual `cache_read_tokens` loss—filtering out cold starts, large-file dilution, and first-time orchestration cold handoffs while surfacing multi-drop counts (`共 N 次骤降` / `↘×N`) and same-model resume comparisons.
- **100% Ground-Truth Logs & Compaction Calibration**: Reads `transcript_full.jsonl` directly with zero character estimation. Explicit `CHECKPOINT` / `/compact` events display `✂️ 已压缩` with backfilled `before → after` tokens (`待更新` beforehand), while unmarked same-model drops show `↓ 输入缩减` and cross-model switches never trigger false compaction alerts.
- **Recent Session Switcher & Compact Timeline**: Auto-follows the active session by default, with a lightweight dropdown to pin any of the 8 most recent conversations without sending a new message; lists the latest 10 turns with expandable step-by-step details.

## Model Compatibility

- **Gemini 4 / Helium (Fully Supported)**: Built-in verified limits (`Neon`: `512k`; `Carbon / Argon / Hydrogen / Helium`: `1M`) with progress bar, percentage, and `75%` compaction warning.
- **Claude & Other Models**: Cache hit rate, uncached input, step drops, and exact absolute token counts work out of the box (Antigravity normalizes `input_tokens` and `cache_read_tokens` consistently). Because Antigravity does not expose a single fixed Claude window limit (`200k` vs `1M` varies by version and tier), the monitor intentionally avoids guessing a denominator and shows absolute tokens only. If you know your tier's limit, you can add a prefix entry in [`config.json`](./config.json).

## Requirements

- [Google Antigravity](https://antigravity.google) (desktop app / IDE with MCP App side-pane support)
- Node.js 18+
- Python 3 (used by the silent `PostInvocation` hook)

## Installation

1. Clone this repository into Antigravity's global plugins directory:

```bash
git clone https://github.com/BotChixiaoye/antigravity-cache-monitor.git ~/.gemini/config/plugins/cache-hit-monitor
cd ~/.gemini/config/plugins/cache-hit-monitor
```

2. Install the runtime dependency (`@modelcontextprotocol/sdk`):

```bash
npm install --omit=dev
```

*(A prebuilt `ui/app.html` bundle is included. If you modify `ui-src/`, install dev dependencies and rebuild with `npm install && npm run build:ui`.)*

3. Enable/reload plugins in Antigravity (or restart Antigravity).
4. Open the right side pane (`+` -> **Cache Monitor**). It polls local logs every 2.5s.

## Configuration

Edit [`config.json`](./config.json) to adjust model limits or alert thresholds:

```json
{
  "geminiContextWindows": [
    { "prefix": "gemini-4-neon", "limit": 512000 },
    { "prefix": "gemini-neon", "limit": 512000 },
    { "prefix": "gemini-4-carbon", "limit": 1000000 },
    { "prefix": "gemini-carbon", "limit": 1000000 },
    { "prefix": "gemini-4-argon", "limit": 1000000 },
    { "prefix": "gemini-argon", "limit": 1000000 },
    { "prefix": "gemini-4-hydrogen", "limit": 1000000 },
    { "prefix": "gemini-hydrogen", "limit": 1000000 },
    { "prefix": "gemini-4-helium", "limit": 1000000 },
    { "prefix": "gemini-helium", "limit": 1000000 }
  ],
  "cacheDropThreshold": 0.5,
  "cacheExpiryGapSeconds": 300,
  "contextWarnRatio": 0.75
}
```

| Field | Description | Default |
| --- | --- | --- |
| `geminiContextWindows` | Prefix-matched context window limits (tokens); extend as needed | See above |
| `cacheDropThreshold` | Turn hit rate below which drop-fact badges are highlighted | `0.5` |
| `cacheExpiryGapSeconds` | Idle gap (seconds) surfaced as an objective fact on cache drop | `300` |
| `contextWarnRatio` | Context window ratio that triggers the high-waterline `/compact` hint | `0.75` |

## How It Works

```text
Antigravity ──(PostInvocation hook)──▶ scripts/track_active.py ──▶ ${PLUGIN_DATA}/active.json
                                                                           │
Antigravity Side Pane (ui/app.html) ◀──(app-only MCP poll)──▶ server/index.mjs ──▶ transcript_full.jsonl
```

- **Local-only**: No network calls, no telemetry, no external API keys.
- **Compatibility note**: This plugin parses Antigravity's local `transcript_full.jsonl` schema (`USER_INPUT`, `PLANNER_RESPONSE`, `CHECKPOINT`). If a future Antigravity release changes local transcript fields, `server/index.mjs` may need an update.

## Development

```bash
npm install
npm run build:ui
```

After changing `server/index.mjs` or rebuilding `ui/app.html`, reload the MCP server / reopen the **Cache Monitor** pane in Antigravity.

## License

[MIT](./LICENSE)
