#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, "..");
const CONFIG_PATH = path.join(PLUGIN_ROOT, "config.json");
const APP_HTML_PATH = path.join(PLUGIN_ROOT, "ui", "app.html");
const APP_URI = "ui://cache-hit-monitor/app.html";

function parseDataDir() {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--data-dir=")) return arg.slice("--data-dir=".length);
    if (arg.startsWith("--data_dir=")) return arg.slice("--data_dir=".length);
  }
  return (
    process.env.PLUGIN_DATA ||
    path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "cache-hit-monitor")
  );
}

const DATA_DIR = parseDataDir();

const DEFAULT_CONFIG = {
  geminiContextWindows: [
    { prefix: "gemini-4-neon", limit: 512000 },
    { prefix: "gemini-neon", limit: 512000 },
    { prefix: "gemini-4-carbon", limit: 1000000 },
    { prefix: "gemini-carbon", limit: 1000000 },
    { prefix: "gemini-4-argon", limit: 1000000 },
    { prefix: "gemini-argon", limit: 1000000 },
    { prefix: "gemini-4-hydrogen", limit: 1000000 },
    { prefix: "gemini-hydrogen", limit: 1000000 },
    { prefix: "gemini-4-helium", limit: 1000000 },
    { prefix: "gemini-helium", limit: 1000000 },
  ],
  cacheDropThreshold: 0.5,
  cacheExpiryGapSeconds: 300,
  contextWarnRatio: 0.75,
  stepDropDelta: 0.25,
  stepDropMinUncachedTokens: 8000,
  stepDropMinCacheLossTokens: 5000,
  stepDropCacheRetentionRatio: 0.85,
};

const TOOL_LABELS = {
  run_command: "终端",
  read_file: "读文件",
  edit_file: "编辑",
  write_file: "写文件",
  search_web: "搜索",
  search_marketplace: "搜市场",
  invoke_subagent: "子代理",
  send_message: "子代理",
  define_subagent: "子代理",
  manage_subagents: "子代理",
  manage_task: "任务",
  call_mcp_tool: "MCP",
  list_resources: "MCP",
  read_resource: "MCP",
  list_plugin_accounts: "账号",
  swarm: "Swarm",
  run_workflow: "工作流",
  schedule: "定时",
  update_steps: "进度",
  update_focus: "进度",
  ask_question: "提问",
  exit_plan_mode: "交接执行",
  enter_plan_mode: "回退规划",
};

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
      return { ...DEFAULT_CONFIG, ...parsed };
    }
  } catch {
    // fallback to default
  }
  return DEFAULT_CONFIG;
}

function lookupContextLimit(modelName, cfg) {
  if (!modelName) return null;
  const lowered = String(modelName).toLowerCase();
  for (const entry of cfg.geminiContextWindows || []) {
    const prefix = String(entry.prefix || "").toLowerCase();
    const limit = Number(entry.limit);
    if (prefix && lowered.startsWith(prefix) && Number.isFinite(limit) && limit > 0) {
      return limit;
    }
  }
  return null;
}

function formatSuffixPart(p) {
  if (p === "xhigh") return "XHigh";
  return p.charAt(0).toUpperCase() + p.slice(1);
}

function formatModelShort(modelName) {
  if (!modelName) return "";
  const raw = String(modelName).trim();
  const lowered = raw.toLowerCase();
  const g4Match =
    lowered.match(/^gemini-4-([a-z0-9]+)(?:-(.+))?$/) ||
    lowered.match(/^gemini-(neon|carbon|argon|hydrogen|helium)(?:-(.+))?$/);
  if (g4Match) {
    const family = g4Match[1].charAt(0).toUpperCase() + g4Match[1].slice(1);
    const suffix = g4Match[2]
      ? " " +
        g4Match[2]
          .split(/[-_]+/)
          .filter(Boolean)
          .map(formatSuffixPart)
          .join(" ")
      : "";
    return `${family}${suffix}`;
  }
  const gLegacy = lowered.match(/^gemini-([0-9.]+)(?:-(.+))?$/);
  if (gLegacy) {
    const ver = gLegacy[1];
    const suffix = gLegacy[2]
      ? " " +
        gLegacy[2]
          .split(/[-_]+/)
          .filter(Boolean)
          .map(formatSuffixPart)
          .join(" ")
      : "";
    return `Gemini ${ver}${suffix}`;
  }
  const claudeNew = lowered.match(/^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-(.+))?$/);
  if (claudeNew) {
    const family = claudeNew[1].charAt(0).toUpperCase() + claudeNew[1].slice(1);
    const ver = claudeNew[3] ? `${claudeNew[2]}.${claudeNew[3]}` : claudeNew[2];
    const tailParts = (claudeNew[4] || "")
      .split(/[-_]+/)
      .filter((p) => p && !/^\d{8}$/.test(p))
      .map(formatSuffixPart);
    const suffix = tailParts.length > 0 ? ` ${tailParts.join(" ")}` : "";
    return `${family} ${ver}${suffix}`;
  }
  const claudeOld = lowered.match(/^claude-(\d+)(?:-(\d+))?-([a-z]+)(?:-(.+))?$/);
  if (claudeOld) {
    const family = claudeOld[3].charAt(0).toUpperCase() + claudeOld[3].slice(1);
    const ver = claudeOld[2] ? `${claudeOld[1]}.${claudeOld[2]}` : claudeOld[1];
    return `${family} ${ver}`;
  }
  return raw;
}

