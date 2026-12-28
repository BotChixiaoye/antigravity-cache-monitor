import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

interface CompactionInfo {
  fromTokens: number;
  toTokens: number | null;
  kind?: "explicit" | "inferred";
}

interface StepDropInfo {
  seq: number;
  prevHitRate: number;
  currHitRate: number;
  uncachedTokens: number;
  cacheLostTokens: number;
  sameModelCompare?: boolean;
  facts: string[];
}

interface StepHandoffInfo {
  kind: "cold_start" | "resume";
  fromModel: string;
  fromModelLabel: string;
  toModel: string;
  toModelLabel: string;
  fromPhase: string | null;
  toPhase: string | null;
  uncachedTokens: number;
  reusedCacheTokens: number;
}

interface TurnModelBreakdown {
  model: string;
  modelLabel: string;
  phase: string | null;
  stepCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  hitRate: number;
}

interface SessionModelInfo {
  model: string;
  modelLabel: string;
  role: "plan" | "execute" | null;
  retired?: boolean;
  contextLimit: number | null;
  isCurrent: boolean;
  latestTotalInput: number;
  latestCacheReadTokens: number;
  latestHitRate: number;
  latestUpdatedAt: string | null;
}

interface OrchestrationInfo {
  enabled: boolean;
  currentPhase: string | null;
  primaryModel?: string;
  models: SessionModelInfo[];
}

interface TighterContextWarn {
  model: string;
  modelLabel: string;
  role: "plan" | "execute" | null;
  contextLimit: number;
  ratio: number;
}

interface StepEntry {
  stepIndex: number;
  seq: number;
  actionLabel: string;
  isReply: boolean;
  isCompactionStep?: boolean;
  model: string;
  modelLabel?: string;
  phase?: string | null;
  handoffAction?: "to_execute" | "to_plan" | null;
  createdAt: string | null;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  totalInput: number;
  hitRate: number;
  compaction: CompactionInfo | null;
  handoff?: StepHandoffInfo | null;
  drop?: StepDropInfo | null;
}

interface TurnEntry {
  turnNumber: number;
  prompt: string;
  stepCount: number;
  hitRate: number;
  inputTokens: number;
  outputTokens: number;
  latestTotalInput: number;
  updatedAt: string | null;
  isCompactionOnly?: boolean;
  compaction: CompactionInfo | null;
  dropCount?: number;
  worstDrop?: StepDropInfo | null;
  modelBreakdown?: TurnModelBreakdown[];
  lastHandoff?: StepHandoffInfo | null;
  steps: StepEntry[];
}

interface ConversationOption {
  id: string;
  title: string;
  updatedAt: string | null;
  isActive: boolean;
}

interface CacheMetrics {
  ok: boolean;
  error?: string;
  conversationId: string | null;
  pinnedMissing?: boolean;
  recentConversations?: ConversationOption[];
  model: string;
  modelLabel?: string;
  updatedAt: string | null;
  isFirstStep: boolean;
  turnNumber: number;
  turnSteps: number;
  turnHitRate: number;
  turnInputTokens: number;
  turnOutputTokens: number;
  latestInputTokens: number;
  latestCacheReadTokens: number;
  latestTotalInput: number;
  latestHitRate: number;
  contextLimit: number | null;
  contextRatio: number | null;
  contextWarnRatio: number;
  cacheDropThreshold: number;
  dropFacts: string[];
  currentTurnDrop?: StepDropInfo | null;
  currentTurnDropCount?: number;
  currentTurnHandoff?: StepHandoffInfo | null;
  currentTurnModels?: TurnModelBreakdown[];
  orchestration?: OrchestrationInfo | null;
  tighterContextWarn?: TighterContextWarn | null;
  currentTurnCompaction?: CompactionInfo | null;
  recentTurns: TurnEntry[];
}

const app = new App({ name: "Cache Hit Monitor", version: "0.4.2" }, {});

let inFlight = false;
let pendingFetch = false;
let latestMetrics: CacheMetrics | null = null;
let lastMetricsSignature = "";
let pollTimer: number | null = null;
let pinnedConversationId: string | null = null;
let selectedModel: string | null = null;
let lastConversationId: string | null = null;
const expandedTurns = new Set<number>();

function fmtTok(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtLimit(n: number): string {
  if (n % 1_000_000 === 0) return `${n / 1_000_000}M`;
  if (n % 1_000 === 0) return `${n / 1_000}k`;
  return fmtTok(n);
}

function fmtTime(iso: string | null): string {
  if (!iso) return "--:--";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--";
  return d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function rateToneClass(rate: number, threshold: number, isFirst: boolean): string {
  if (isFirst) return "muted";
  if (rate < threshold) return "text-bad";
  if (rate >= 0.75) return "text-good";
  return "text-warn";
}

function renderSessionBar(data: CacheMetrics): string {
  const convs = data.recentConversations || [];
  const showSessionBar = convs.length >= 2 || pinnedConversationId !== null;
  if (!showSessionBar) return "";
  const activeConv = convs.find((c) => c.isActive) || convs[0] || null;
  const autoLabel = activeConv ? `自动跟随 · ${activeConv.title}` : "自动跟随";
  return `<div class="session-bar">
    <span class="session-tag ${pinnedConversationId ? "pinned" : ""}">${pinnedConversationId ? "固定" : "跟随"}</span>
    <select id="session-select" class="session-select" title="切换查看近期会话">
      <option value="" ${!pinnedConversationId ? "selected" : ""}>${esc(autoLabel)}</option>
      ${convs
        .map(
          (c) =>
            `<option value="${esc(c.id)}" ${pinnedConversationId === c.id ? "selected" : ""}>${esc(c.title)} (${fmtTime(c.updatedAt)})${c.isActive ? " ●" : ""}</option>`
        )
        .join("")}
    </select>
  </div>`;
}

function render(data: CacheMetrics | null): void {
  const root = document.getElementById("app");
  if (!root) return;

  if (!data) {
    root.innerHTML = `<div class="empty">正在读取当前会话缓存数据…</div>`;
    return;
  }

  const sessionBarHtml = renderSessionBar(data);

  if (!data.ok) {
    root.innerHTML = `
      <div class="header">
        <div class="title">⚡ Cache Monitor</div>
        <button id="btn-refresh" class="btn">刷新</button>
      </div>
      ${sessionBarHtml}
      <div class="empty">${esc(data.error || "暂无可用会话日志")}</div>
    `;
    bindEvents();
    return;
  }

  if (data.conversationId !== lastConversationId) {
    lastConversationId = data.conversationId;
    selectedModel = null;
    expandedTurns.clear();
  }

  const orchModels = data.orchestration?.models || [];
  const activeOrchModels = orchModels.filter((m) => !m.retired);
  const retiredOrchModels = orchModels.filter((m) => m.retired);
  const showOrchBar = Boolean(data.orchestration?.enabled || activeOrchModels.length >= 2);
  const defaultModel = data.model;
  const hasSelected = Boolean(
    selectedModel && orchModels.some((m) => m.model === selectedModel)
  );
  const activeViewModel = hasSelected ? (selectedModel as string) : defaultModel;
  const viewedModelInfo = orchModels.find((m) => m.model === activeViewModel) || null;
  const viewedModelLabel = viewedModelInfo?.modelLabel || data.modelLabel || data.model;
  const viewedTotalInput = viewedModelInfo
    ? viewedModelInfo.latestTotalInput
    : data.latestTotalInput;
  const viewedLimit = viewedModelInfo ? viewedModelInfo.contextLimit : data.contextLimit;
  const viewedRatio =
    viewedLimit !== null && viewedLimit > 0 ? viewedTotalInput / viewedLimit : null;

  let rateClass = "good";
  let rateLabel = `${(data.turnHitRate * 100).toFixed(1)}%`;
  if (data.isFirstStep) {
    if (data.latestCacheReadTokens === 0) {
      rateClass = "neutral-text";
      rateLabel = "首次请求";
    } else {
      rateClass = data.turnHitRate >= 0.75 ? "good" : "neutral";
    }
  } else if (data.turnHitRate < data.cacheDropThreshold) {
    rateClass = "bad";
  } else if (data.turnHitRate < 0.75) {
    rateClass = "warn";
  }

  const turnPhaseCounts = new Map<string, number>();
  for (const m of data.currentTurnModels || []) {
    if (m.phase) turnPhaseCounts.set(m.phase, (turnPhaseCounts.get(m.phase) || 0) + 1);
  }
  const modelSplitsHtml =
    data.currentTurnModels && data.currentTurnModels.length >= 2
      ? `<div class="model-splits">${data.currentTurnModels
          .map((m) => {
            const roleWord =
              m.phase === "plan"
                ? "规划"
                : m.phase === "execute"
                  ? "执行"
                  : "";
            const dupPhase = Boolean(m.phase && (turnPhaseCounts.get(m.phase) || 0) > 1);
            const label = roleWord
              ? dupPhase
                ? `${roleWord} ${m.modelLabel}`
                : roleWord
              : m.modelLabel;
            const isSel = m.model === activeViewModel;
            const title = `${roleWord ? `${roleWord} · ` : ""}${m.modelLabel} (${m.model})｜${m.stepCount} 次请求 · 命中 ${(m.hitRate * 100).toFixed(1)}% · 未缓存 ${fmtTok(m.inputTokens)} · 输出 ${fmtTok(m.outputTokens)}`;
            return `<button type="button" class="split-pill mono ${isSel ? "selected" : ""}" data-model="${esc(m.model)}" title="${esc(title)}"><span class="split-role">${esc(label)}</span> ${m.stepCount}次 · ${(m.hitRate * 100).toFixed(0)}% <span class="muted">· ${fmtTok(m.inputTokens)}</span></button>`;
          })
          .join("")}</div>`
      : "";

  let factsHtml = "";
  if (!data.isFirstStep && data.currentTurnDrop) {
    const d = data.currentTurnDrop;
    const cmpPrefix = d.sameModelCompare ? "同模型 " : "";
    const dropChip = `↘ 第 ${d.seq} 次 · ${cmpPrefix}${(d.prevHitRate * 100).toFixed(0)}% → ${(d.currHitRate * 100).toFixed(0)}% · 未缓存 ${fmtTok(d.uncachedTokens)}`;
    const extraFacts = data.dropFacts.length > 0 ? data.dropFacts : d.facts;
    const countChip =
      (data.currentTurnDropCount || 0) > 1
        ? [`共 ${data.currentTurnDropCount} 次骤降`]
        : [];
    const allChips = [dropChip, ...countChip, ...extraFacts];
    factsHtml = `<div class="chips">${allChips
      .map((f) => `<span class="chip chip-warn">${esc(f)}</span>`)
      .join("")}</div>`;
  } else if (
    !data.isFirstStep &&
    data.currentTurnHandoff?.kind === "cold_start" &&
    data.turnHitRate < data.cacheDropThreshold
  ) {
    const h = data.currentTurnHandoff;
    const targetRole = h.toPhase === "execute" ? "执行" : h.toPhase === "plan" ? "规划" : "";
    const infoText = `⇄ 切至${targetRole} ${h.toModelLabel}（首次冷启 ${fmtTok(h.uncachedTokens)}）`;
    factsHtml = `<div class="chips"><span class="chip chip-info">${esc(infoText)}</span></div>`;
  } else if (
    !data.isFirstStep &&
    data.turnHitRate < data.cacheDropThreshold &&
    data.dropFacts.length > 0
  ) {
    factsHtml = `<div class="chips">${data.dropFacts
      .map((f) => `<span class="chip chip-warn">${esc(f)}</span>`)
      .join("")}</div>`;
  }

  const isWarn = viewedRatio !== null && viewedRatio >= data.contextWarnRatio;
  let ctxFootnoteHtml = "";
  let ctxProjectionHtml = "";
  if (showOrchBar && viewedModelInfo) {
    ctxFootnoteHtml = `<div class="ctx-footnote mono">上次命中 ${fmtTok(viewedModelInfo.latestCacheReadTokens)} (${(viewedModelInfo.latestHitRate * 100).toFixed(1)}%)</div>`;
    if (viewedModelInfo.isCurrent) {
      const primaryId = data.orchestration?.primaryModel;
      const primaryInfo = primaryId
        ? activeOrchModels.find((m) => m.model === primaryId) || null
        : null;
      if (
        primaryInfo &&
        primaryInfo.model !== viewedModelInfo.model &&
        primaryInfo.contextLimit !== null
      ) {
        const projRatio = data.latestTotalInput / primaryInfo.contextLimit;
        const projWarn = projRatio >= data.contextWarnRatio;
        const rolePrefix =
          primaryInfo.role === "plan" ? "规划 " : primaryInfo.role === "execute" ? "执行 " : "";
        ctxProjectionHtml = `<div class="${projWarn ? "hint-warn" : "ctx-footnote"} mono">主力 ${esc(rolePrefix + primaryInfo.modelLabel)} (${fmtLimit(primaryInfo.contextLimit)})：上次实测 ${fmtTok(primaryInfo.latestTotalInput)} · 按当前预计 ${(projRatio * 100).toFixed(1)}%${projWarn ? "，建议留意压缩" : ""}</div>`;
      } else if (!isWarn && viewedLimit !== null) {
        let tightest: SessionModelInfo | null = null;
        for (const m of activeOrchModels) {
          if (
            m.model === activeViewModel ||
            m.contextLimit === null ||
            m.contextLimit >= viewedLimit
          ) {
            continue;
          }
          if (!tightest || m.contextLimit < tightest.contextLimit!) {
            tightest = m;
          }
        }
        if (tightest && tightest.contextLimit !== null) {
          const tightRatio = data.latestTotalInput / tightest.contextLimit;
          if (tightRatio >= data.contextWarnRatio) {
            const roleText =
              tightest.role === "plan" ? "规划 " : tightest.role === "execute" ? "执行 " : "";
            ctxProjectionHtml = `<div class="hint-warn mono">切回 ${esc(roleText + tightest.modelLabel)} (${fmtLimit(tightest.contextLimit)}) 预计 ${(tightRatio * 100).toFixed(1)}%，建议留意压缩</div>`;
          }
        }
      }
    } else if (viewedLimit !== null) {
      const projRatio = data.latestTotalInput / viewedLimit;
      const projWarn = !isWarn && projRatio >= data.contextWarnRatio;
      ctxProjectionHtml = `<div class="${projWarn ? "hint-warn" : "ctx-footnote"} mono">最新调用 ${fmtTok(data.latestTotalInput)}（${esc(data.modelLabel || data.model)}）· 切回 ${esc(viewedModelInfo.modelLabel)} 预计 ${(projRatio * 100).toFixed(1)}%${projWarn ? "，建议留意压缩" : ""}</div>`;
    } else {
      ctxProjectionHtml = `<div class="ctx-footnote mono">最新调用 ${fmtTok(data.latestTotalInput)}（${esc(data.modelLabel || data.model)}）</div>`;
    }
  }

  let ctxHtml = "";
  if (viewedLimit !== null && viewedRatio !== null) {
    const pct = Math.min(100, Math.max(0, viewedRatio * 100));
    const barClass = isWarn ? "bar-fill warn" : "bar-fill";
    ctxHtml = `
      <div class="metric-row">
        <div class="metric-big ${isWarn ? "text-warn" : ""}">${fmtTok(viewedTotalInput)} <span class="metric-sub">/ ${fmtLimit(viewedLimit)}</span></div>
        <div class="pct-tag ${isWarn ? "tag-warn" : ""}">${(viewedRatio * 100).toFixed(1)}%</div>
      </div>
      <div class="bar-track"><div class="${barClass}" style="width: ${pct.toFixed(1)}%"></div></div>
      ${ctxFootnoteHtml}
      ${ctxProjectionHtml}
      ${isWarn ? `<div class="hint-warn">水位偏高，建议运行 <code>/compact</code> 压缩上下文</div>` : ""}
    `;
  } else {
    ctxHtml = `
      <div class="metric-row">
        <div class="metric-big">${fmtTok(viewedTotalInput)} <span class="metric-sub">tokens</span></div>
        <div class="pct-tag">绝对值</div>
      </div>
      ${ctxFootnoteHtml}
      ${ctxProjectionHtml}
    `;
  }

  let ctxCompactionHtml = "";
  if (data.currentTurnCompaction) {
    const c = data.currentTurnCompaction;
    if (c.kind === "inferred" && c.toTokens !== null) {
      ctxCompactionHtml = `<div class="chips"><span class="chip chip-info">↓ 输入缩减 ${fmtTok(c.fromTokens)} → ${fmtTok(c.toTokens)}</span></div>`;
    } else {
      ctxCompactionHtml = `<div class="chips"><span class="chip chip-compact">${
        c.toTokens !== null
          ? `✂️ 已压缩 ${fmtTok(c.fromTokens)} → ${fmtTok(c.toTokens)}`
          : `✂️ 已压缩 ${fmtTok(c.fromTokens)}（待更新）`
      }</span></div>`;
    }
  }

  // Grouped turns list (click to expand individual model calls inside a turn)
  const turnsHtml = data.recentTurns
    .map((t) => {
      const isOpen = expandedTurns.has(t.turnNumber);
      const isFirstTurnCold = t.turnNumber === 1 && t.stepCount === 1 && t.hitRate < 0.75;
      const tCls = rateToneClass(t.hitRate, data.cacheDropThreshold, isFirstTurnCold);
      const isCompactOnly = Boolean(t.isCompactionOnly);
      const isInferredCompact = Boolean(t.compaction && t.compaction.kind === "inferred");
      const compactTitle = t.compaction
        ? isInferredCompact && t.compaction.toTokens !== null
          ? `输入缩减：${fmtTok(t.compaction.fromTokens)} → ${fmtTok(t.compaction.toTokens)}`
          : t.compaction.toTokens !== null
            ? `上下文压缩：${fmtTok(t.compaction.fromTokens)} → ${fmtTok(t.compaction.toTokens)}`
            : `上下文压缩：${fmtTok(t.compaction.fromTokens)}（待更新）`
        : "";
      const turnCompactPill =
        !isCompactOnly && t.compaction
          ? isInferredCompact
            ? `<span class="compact-mini muted" title="${esc(compactTitle)}">↓</span>`
            : `<span class="compact-mini" title="${esc(compactTitle)}">✂️</span>`
          : "";
      const dropCount = t.dropCount || 0;
      const dropTitle = t.worstDrop
        ? `第 ${t.worstDrop.seq} 次缓存骤降：${(t.worstDrop.prevHitRate * 100).toFixed(0)}% → ${(t.worstDrop.currHitRate * 100).toFixed(0)}% · 未缓存 ${fmtTok(t.worstDrop.uncachedTokens)}${t.worstDrop.facts.length > 0 ? ` · ${t.worstDrop.facts.join(" · ")}` : ""}${dropCount > 1 ? `（本轮共 ${dropCount} 次骤降）` : ""}`
        : "";
      const turnDropPill =
        !isCompactOnly && t.worstDrop
          ? `<span class="drop-mini" title="${esc(dropTitle)}">${dropCount > 1 ? `↘×${dropCount}` : "↘"}</span>`
          : "";
      const headMainHtml = isCompactOnly
        ? `<span class="act-badge act-compact">压缩</span><span class="turn-prompt mono compact-range" title="${esc(compactTitle)}">${
            t.compaction && t.compaction.toTokens !== null
              ? `${fmtTok(t.compaction.fromTokens)} → ${fmtTok(t.compaction.toTokens)}`
              : "已压缩（待更新）"
          }</span>`
        : `${turnCompactPill}${turnDropPill}<span class="turn-prompt" title="${esc(t.prompt)}">${esc(t.prompt)}</span>`;

      const showDividers = Boolean(
        data.orchestration?.enabled || (t.modelBreakdown && t.modelBreakdown.length >= 2)
      );
      let prevGroupKey = "";

      const stepsHtml = isOpen
        ? `<div class="turn-steps">
            ${t.steps
              .map((s) => {
                let dividerHtml = "";
                if (showDividers && (s.model || s.phase)) {
                  const groupKey = `${s.phase || ""}|${s.model || ""}`;
                  if (groupKey !== prevGroupKey) {
                    prevGroupKey = groupKey;
                    const phaseTxt =
                      s.phase === "plan" ? "规划" : s.phase === "execute" ? "执行" : "";
                    const modelTxt = s.modelLabel || s.model || "";
                    const baseTxt = [phaseTxt, modelTxt].filter(Boolean).join(" · ");
                    let suffix = "";
                    if (s.handoff?.kind === "cold_start") {
                      suffix = " · 首次冷启";
                    } else if (s.handoff?.kind === "resume") {
                      suffix =
                        s.handoff.reusedCacheTokens > 0
                          ? ` · 复用 ${fmtTok(s.handoff.reusedCacheTokens)}`
                          : " · 切回";
                    }
                    dividerHtml = `<div class="step-divider ${showOrchBar && s.model === activeViewModel ? "active-model" : ""}" title="${esc(s.model)}"><span>${esc(baseTxt + suffix)}</span></div>`;
                  }
                }
                const sCold =
                  (t.turnNumber === 1 && s.seq === 1 && s.hitRate < 0.75) ||
                  (s.handoff?.kind === "cold_start" && s.cacheReadTokens === 0);
                const sCls = rateToneClass(s.hitRate, data.cacheDropThreshold, sCold);
                const badgeCls = s.isCompactionStep
                  ? "act-badge act-compact"
                  : s.handoffAction
                    ? "act-badge act-handoff"
                    : s.isReply
                      ? "act-badge act-reply"
                      : "act-badge";
                let stepCompactHtml = "";
                if (s.compaction) {
                  if (s.compaction.kind === "inferred" && s.compaction.toTokens !== null) {
                    stepCompactHtml = `<div class="step-compact mono muted">↓ 输入缩减 ${fmtTok(s.compaction.fromTokens)} → ${fmtTok(s.compaction.toTokens)}</div>`;
                  } else {
                    const summaryPart =
                      s.isCompactionStep && s.outputTokens > 0
                        ? ` · 摘要 ${fmtTok(s.outputTokens)}`
                        : "";
                    const rangeText =
                      s.compaction.toTokens !== null
                        ? `✂️ 压缩 ${fmtTok(s.compaction.fromTokens)} → ${fmtTok(s.compaction.toTokens)}${summaryPart}`
                        : `✂️ 压缩前 ${fmtTok(s.compaction.fromTokens)}（待更新）${summaryPart}`;
                    stepCompactHtml = `<div class="step-compact mono">${rangeText}</div>`;
                  }
                }
                let stepDropHtml = "";
                if (s.drop) {
                  const cmpPrefix = s.drop.sameModelCompare ? "同模型 " : "";
                  const factsPart = s.drop.facts.length > 0 ? ` · ${s.drop.facts.join(" · ")}` : "";
                  stepDropHtml = `<div class="step-drop mono">↘ ${cmpPrefix}${(s.drop.prevHitRate * 100).toFixed(0)}% → ${(s.drop.currHitRate * 100).toFixed(0)}% · 未缓存 ${fmtTok(s.drop.uncachedTokens)}${esc(factsPart)}</div>`;
                }
                return `
                  ${dividerHtml}
                  <div class="step-block">
                    <div class="step-row">
                      <div class="step-left">
                        <span class="step-seq mono muted">${s.seq}</span>
                        <span class="${badgeCls}">${esc(s.actionLabel)}</span>
                      </div>
                      <div class="step-right mono">
                        <span class="${sCls}">${(s.hitRate * 100).toFixed(1)}%</span>
                        <span class="step-tok muted">${fmtTok(s.cacheReadTokens)}/${fmtTok(s.totalInput)}</span>
                        <span class="step-time muted">${fmtTime(s.createdAt)}</span>
                      </div>
                    </div>
                    ${stepCompactHtml}
                    ${stepDropHtml}
                  </div>
                `;
              })
              .join("")}
          </div>`
        : "";

      return `
        <div class="turn-item ${isOpen ? "open" : ""}">
          <button class="turn-head" data-turn="${t.turnNumber}" type="button">
            <span class="chev">${isOpen ? "▾" : "▸"}</span>
            <span class="turn-num mono">R${t.turnNumber}</span>
            ${headMainHtml}
            <span class="turn-meta mono">
              <span class="${tCls}">${(t.hitRate * 100).toFixed(1)}%</span>
              <span class="turn-cnt muted">${t.stepCount}次</span>
              <span class="turn-time muted">${fmtTime(t.updatedAt)}</span>
            </span>
          </button>
          ${stepsHtml}
        </div>
      `;
    })
    .join("");

  const headerBadgeHtml = showOrchBar
    ? data.orchestration?.enabled
      ? `<span class="orch-tag">编排</span>`
      : ""
    : data.model
      ? `<span class="model-pill" title="${esc(data.model)}">${esc(viewedModelLabel)}</span>`
      : "";

  const orchBarHtml =
    showOrchBar && activeOrchModels.length > 0
      ? `<div class="orch-bar">${activeOrchModels
          .map((m, idx) => {
            const roleText = m.role === "plan" ? "规划" : m.role === "execute" ? "执行" : "";
            const rolePrefix = roleText ? `${roleText} ` : "";
            const isSel = m.model === activeViewModel;
            const btnCls = isSel ? "orch-node-btn selected" : "orch-node-btn";
            const dot = m.isCurrent
              ? `<span class="orch-dot" title="最近一次调用模型">●</span>`
              : "";
            const limitNote = m.contextLimit ? ` · 上限 ${fmtLimit(m.contextLimit)}` : "";
            const lastNote = ` · 上次实测 ${fmtTok(m.latestTotalInput)}（命中 ${fmtTok(m.latestCacheReadTokens)}）`;
            const retiredSameRole = m.role
              ? retiredOrchModels.filter((r) => r.role === m.role)
              : [];
            const retiredNote =
              retiredSameRole.length > 0
                ? ` · 原${roleText}：${retiredSameRole.map((r) => r.modelLabel).join("、")}`
                : "";
            const node = `<button type="button" class="${btnCls}" data-model="${esc(m.model)}" title="${esc(m.model + limitNote + lastNote + retiredNote)}">${esc(rolePrefix + m.modelLabel)}${dot}</button>`;
            const sep = data.orchestration?.enabled && m.role === null ? "·" : "→";
            return idx > 0 ? `<span class="orch-arrow">${sep}</span>${node}` : node;
          })
          .join("")}</div>`
      : "";

  const ctxLimitLabel =
    showOrchBar && viewedModelInfo
      ? `${viewedModelInfo.isCurrent ? "最新实测" : viewedModelInfo.retired ? "曾用实测" : "上次实测"} · ${
          viewedLimit !== null ? `${viewedModelLabel} 上限` : "未设定分母"
        }`
      : viewedLimit !== null
        ? `${viewedModelLabel ? `${viewedModelLabel} ` : ""}上限`
        : `${viewedModelLabel ? `${viewedModelLabel} · ` : ""}未设定分母`;

  root.innerHTML = `
    <div class="header">
      <div class="title-wrap">
        <span class="title">⚡ Cache Monitor</span>
        ${headerBadgeHtml}
      </div>
      <button id="btn-refresh" class="btn" title="立即刷新">刷新</button>
    </div>
    ${sessionBarHtml}

    <div class="card">
      <div class="card-label">
        <span>当前窗口上下文</span>
        <span class="muted" title="${esc(ctxLimitLabel)}">${esc(ctxLimitLabel)}</span>
      </div>
      ${orchBarHtml}
      ${ctxHtml}
      ${ctxCompactionHtml}
    </div>

    <div class="card">
      <div class="card-label">
        <span>本轮缓存命中 · R${data.turnNumber}</span>
        <span class="muted">${data.turnSteps} 次请求 · 输出 ${fmtTok(data.turnOutputTokens)}</span>
      </div>
      <div class="metric-row">
        <div class="metric-hero ${rateClass}">${rateLabel}</div>
        <div class="metric-detail mono" title="本轮未缓存输入累计（含新增上下文与未命中部分）">${data.turnSteps > 1 ? "累计未缓存" : "未缓存"} ${fmtTok(data.turnInputTokens)}</div>
      </div>
      ${modelSplitsHtml}
      ${factsHtml}
    </div>

    <div class="card">
      <div class="card-label">
        <span>对话轮次（点击展开明细）</span>
        <span class="muted">${fmtTime(data.updatedAt)}</span>
      </div>
      <div class="turns-list">${turnsHtml}</div>
    </div>
  `;

  bindEvents();
}

function bindEvents(): void {
  const btn = document.getElementById("btn-refresh");
  if (btn) {
    btn.addEventListener("click", () => {
      void fetchLatest();
    });
  }
  const sel = document.getElementById("session-select") as HTMLSelectElement | null;
  if (sel) {
    sel.addEventListener("change", () => {
      pinnedConversationId = sel.value || null;
      lastMetricsSignature = "";
      void fetchLatest();
    });
  }
  const modelBtns = document.querySelectorAll<HTMLButtonElement>("button[data-model]");
  modelBtns.forEach((el) => {
    el.addEventListener("click", () => {
      const model = el.dataset.model;
      if (!model) return;
      selectedModel = latestMetrics && model === latestMetrics.model ? null : model;
      render(latestMetrics);
    });
  });
  const heads = document.querySelectorAll<HTMLButtonElement>(".turn-head");
  heads.forEach((el) => {
    el.addEventListener("click", () => {
      const num = Number(el.dataset.turn);
      if (!Number.isFinite(num)) return;
      if (expandedTurns.has(num)) expandedTurns.delete(num);
      else expandedTurns.add(num);
      render(latestMetrics);
    });
  });
}

async function fetchLatest(): Promise<void> {
  if (inFlight) {
    pendingFetch = true;
    return;
  }
  inFlight = true;
  try {
    const res = await app.callServerTool({
      name: "get_cache_metrics",
      arguments: pinnedConversationId ? { conversationId: pinnedConversationId } : {},
    });
    const sc = (res as { structuredContent?: CacheMetrics }).structuredContent;
    if (sc) {
      if (sc.pinnedMissing) {
        pinnedConversationId = null;
      }
      const sig = JSON.stringify(sc);
      latestMetrics = sc;
      if (sig !== lastMetricsSignature) {
        lastMetricsSignature = sig;
        render(latestMetrics);
      }
    }
  } catch {
    // Ignore transient poll aborts when view closes/reloads
  } finally {
    inFlight = false;
    if (pendingFetch) {
      pendingFetch = false;
      void fetchLatest();
    }
  }
}

function applyTheme(ctx: ReturnType<typeof app.getHostContext>): void {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

app.ontoolinput = () => {
  if (!latestMetrics) render(null);
};

app.ontoolresult = (result) => {
  const sc = (result as { structuredContent?: CacheMetrics }).structuredContent;
  if (sc) {
    const sig = JSON.stringify(sc);
    latestMetrics = sc;
    if (sig !== lastMetricsSignature) {
      lastMetricsSignature = sig;
      render(latestMetrics);
    }
  }
};

app.onhostcontextchanged = (ctx) => {
  applyTheme(ctx);
};

async function init(): Promise<void> {
  render(null);
  await app.connect();
  applyTheme(app.getHostContext());
  await fetchLatest();
  if (pollTimer !== null) window.clearInterval(pollTimer);
  pollTimer = window.setInterval(() => {
    void fetchLatest();
  }, 2500);
}

void init();