function fmtTok(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtDuration(seconds) {
  if (seconds >= 3600) return `${(seconds / 3600).toFixed(1)}h`;
  if (seconds >= 60) return `${(seconds / 60).toFixed(1)}m`;
  return `${Math.round(seconds)}s`;
}

function parseTs(iso) {
  if (!iso || typeof iso !== "string") return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms / 1000;
}

function extractUserPrompt(content) {
  if (!content || typeof content !== "string") return "";
  const match = content.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/);
  const raw = match ? match[1] : content;
  const oneLine = raw.replace(/\s+/g, " ").trim();
  if (oneLine.length <= 22) return oneLine;
  return `${oneLine.slice(0, 22)}…`;
}

function summarizeAction(toolCalls) {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
    return { actionLabel: "回复", isReply: true, handoffAction: null };
  }
  const names = toolCalls
    .map((t) => (t && typeof t.name === "string" ? t.name : ""))
    .filter(Boolean);
  if (names.length === 0) {
    return { actionLabel: "工具", isReply: false, handoffAction: null };
  }
  const hasExitPlan = names.includes("exit_plan_mode");
  const hasEnterPlan = names.includes("enter_plan_mode");
  const handoffAction = hasExitPlan ? "to_execute" : hasEnterPlan ? "to_plan" : null;

  // Ignore pure UI bookkeeping tools if paired with a substantive tool
  const substantive = names.filter((n) => n !== "update_steps" && n !== "update_focus");
  const effective = substantive.length > 0 ? substantive : names;
  if (hasExitPlan) {
    return { actionLabel: TOOL_LABELS.exit_plan_mode, isReply: false, handoffAction };
  }
  if (hasEnterPlan) {
    return { actionLabel: TOOL_LABELS.enter_plan_mode, isReply: false, handoffAction };
  }

  const mapped = effective.map((n) => TOOL_LABELS[n] || n.replace(/_/g, " "));
  const unique = [...new Set(mapped)];

  if (unique.length === 1) {
    const label = unique[0];
    return {
      actionLabel: effective.length > 1 ? `${label}×${effective.length}` : label,
      isReply: false,
      handoffAction,
    };
  }
  return {
    actionLabel: `${unique[0]}+${unique[1]}`,
    isReply: false,
    handoffAction,
  };
}

function objectiveDropFacts(curr, prev, gapThresholdSec) {
  if (!prev) return [];
  const facts = [];
  const currTs = parseTs(curr.createdAt);
  const prevTs = parseTs(prev.createdAt);
  if (currTs !== null && prevTs !== null) {
    const gap = currTs - prevTs;
    if (gap >= gapThresholdSec) facts.push(`距上次 ${fmtDuration(gap)}`);
  }
  if (curr.model && prev.model && curr.model !== prev.model) {
    const short = formatModelShort(curr.model);
    facts.push(short ? `切至 ${short}` : "模型切换");
  }
  if (prev.isCompactionStep) {
    facts.push("上下文压缩");
  } else if (prev.totalInput > 0 && curr.totalInput < prev.totalInput * 0.85) {
    facts.push("上下文缩减");
  }
  return facts;
}

function detectStepDrop(curr, prev, cfg, sameModelCompare = false) {
  if (!prev || curr.isCompactionStep || prev.isCompactionStep || curr.compaction) {
    return null;
  }
  const delta = prev.hitRate - curr.hitRate;
  const cacheLost = prev.cacheReadTokens - curr.cacheReadTokens;
  if (
    delta >= cfg.stepDropDelta &&
    curr.inputTokens >= cfg.stepDropMinUncachedTokens &&
    cacheLost >= cfg.stepDropMinCacheLossTokens &&
    curr.cacheReadTokens < prev.cacheReadTokens * cfg.stepDropCacheRetentionRatio
  ) {
    return {
      seq: curr.seq,
      prevHitRate: prev.hitRate,
      currHitRate: curr.hitRate,
      uncachedTokens: curr.inputTokens,
      cacheLostTokens: cacheLost,
      sameModelCompare: Boolean(sameModelCompare),
      facts: objectiveDropFacts(curr, prev, cfg.cacheExpiryGapSeconds),
    };
  }
  return null;
}

function readActiveRecord() {
  const activeFile = path.join(DATA_DIR, "active.json");
  try {
    if (fs.existsSync(activeFile)) {
      return JSON.parse(fs.readFileSync(activeFile, "utf-8"));
    }
  } catch {
    // ignore
  }
  return null;
}

const BRAIN_ROOTS = [
  path.join(os.homedir(), ".gemini", "antigravity", "brain"),
  path.join(os.homedir(), ".gemini", "antigravity-ide", "brain"),
  path.join(os.homedir(), ".gemini", "antigravity-cli", "brain"),
];

const summaryCache = new Map();

function inspectConversationHeader(transcriptPath, mtimeMs, fallbackId) {
  const cached = summaryCache.get(transcriptPath);
  if (cached && cached.mtimeMs === mtimeMs) return cached;
  let title = "";
  let isInteractive = false;
  let fd = null;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const buf = Buffer.alloc(65536);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    const chunk = buf.toString("utf-8", 0, bytesRead);
    for (const line of chunk.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let item;
      try {
        item = JSON.parse(line);
      } catch {
        continue;
      }
      if (item.type === "USER_INPUT") {
        const isExplicit =
          item.source === "USER_EXPLICIT" ||
          (typeof item.content === "string" && item.content.includes("<USER_REQUEST>"));
        if (isExplicit) {
          isInteractive = true;
          const candidateTitle = extractUserPrompt(item.content);
          if (candidateTitle) {
            title = candidateTitle;
            break;
          }
        }
      }
    }
  } catch {
    // ignore
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
  const entry = {
    mtimeMs,
    title: title || fallbackId.slice(0, 8),
    isInteractive,
  };
  if (summaryCache.size > 128) summaryCache.clear();
  summaryCache.set(transcriptPath, entry);
  return entry;
}

function resolveConversationById(convId) {
  if (!convId || !/^[a-zA-Z0-9_-]{1,128}$/.test(convId)) return null;
  let best = null;
  for (const brainDir of BRAIN_ROOTS) {
    const logDir = path.join(brainDir, convId, ".system_generated", "logs");
    const fullPath = path.join(logDir, "transcript_full.jsonl");
    const compactPath = path.join(logDir, "transcript.jsonl");
    const chosen = fs.existsSync(fullPath)
      ? fullPath
      : fs.existsSync(compactPath)
        ? compactPath
        : null;
    if (!chosen) continue;
    try {
      const st = fs.statSync(chosen);
      if (!best || st.mtimeMs > best.mtimeMs) {
        best = { id: convId, transcriptPath: chosen, mtimeMs: st.mtimeMs };
      }
    } catch {
      // ignore
    }
  }
  return best;
}

function buildRecentConversations(discovered, target, activeId) {
  const list = discovered.slice(0, 8);
  if (target && !list.some((c) => c.id === target.id)) {
    list.push(target);
  }
  return list.map((c) => ({
    id: c.id,
    title:
      c.title || inspectConversationHeader(c.transcriptPath, c.mtimeMs, c.id).title,
    updatedAt: new Date(c.mtimeMs).toISOString(),
    isActive: c.id === activeId,
  }));
}

function discoverConversations() {
  const found = new Map();

  for (const brainDir of BRAIN_ROOTS) {
    if (!fs.existsSync(brainDir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const logDir = path.join(brainDir, ent.name, ".system_generated", "logs");
      const fullPath = path.join(logDir, "transcript_full.jsonl");
      const compactPath = path.join(logDir, "transcript.jsonl");
      const chosen = fs.existsSync(fullPath)
        ? fullPath
        : fs.existsSync(compactPath)
          ? compactPath
          : null;
      if (!chosen) continue;
      try {
        const st = fs.statSync(chosen);
        const existing = found.get(ent.name);
        if (!existing || st.mtimeMs > existing.mtimeMs) {
          found.set(ent.name, {
            id: ent.name,
            transcriptPath: chosen,
            mtimeMs: st.mtimeMs,
          });
        }
      } catch {
        // ignore
      }
    }
  }

  const active = readActiveRecord();
  if (active?.conversationId && active?.transcriptPath && fs.existsSync(active.transcriptPath)) {
    try {
      const st = fs.statSync(active.transcriptPath);
      found.set(active.conversationId, {
        id: active.conversationId,
        transcriptPath: active.transcriptPath,
        mtimeMs: Math.max(st.mtimeMs, (active.updatedAt || 0) * 1000),
      });
    } catch {
      // ignore
    }
  }

  const candidates = Array.from(found.values())
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 48)
    .map((c) => {
      const header = inspectConversationHeader(c.transcriptPath, c.mtimeMs, c.id);
      return {
        ...c,
        title: header.title,
        isInteractive: header.isInteractive,
      };
    });

  const interactive = candidates.filter((c) => c.isInteractive);
  const other = candidates.filter((c) => !c.isInteractive);
  return interactive.length > 0 ? interactive.slice(0, 12) : other.slice(0, 12);
}

let transcriptCache = null;

function parseTranscript(transcriptPath, cfg = DEFAULT_CONFIG) {
  const cfgKey = JSON.stringify(cfg);
  let fileStat = null;
  try {
    fileStat = fs.statSync(transcriptPath);
    if (
      transcriptCache &&
      transcriptCache.path === transcriptPath &&
      transcriptCache.mtimeMs === fileStat.mtimeMs &&
      transcriptCache.size === fileStat.size &&
      transcriptCache.cfgKey === cfgKey
    ) {
      return transcriptCache.result;
    }
  } catch {
    // fallback to readFileSync
  }

  const raw = fs.readFileSync(transcriptPath, "utf-8");
  const lines = raw.split(/\r?\n/);
  const planners = [];
  const turns = [];
  let currentTurn = null;
  let turnCounter = 0;
  let sawCompactionMarker = false;
  let pendingCompactionStep = null;
  let hasOrchestration = false;
  let currentPhase = null;
  let explicitPlanSignal = false;
  let plannerModel = "";
  let executorModel = "";
  const plannerModelSet = new Set();
  const executorModelSet = new Set();
  const lastStepByModel = new Map();

  for (const line of lines) {
    if (!line.trim()) continue;
    let item;
    try {
      item = JSON.parse(line);
    } catch {
      continue;
    }
    const stepIndex = item.step_index;
    if (typeof stepIndex !== "number") continue;

    const stepTypeUpper = String(item.type || "").toUpperCase();
    const isCompactionType =
      stepTypeUpper.includes("COMPACT") ||
      stepTypeUpper.includes("CHECKPOINT") ||
      stepTypeUpper.includes("SUMMARIZ");

    if (item.type === "USER_INPUT") {
      const isExplicit =
        item.source === "USER_EXPLICIT" ||
        (typeof item.content === "string" && item.content.includes("<USER_REQUEST>"));
      if (isExplicit) {
        if (hasOrchestration) {
          currentPhase = "plan";
          explicitPlanSignal = false;
        }
        turnCounter += 1;
        currentTurn = {
          turnNumber: turnCounter,
          prompt: extractUserPrompt(item.content) || `第 ${turnCounter} 轮`,
          steps: [],
        };
        turns.push(currentTurn);
      }
    } else if (item.type === "SYSTEM_MESSAGE") {
      const sysContent = String(item.content || "");
      if (
        sysContent.includes("Plan mode is off") ||
        sysContent.includes("runs on the execution model")
      ) {
        hasOrchestration = true;
        currentPhase = "execute";
        explicitPlanSignal = false;
      } else if (
        sysContent.includes("[plan review]") ||
        sysContent.includes("Plan mode is on")
      ) {
        hasOrchestration = true;
        currentPhase = "plan";
        explicitPlanSignal = true;
      }
    } else if (isCompactionType) {
      const inputTokens = Number(item.input_tokens || 0);
      const cacheReadTokens = Number(item.cache_read_tokens || 0);
      const outputTokens = Number(item.output_tokens || 0);
      if (inputTokens === 0 && cacheReadTokens === 0 && outputTokens === 0) {
        sawCompactionMarker = true;
        continue;
      }

      if (!currentTurn) {
        turnCounter += 1;
        currentTurn = {
          turnNumber: turnCounter,
          prompt: "上下文压缩",
          steps: [],
        };
        turns.push(currentTurn);
      }

      const totalInput = inputTokens + cacheReadTokens;
      const compaction = {
        fromTokens: totalInput,
        toTokens: null,
        kind: "explicit",
      };
      const model = String(item.model || "");
      const stepObj = {
        stepIndex,
        seq: currentTurn.steps.length + 1,
        actionLabel: "压缩",
        isReply: false,
        isCompactionStep: true,
        model,
        modelLabel: formatModelShort(model),
        phase: currentPhase,
        handoffAction: null,
        createdAt: item.created_at || null,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        totalInput,
        hitRate: totalInput > 0 ? cacheReadTokens / totalInput : 0,
        compaction,
        handoff: null,
        drop: null,
      };
      planners.push(stepObj);
      currentTurn.steps.push(stepObj);
      if (model) lastStepByModel.set(model, stepObj);
      pendingCompactionStep = stepObj;
      sawCompactionMarker = false;
    } else if (item.type === "PLANNER_RESPONSE") {
      const inputTokens = Number(item.input_tokens || 0);
      const cacheReadTokens = Number(item.cache_read_tokens || 0);
      const outputTokens = Number(item.output_tokens || 0);
      if (inputTokens === 0 && cacheReadTokens === 0 && outputTokens === 0) continue;

      if (!currentTurn) {
        turnCounter += 1;
        currentTurn = {
          turnNumber: turnCounter,
          prompt: `第 ${turnCounter} 轮`,
          steps: [],
        };
        turns.push(currentTurn);
      }

      const totalInput = inputTokens + cacheReadTokens;
      const model = String(item.model || "");
      const prevPlanner = planners.length > 0 ? planners[planners.length - 1] : null;
      const isSameModelAsPrev =
        !prevPlanner || !model || !prevPlanner.model || prevPlanner.model === model;
      let compaction = null;
      if (pendingCompactionStep && pendingCompactionStep.compaction) {
        // Backfill the true post-compaction context size onto the CHECKPOINT step itself
        pendingCompactionStep.compaction.toTokens = totalInput;
        pendingCompactionStep = null;
      } else if (prevPlanner && prevPlanner.totalInput > 0 && totalInput < prevPlanner.totalInput) {
        const dropAbs = prevPlanner.totalInput - totalInput;
        const dropRatio = dropAbs / prevPlanner.totalInput;
        if (sawCompactionMarker) {
          compaction = {
            fromTokens: prevPlanner.totalInput,
            toTokens: totalInput,
            kind: "explicit",
          };
        } else if (isSameModelAsPrev && dropRatio >= 0.2 && dropAbs >= 10_000) {
          compaction = {
            fromTokens: prevPlanner.totalInput,
            toTokens: totalInput,
            kind: "inferred",
          };
        }
      }
      sawCompactionMarker = false;

      const { actionLabel, isReply, handoffAction } = summarizeAction(item.tool_calls);
      let stepPhase = currentPhase;
      if (handoffAction === "to_execute") {
        hasOrchestration = true;
        stepPhase = "plan";
        if (model) {
          plannerModel = model;
          plannerModelSet.add(model);
          if (executorModel === model) executorModel = "";
        }
      } else if (handoffAction === "to_plan") {
        hasOrchestration = true;
        stepPhase = "execute";
        if (model) {
          executorModel = model;
          executorModelSet.add(model);
          if (plannerModel === model) plannerModel = "";
        }
      } else if (stepPhase === "execute") {
        if (model) {
          executorModel = model;
          executorModelSet.add(model);
          if (plannerModel === model) plannerModel = "";
        }
      } else if (stepPhase === "plan") {
        if (model) {
          if (!plannerModel || model === plannerModel || explicitPlanSignal) {
            plannerModel = model;
            plannerModelSet.add(model);
            if (executorModel === model) executorModel = "";
          } else {
            // A different model responded after USER_INPUT without explicit plan handoff:
            // treat as standalone rather than guessing it replaced the planner.
            stepPhase = null;
          }
        }
      }
      explicitPlanSignal = false;

      const stepObj = {
        stepIndex,
        seq: currentTurn.steps.length + 1,
        actionLabel,
        isReply,
        isCompactionStep: false,
        model,
        modelLabel: formatModelShort(model),
        phase: stepPhase,
        handoffAction,
        createdAt: item.created_at || null,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        totalInput,
        hitRate: totalInput > 0 ? cacheReadTokens / totalInput : 0,
        compaction,
        handoff: null,
        drop: null,
      };

      const prevSameModel = model ? lastStepByModel.get(model) || null : null;
      const isModelSwitch = Boolean(
        prevPlanner && model && prevPlanner.model && model !== prevPlanner.model
      );
      const isOrchHandoff = Boolean(
        isModelSwitch &&
          (hasOrchestration ||
            prevPlanner.handoffAction ||
            (stepObj.phase && prevPlanner.phase && stepObj.phase !== prevPlanner.phase))
      );

      if (isOrchHandoff) {
        const handoffBase = {
          fromModel: prevPlanner.model,
          fromModelLabel: prevPlanner.modelLabel || formatModelShort(prevPlanner.model),
          toModel: model,
          toModelLabel: stepObj.modelLabel,
          fromPhase: prevPlanner.phase,
          toPhase: stepObj.phase,
          uncachedTokens: inputTokens,
          reusedCacheTokens: cacheReadTokens,
        };
        if (!prevSameModel) {
          stepObj.handoff = { kind: "cold_start", ...handoffBase };
          stepObj.drop = null;
        } else {
          stepObj.handoff = { kind: "resume", ...handoffBase };
          stepObj.drop = detectStepDrop(stepObj, prevSameModel, cfg, true);
        }
      } else {
        stepObj.drop = detectStepDrop(stepObj, prevPlanner, cfg, false);
      }

      planners.push(stepObj);
      currentTurn.steps.push(stepObj);
      if (model) lastStepByModel.set(model, stepObj);

      if (handoffAction === "to_execute") {
        currentPhase = "execute";
        explicitPlanSignal = false;
      } else if (handoffAction === "to_plan") {
        currentPhase = "plan";
        explicitPlanSignal = true;
      }
    }
  }

  if (hasOrchestration) {
    for (const s of planners) {
      if (!s.phase && s.model) {
        if (plannerModelSet.has(s.model)) s.phase = "plan";
        else if (executorModelSet.has(s.model)) s.phase = "execute";
      }
      if (s.handoff) {
        if (!s.handoff.fromPhase && s.handoff.fromModel) {
          if (plannerModelSet.has(s.handoff.fromModel)) s.handoff.fromPhase = "plan";
          else if (executorModelSet.has(s.handoff.fromModel)) s.handoff.fromPhase = "execute";
        }
        if (!s.handoff.toPhase && s.handoff.toModel) {
          if (plannerModelSet.has(s.handoff.toModel)) s.handoff.toPhase = "plan";
          else if (executorModelSet.has(s.handoff.toModel)) s.handoff.toPhase = "execute";
        }
      }
    }
  }

  const nonEmptyTurns = turns.filter((t) => t.steps.length > 0).map((t) => {
    const sumIn = t.steps.reduce((acc, s) => acc + s.inputTokens, 0);
    const sumCache = t.steps.reduce((acc, s) => acc + s.cacheReadTokens, 0);
    const sumOut = t.steps.reduce((acc, s) => acc + s.outputTokens, 0);
    const sumTotal = sumIn + sumCache;
    const last = t.steps[t.steps.length - 1];
    const compactedSteps = t.steps.filter((s) => s.compaction !== null);
    const turnCompaction =
      compactedSteps.length > 0 ? compactedSteps[compactedSteps.length - 1].compaction : null;
    const isCompactionOnly = t.steps.every((s) => s.isCompactionStep);
    const dropSteps = t.steps.filter((s) => s.drop !== null);
    let worstDrop = null;
    for (const s of dropSteps) {
      if (
        !worstDrop ||
        s.drop.cacheLostTokens > worstDrop.cacheLostTokens ||
        (s.drop.cacheLostTokens === worstDrop.cacheLostTokens &&
          s.drop.uncachedTokens > worstDrop.uncachedTokens)
      ) {
        worstDrop = s.drop;
      }
    }

    const breakdownMap = new Map();
    for (const s of t.steps) {
      if (!s.model) continue;
      const key = `${s.phase || ""}|${s.model}`;
      let entry = breakdownMap.get(key);
      if (!entry) {
        entry = {
          model: s.model,
          modelLabel: s.modelLabel || formatModelShort(s.model),
          phase: s.phase || null,
          stepCount: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          hitRate: 0,
        };
        breakdownMap.set(key, entry);
      }
      entry.stepCount += 1;
      entry.inputTokens += s.inputTokens;
      entry.cacheReadTokens += s.cacheReadTokens;
      entry.outputTokens += s.outputTokens;
    }
    const modelBreakdown = Array.from(breakdownMap.values()).map((e) => {
      const tot = e.inputTokens + e.cacheReadTokens;
      return { ...e, hitRate: tot > 0 ? e.cacheReadTokens / tot : 0 };
    });

    const handoffSteps = t.steps.filter((s) => s.handoff !== null);
    const lastHandoff =
      handoffSteps.length > 0 ? handoffSteps[handoffSteps.length - 1].handoff : null;

    return {
      turnNumber: t.turnNumber,
      prompt: t.prompt,
      stepCount: t.steps.length,
      hitRate: sumTotal > 0 ? sumCache / sumTotal : 0,
      inputTokens: sumIn,
      outputTokens: sumOut,
      latestTotalInput: last.totalInput,
      updatedAt: last.createdAt,
      isCompactionOnly,
      compaction: turnCompaction,
      dropCount: dropSteps.length,
      worstDrop,
      modelBreakdown,
      lastHandoff,
      steps: t.steps,
    };
  });

  const result = {
    planners,
    turns: nonEmptyTurns,
    orchestrationMeta: {
      enabled: hasOrchestration,
      plannerModel,
      executorModel,
      plannerModels: Array.from(plannerModelSet),
      executorModels: Array.from(executorModelSet),
    },
  };
  if (fileStat) {
    transcriptCache = {
      path: transcriptPath,
      mtimeMs: fileStat.mtimeMs,
      size: fileStat.size,
      cfgKey,
      result,
    };
  }
  return result;
}

function computeMetrics(requestedConvId) {
  const cfg = loadConfig();
  const discovered = discoverConversations();
  const active = readActiveRecord();
  const hasInteractiveDiscovered = discovered.some((c) => c.isInteractive);
  let activeIsInteractive = null;
  if (active?.conversationId && active?.transcriptPath && fs.existsSync(active.transcriptPath)) {
    try {
      const st = fs.statSync(active.transcriptPath);
      activeIsInteractive = inspectConversationHeader(
        active.transcriptPath,
        st.mtimeMs,
        active.conversationId
      ).isInteractive;
    } catch {
      activeIsInteractive = null;
    }
  }
  const usableActiveId =
    active?.conversationId && (!hasInteractiveDiscovered || activeIsInteractive !== false)
      ? active.conversationId
      : null;
  const activeId = usableActiveId || discovered[0]?.id || null;

  let target = null;
  if (requestedConvId) {
    let activeMatch = null;
    if (
      active?.conversationId === requestedConvId &&
      active?.transcriptPath &&
      fs.existsSync(active.transcriptPath)
    ) {
      try {
        const st = fs.statSync(active.transcriptPath);
        const header = inspectConversationHeader(
          active.transcriptPath,
          st.mtimeMs,
          active.conversationId
        );
        activeMatch = {
          id: active.conversationId,
          transcriptPath: active.transcriptPath,
          mtimeMs: Math.max(st.mtimeMs, (active.updatedAt || 0) * 1000),
          title: header.title,
          isInteractive: header.isInteractive,
        };
      } catch {
        activeMatch = null;
      }
    }
    target =
      discovered.find((c) => c.id === requestedConvId) ||
      activeMatch ||
      resolveConversationById(requestedConvId) ||
      null;
  }
  const pinnedMissing = Boolean(requestedConvId && !target);
  if (!target && activeId) {
    target = discovered.find((c) => c.id === activeId) || null;
  }
  if (!target) {
    target = discovered[0] || null;
  }
  const recentConversations = buildRecentConversations(discovered, target, activeId);

  if (!target) {
    return {
      ok: false,
      error: "尚未发现本地会话日志（发一条消息后点击刷新）",
      conversationId: null,
      pinnedMissing,
      recentConversations,
      model: "",
      modelLabel: "",
      updatedAt: null,
      isFirstStep: false,
      turnNumber: 0,
      turnSteps: 0,
      turnHitRate: 0,
      turnInputTokens: 0,
      turnOutputTokens: 0,
      latestInputTokens: 0,
      latestCacheReadTokens: 0,
      latestTotalInput: 0,
      latestHitRate: 0,
      contextLimit: null,
      contextRatio: null,
      contextWarnRatio: cfg.contextWarnRatio,
      cacheDropThreshold: cfg.cacheDropThreshold,
      dropFacts: [],
      currentTurnDrop: null,
      currentTurnDropCount: 0,
      currentTurnHandoff: null,
      currentTurnModels: [],
      orchestration: null,
      tighterContextWarn: null,
      recentTurns: [],
    };
  }

  const { planners, turns, orchestrationMeta } = parseTranscript(target.transcriptPath, cfg);
  if (planners.length === 0 || turns.length === 0) {
    return {
      ok: false,
      error: "当前会话尚无模型调用记录",
      conversationId: target.id,
      pinnedMissing,
      recentConversations,
      model: "",
      modelLabel: "",
      updatedAt: null,
      isFirstStep: false,
      turnNumber: 0,
      turnSteps: 0,
      turnHitRate: 0,
      turnInputTokens: 0,
      turnOutputTokens: 0,
      latestInputTokens: 0,
      latestCacheReadTokens: 0,
      latestTotalInput: 0,
      latestHitRate: 0,
      contextLimit: null,
      contextRatio: null,
      contextWarnRatio: cfg.contextWarnRatio,
      cacheDropThreshold: cfg.cacheDropThreshold,
      dropFacts: [],
      currentTurnDrop: null,
      currentTurnDropCount: 0,
      currentTurnHandoff: null,
      currentTurnModels: [],
      orchestration: null,
      tighterContextWarn: null,
      recentTurns: [],
    };
  }

  const latest = planners[planners.length - 1];
  const prev = planners.length >= 2 ? planners[planners.length - 2] : null;
  const currentTurn = turns[turns.length - 1];
  const prevTurn = turns.length >= 2 ? turns[turns.length - 2] : null;

  let latestModel = latest.model;
  if (!latestModel) {
    for (let i = planners.length - 1; i >= 0; i--) {
      if (planners[i].model) {
        latestModel = planners[i].model;
        break;
      }
    }
  }

  const modelLabel = formatModelShort(latestModel);
  const distinctModels = [];
  const seenModelSet = new Set();
  const lastByModel = new Map();
  for (const p of planners) {
    if (!p.model) continue;
    lastByModel.set(p.model, p);
    if (!seenModelSet.has(p.model)) {
      seenModelSet.add(p.model);
      distinctModels.push(p.model);
    }
  }
  if (orchestrationMeta.enabled) {
    distinctModels.sort((a, b) => {
      const rank = (m) => {
        if (m === orchestrationMeta.plannerModel) return 0;
        if (m === orchestrationMeta.executorModel) return 1;
        if (m === latestModel) return 2;
        return 3;
      };
      return rank(a) - rank(b);
    });
  }
  const sessionModels = distinctModels.map((m) => {
    const lastStep = lastByModel.get(m) || null;
    const isCurrentPlanner = orchestrationMeta.enabled && m === orchestrationMeta.plannerModel;
    const isCurrentExecutor = orchestrationMeta.enabled && m === orchestrationMeta.executorModel;
    let role = null;
    if (orchestrationMeta.enabled) {
      if (isCurrentPlanner) role = "plan";
      else if (isCurrentExecutor) role = "execute";
      else if (orchestrationMeta.plannerModels.includes(m)) role = "plan";
      else if (orchestrationMeta.executorModels.includes(m)) role = "execute";
    }
    const isActiveRole = !orchestrationMeta.enabled
      ? true
      : isCurrentPlanner || isCurrentExecutor || m === latestModel;
    return {
      model: m,
      modelLabel: formatModelShort(m),
      role,
      retired: Boolean(orchestrationMeta.enabled && !isActiveRole),
      contextLimit: lookupContextLimit(m, cfg),
      isCurrent: m === latestModel,
      latestTotalInput: lastStep ? lastStep.totalInput : 0,
      latestCacheReadTokens: lastStep ? lastStep.cacheReadTokens : 0,
      latestHitRate: lastStep ? lastStep.hitRate : 0,
      latestUpdatedAt: lastStep ? lastStep.createdAt : null,
    };
  });
  const primaryModel =
    orchestrationMeta.enabled && orchestrationMeta.plannerModel
      ? orchestrationMeta.plannerModel
      : latestModel;
  const orchestration = {
    enabled: orchestrationMeta.enabled,
    currentPhase: latest.phase || null,
    primaryModel,
    models: sessionModels,
  };

  const isFirstStep = planners.length === 1;
  const firstInTurn = currentTurn.steps[0];
  const firstIdx = planners.indexOf(firstInTurn);
  const refPrev = firstIdx > 0 ? planners[firstIdx - 1] : prev;

  const currentTurnDrop = !isFirstStep ? currentTurn.worstDrop : null;
  const currentTurnHandoff = !isFirstStep ? currentTurn.lastHandoff || null : null;
  const rawDropFacts = [];
  if (!isFirstStep) {
    if (currentTurn.hitRate < cfg.cacheDropThreshold && !firstInTurn.handoff) {
      rawDropFacts.push(...objectiveDropFacts(firstInTurn, refPrev, cfg.cacheExpiryGapSeconds));
    }
    if (currentTurnDrop && Array.isArray(currentTurnDrop.facts)) {
      rawDropFacts.push(...currentTurnDrop.facts);
    }
  }
  const dropFacts = [...new Set(rawDropFacts)];

  const contextLimit = lookupContextLimit(latestModel, cfg);
  const contextRatio = contextLimit ? latest.totalInput / contextLimit : null;

  let tighterContextWarn = null;
  if (contextLimit !== null) {
    let tightest = null;
    for (const m of sessionModels) {
      if (m.retired || m.model === latestModel || m.contextLimit === null || m.contextLimit >= contextLimit) {
        continue;
      }
      if (!tightest || m.contextLimit < tightest.contextLimit) {
        tightest = m;
      }
    }
    if (tightest) {
      const tightRatio = latest.totalInput / tightest.contextLimit;
      if (tightRatio >= cfg.contextWarnRatio) {
        tighterContextWarn = {
          model: tightest.model,
          modelLabel: tightest.modelLabel,
          role: tightest.role,
          contextLimit: tightest.contextLimit,
          ratio: tightRatio,
        };
      }
    }
  }

  const currentTurnCompaction =
    currentTurn.compaction ||
    (prevTurn && prevTurn.isCompactionOnly && prevTurn.compaction && prevTurn.compaction.toTokens !== null
      ? prevTurn.compaction
      : null);

  return {
    ok: true,
    conversationId: target.id,
    pinnedMissing,
    recentConversations,
    model: latestModel,
    modelLabel,
    updatedAt: latest.createdAt,
    isFirstStep,
    turnNumber: currentTurn.turnNumber,
    turnSteps: currentTurn.stepCount,
    turnHitRate: currentTurn.hitRate,
    turnInputTokens: currentTurn.inputTokens,
    turnOutputTokens: currentTurn.outputTokens,
    latestInputTokens: latest.inputTokens,
    latestCacheReadTokens: latest.cacheReadTokens,
    latestTotalInput: latest.totalInput,
    latestHitRate: latest.hitRate,
    contextLimit,
    contextRatio,
    contextWarnRatio: cfg.contextWarnRatio,
    cacheDropThreshold: cfg.cacheDropThreshold,
    dropFacts,
    currentTurnDrop,
    currentTurnDropCount: !isFirstStep ? currentTurn.dropCount || 0 : 0,
    currentTurnHandoff,
    currentTurnModels: currentTurn.modelBreakdown || [],
    orchestration,
    tighterContextWarn,
    currentTurnCompaction,
    recentTurns: turns.slice(-10).reverse(),
  };
}

const server = new Server(
  { name: "cache-hit-monitor", version: "0.4.2" },
  { capabilities: { tools: {}, resources: {} } }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => ({
  resources: [
    {
      uri: APP_URI,
      name: "Cache Hit Monitor",
      mimeType: "text/html;profile=mcp-app",
      _meta: { ui: { prefersBorder: false } },
    },
  ],
}));

server.setRequestHandler(ReadResourceRequestSchema, async (req) => {
  if (req.params.uri !== APP_URI) {
    throw new Error(`Unknown resource: ${req.params.uri}`);
  }
  const html = fs.readFileSync(APP_HTML_PATH, "utf-8");
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: "text/html;profile=mcp-app",
        text: html,
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "open_cache_monitor",
      title: "Cache Monitor",
      description: "Open the Cache Hit Monitor side pane.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        "com.google.antigravity/ui": {
          entrypoints: [{ type: "aux_pane", title: "Cache Monitor" }],
        },
      },
    },
    {
      name: "get_cache_metrics",
      title: "Get Cache Metrics",
      description: "Read latest prompt cache and context metrics from local transcript.",
      inputSchema: {
        type: "object",
        properties: {
          conversationId: { type: "string" },
        },
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: { visibility: ["app"] },
      },
    },
  ],
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { name, arguments: args } = req.params;
  if (name !== "open_cache_monitor" && name !== "get_cache_metrics") {
    throw new Error(`Unknown tool: ${name}`);
  }
  const convId =
    args && typeof args.conversationId === "string" ? args.conversationId : undefined;
  const metrics = computeMetrics(convId);

  let text = "Cache Monitor opened.";
  if (metrics.ok) {
    const ctxText =
      metrics.contextLimit !== null && metrics.contextRatio !== null
        ? `${fmtTok(metrics.latestTotalInput)}/${fmtTok(metrics.contextLimit)} (${(
            metrics.contextRatio * 100
          ).toFixed(1)}%)`
        : fmtTok(metrics.latestTotalInput);
    text = `Turn ${metrics.turnNumber} | Cache ${(metrics.turnHitRate * 100).toFixed(1)}% | Context ${ctxText}`;
  }

  return {
    content: [{ type: "text", text }],
    structuredContent: metrics,
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);
