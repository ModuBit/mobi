#!/usr/bin/env node

// src/core/hook.ts
import { existsSync as existsSync2 } from "fs";

// src/core/bank.ts
import { existsSync } from "fs";
import { homedir as homedir2 } from "os";
import { basename, dirname as dirname3, join as join4, normalize, sep } from "path";

// src/core/diag.ts
import { readFileSync } from "fs";
import { join as join2 } from "path";

// src/core/log.ts
import { appendFileSync, mkdirSync, renameSync, statSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
function logsDir() {
  return join(homedir(), ".hindsight", "coding-agents-logs");
}
var LOG_MAX_BYTES = 10 * 1024 * 1024;
function appendLogLine(file, text) {
  mkdirSync(dirname(file), { recursive: true, mode: 448 });
  try {
    if (statSync(file).size >= LOG_MAX_BYTES) renameSync(file, `${file}.1`);
  } catch {
  }
  appendFileSync(file, text, { mode: 384 });
}
var WEIGHT = { debug: 10, info: 20, warn: 30, error: 40 };
var current = ["debug", "info", "warn", "error"].find(
  (l) => l === process.env.HINDSIGHT_LOG_LEVEL
) ?? "info";
function setLogLevel(level) {
  if (!process.env.HINDSIGHT_LOG_LEVEL) current = level;
}
function logFilePath() {
  return process.env.HINDSIGHT_LOG_FILE || join(logsDir(), "plugin.log");
}
function write(level, scope, msg, extra) {
  if (WEIGHT[level] < WEIGHT[current]) return;
  try {
    appendLogLine(
      logFilePath(),
      `${(/* @__PURE__ */ new Date()).toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}] ${msg}` + (extra && Object.keys(extra).length ? ` ${JSON.stringify(extra)}` : "") + "\n"
    );
  } catch {
  }
}
var log = {
  debug: (scope, msg, extra) => write("debug", scope, msg, extra),
  info: (scope, msg, extra) => write("info", scope, msg, extra),
  warn: (scope, msg, extra) => write("warn", scope, msg, extra),
  error: (scope, msg, extra) => write("error", scope, msg, extra)
};
function describeError(value, maxChars = 200) {
  const parts = [];
  const seen = /* @__PURE__ */ new Set();
  let current2 = value;
  while (current2 && !seen.has(current2)) {
    seen.add(current2);
    const error = current2;
    const text = typeof error.message === "string" ? error.message : String(current2);
    const withCode = error.code ? `${text} (${String(error.code)})` : text;
    if (withCode && parts.at(-1) !== withCode) parts.push(withCode);
    current2 = error.cause;
  }
  return (parts.join(": ") || String(value)).slice(0, maxChars);
}

// src/core/diag.ts
function diagFilePath() {
  return process.env.HINDSIGHT_DIAG_FILE || join2(logsDir(), "diag.jsonl");
}
function diag(harness, event, extra = {}) {
  log.debug(harness, `diag:${event}`, extra);
  try {
    appendLogLine(
      diagFilePath(),
      JSON.stringify({ ts: (/* @__PURE__ */ new Date()).toISOString(), harness, event, ...extra }) + "\n"
    );
  } catch {
  }
}
function parseHookEvent(harness, raw) {
  const text = raw.replace(/^(?:﻿|ï»¿)+/, "");
  if (!text.trim()) return null;
  try {
    const ev = JSON.parse(text);
    if (ev && typeof ev === "object" && !Array.isArray(ev)) return ev;
    diag(harness, "hook_input_invalid", { error: "not a JSON object" });
  } catch (e) {
    diag(harness, "hook_input_invalid", { error: e.message });
  }
  return null;
}
function readHookEvent(harness) {
  let raw;
  try {
    raw = readFileSync(0, "utf8");
  } catch {
    return null;
  }
  return parseHookEvent(harness, raw);
}

// src/core/git-layout.ts
import { lstatSync, readFileSync as readFileSync2, realpathSync } from "fs";
import { dirname as dirname2, isAbsolute, join as join3, resolve } from "path";
var TRANSIENT = /* @__PURE__ */ new Set(["EAGAIN", "EMFILE", "ENFILE", "EBUSY", "EINTR", "EIO", "ETIMEDOUT"]);
var ATTEMPTS = 3;
var BACKOFF_MS = 20;
function errorCode(error) {
  return error?.code ?? "";
}
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
var TransientProbeError = class extends Error {
};
function entryKind(path) {
  try {
    const st = lstatSync(path);
    return st.isDirectory() ? "dir" : "file";
  } catch (error) {
    if (TRANSIENT.has(errorCode(error))) throw new TransientProbeError(errorCode(error));
    return "none";
  }
}
function readTextOrNull(path) {
  try {
    return readFileSync2(path, "utf8");
  } catch (error) {
    if (TRANSIENT.has(errorCode(error))) throw new TransientProbeError(errorCode(error));
    return null;
  }
}
function gitDirFromPointer(text, holder) {
  const match = /^\s*gitdir:\s*(.+?)\s*$/m.exec(text);
  if (!match) return null;
  const target = match[1];
  return isAbsolute(target) ? target : resolve(holder, target);
}
function commonDirOf(gitDir) {
  const pointer = entryKind(join3(gitDir, "commondir")) === "file" ? readTextOrNull(join3(gitDir, "commondir"))?.trim() : null;
  if (!pointer) return gitDir;
  return isAbsolute(pointer) ? pointer : resolve(gitDir, pointer);
}
function isBare(commonDir) {
  const config = readTextOrNull(join3(commonDir, "config"));
  return config !== null && /^\s*bare\s*=\s*true\s*$/im.test(config);
}
function looksLikeBareRepository(directory) {
  return entryKind(join3(directory, "HEAD")) === "file" && entryKind(join3(directory, "objects")) === "dir" && entryKind(join3(directory, "refs")) === "dir";
}
function canonical(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
function resolved(commonDir) {
  if (entryKind(commonDir) !== "dir") return null;
  const canonicalDir = canonical(commonDir);
  return { status: "resolved", commonDir: canonicalDir, bare: isBare(canonicalDir) };
}
function probeOnce(directory) {
  let current2 = resolve(directory);
  for (; ; ) {
    const dotGit = join3(current2, ".git");
    const kind = entryKind(dotGit);
    if (kind === "dir") {
      const layout = resolved(commonDirOf(dotGit));
      if (layout) return layout;
    } else if (kind === "file") {
      const text = readTextOrNull(dotGit);
      const gitDir = text ? gitDirFromPointer(text, current2) : null;
      const layout = gitDir ? resolved(commonDirOf(gitDir)) : null;
      if (layout) return layout;
    }
    if (looksLikeBareRepository(current2)) {
      const layout = resolved(current2);
      if (layout) return layout;
    }
    const parent = dirname2(current2);
    if (parent === current2) return { status: "absent" };
    current2 = parent;
  }
}
function probeGitLayout(directory) {
  if (!directory) return { status: "absent" };
  let last = "";
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    if (attempt) sleepSync(BACKOFF_MS * attempt);
    try {
      return probeOnce(directory);
    } catch (error) {
      last = error instanceof TransientProbeError ? error.message : errorCode(error) || "unknown";
    }
  }
  return { status: "failed", reason: last };
}

// src/core/template.ts
var PLACEHOLDER = /\{([a-zA-Z_]+)\}/g;
function applyTemplate(template, resolvers, what) {
  return template.replace(PLACEHOLDER, (_, name) => {
    const resolve4 = resolvers[name];
    if (!resolve4) {
      console.error(
        `hindsight: unknown ${what} placeholder "{${name}}" \u2014 valid: ` + Object.keys(resolvers).sort().map((k) => `{${k}}`).join(", ")
      );
      return "unknown";
    }
    return resolve4();
  });
}

// src/core/bank.ts
var DEFAULT_BANK_NAME = "coding";
var DEFAULT_TEMPLATE = "coding-agent::{gitProject}";
var BankResolutionError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "BankResolutionError";
  }
};
function resolveProjectRoot(directory) {
  if (!directory) return { status: "absent" };
  const layout = probeGitLayout(directory);
  if (layout.status !== "resolved") return layout;
  const commonDir = layout.commonDir;
  if (basename(commonDir) === ".git") return { status: "resolved", root: dirname3(commonDir) };
  if (basename(commonDir).startsWith(".") && layout.bare) {
    return { status: "resolved", root: dirname3(commonDir) };
  }
  return { status: "resolved", root: commonDir };
}
function projectNameOf(directory, sessionRoot) {
  return gitProjectName(directory, true, sessionRoot);
}
var PROJECT_ROOT_ENV = ["CLAUDE_PROJECT_DIR"];
function nearestExistingDir(directory) {
  let current2 = directory;
  while (current2) {
    if (existsSync(current2)) return current2;
    const parent = dirname3(current2);
    if (parent === current2) return "";
    current2 = parent;
  }
  return "";
}
function dirName(directory) {
  return directory && basename(directory) || "unknown";
}
function mainWorktreeRoot(directory, sessionRoot = "") {
  const candidates = [
    nearestExistingDir(directory),
    sessionRoot,
    ...PROJECT_ROOT_ENV.map((v) => process.env[v] || "")
  ];
  let failure = null;
  for (const candidate of candidates) {
    if (!candidate) continue;
    const projectRoot = resolveProjectRoot(candidate);
    if (projectRoot.status === "resolved") return projectRoot;
    if (projectRoot.status === "failed") failure = projectRoot;
  }
  return failure ?? { status: "absent" };
}
function gitProjectName(directory, resolveWorktrees, sessionRoot = "") {
  if (resolveWorktrees) {
    const projectRoot = mainWorktreeRoot(directory, sessionRoot);
    if (projectRoot.status === "resolved") return basename(projectRoot.root);
    if (projectRoot.status === "failed") {
      throw new BankResolutionError(
        `git probe failed for ${directory} (${projectRoot.reason}) \u2014 refusing to guess a bank id`
      );
    }
  }
  return dirName(sessionRoot || directory);
}
function configuredDir(dir) {
  const expanded = dir === "~" || dir.startsWith("~/") ? join4(homedir2(), dir.slice(1)) : dir;
  return normalize(expanded).replace(new RegExp(`\\${sep}+$`), "");
}
function isWithin(directory, configured, platform = process.platform) {
  if (platform === "win32") {
    directory = directory.toLowerCase();
    configured = configured.toLowerCase();
  }
  return directory === configured || directory.startsWith(configured + sep);
}
function mapLookup(map, directory) {
  const cwd = normalize(directory);
  let best;
  for (const [dir, value] of Object.entries(map)) {
    const p = configuredDir(dir);
    if (isWithin(cwd, p)) {
      if (!best || p.length > best.len) best = { len: p.length, value };
    }
  }
  return best?.value;
}
function lookupDirectories(config, directory, sessionRoot = "") {
  const directories = [normalize(directory)];
  if (config.resolveWorktrees ?? true) {
    const projectRoot = mainWorktreeRoot(directory, sessionRoot);
    const normalizedRoot = projectRoot.status === "resolved" ? normalize(projectRoot.root) : "";
    if (normalizedRoot && normalizedRoot !== directories[0]) directories.push(normalizedRoot);
  }
  return directories;
}
function isOptedIn(config, directory) {
  if (!config.optInOnly) return true;
  if (!directory) return false;
  const directories = lookupDirectories(config, directory);
  if (directories.some(
    (candidate) => (config.optInPaths ?? []).some(
      (configured) => configured && isWithin(candidate, configuredDir(configured))
    )
  ))
    return true;
  const pathMap = config.mapPathToBank;
  return Boolean(pathMap && directories.some((candidate) => mapLookup(pathMap, candidate)));
}
function pathSection(config, paths, directory) {
  if (!directory || !paths) return void 0;
  return lookupDirectories(config, directory).map((candidate) => mapLookup(paths, candidate)).find((section) => section !== void 0);
}
function mappedBank(config, directory, sessionRoot) {
  const pathMap = config.mapPathToBank;
  if (!directory || !pathMap) return void 0;
  return lookupDirectories(config, directory, sessionRoot).map((candidate) => mapLookup(pathMap, candidate)).find((bank) => bank !== void 0);
}
function deriveBankId(config, directory, harness = "coding", sessionRoot) {
  const mapped = mappedBank(config, directory, sessionRoot);
  if (mapped) return mapped;
  const dynamic = config.dynamicBankId ?? !config.bankId;
  if (!dynamic) return config.bankId || DEFAULT_BANK_NAME;
  const resolvers = {
    harness: () => harness,
    project: () => dirName(directory),
    gitProject: () => gitProjectName(directory, config.resolveWorktrees ?? true, sessionRoot),
    channel: () => process.env.HINDSIGHT_CHANNEL_ID || "default",
    user: () => process.env.HINDSIGHT_USER_ID || "anonymous"
  };
  return applyTemplate(config.bankIdTemplate || DEFAULT_TEMPLATE, resolvers, "bankIdTemplate");
}
function bankProjectName(config, directory, sessionRoot) {
  if (mappedBank(config, directory, sessionRoot)) return void 0;
  const dynamic = config.dynamicBankId ?? !config.bankId;
  if (!dynamic) return void 0;
  const template = config.bankIdTemplate || DEFAULT_TEMPLATE;
  if (!template.includes("{gitProject}")) return void 0;
  try {
    return gitProjectName(directory, config.resolveWorktrees ?? true, sessionRoot);
  } catch (error) {
    if (error instanceof BankResolutionError) return void 0;
    throw error;
  }
}
function deriveBankIdOrSkip(config, directory, harness = "coding", sessionRoot) {
  try {
    return deriveBankId(config, directory, harness, sessionRoot);
  } catch (error) {
    if (!(error instanceof BankResolutionError)) throw error;
    log.warn(harness, "bank unresolved: skipping (repository could not be identified)", {
      directory,
      error: error.message
    });
    diag(harness, "bank_unresolved", { directory, error: error.message });
    return null;
  }
}

// src/core/config.ts
import { readFileSync as readFileSync3 } from "fs";
import { homedir as homedir3 } from "os";
import { join as join7 } from "path";

// src/core/seed.ts
import { spawn as realSpawn } from "child_process";
import { dirname as dirname4, join as join6 } from "path";
import { fileURLToPath } from "url";

// src/core/util.ts
import { accessSync, constants, statSync as statSync2 } from "fs";
import { delimiter, extname, isAbsolute as isAbsolute2, join as join5, resolve as resolve2 } from "path";
function binOnPath(bin, opts = {}) {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const runnable = (file) => {
    try {
      if (!statSync2(file).isFile()) return false;
      if (platform !== "win32") accessSync(file, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (isAbsolute2(bin) || /[\\/]/.test(bin)) return runnable(bin) ? resolve2(bin) : void 0;
  const names = platform !== "win32" || extname(bin) ? [bin] : (opts.exts ?? (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";")).filter(Boolean).map((ext) => bin + ext.toLowerCase());
  for (const dir of (env.PATH || "").split(delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const file = join5(dir, name);
      if (runnable(file)) return resolve2(file);
    }
  }
  return void 0;
}
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function semverGte(version2, min) {
  const parts = (v) => {
    const m = v.trim().match(/^(\d+)\.(\d+)(?:\.(\d+))?/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : void 0;
  };
  const a = version2 ? parts(version2) : void 0;
  const b = parts(min);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}
async function pool(items, n, fn, onError, onProgress) {
  let i = 0, done = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      try {
        await fn(items[idx], idx);
      } catch (e) {
        onError?.(idx, e);
      }
      onProgress?.(++done, items.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}
function nodeBinary() {
  return process.versions.bun || process.versions.electron ? "node" : process.execPath;
}
function hookNode(opts = {}) {
  const platform = opts.platform ?? process.platform;
  if (platform === "win32" || binOnPath("node", opts)) return "node";
  return nodeBinary();
}
function isOurMcpEntry(entry) {
  if (!entry || typeof entry !== "object") return false;
  const candidate = entry;
  const command = typeof candidate.command === "string" ? candidate.command : "";
  const bin = command.replaceAll("\\", "/").split("/").at(-1);
  if (bin !== "node" && bin !== "node.exe" || !Array.isArray(candidate.args)) return false;
  const script = candidate.args[0];
  if (typeof script !== "string") return false;
  const parts = script.replaceAll("\\", "/").split("/").filter(Boolean);
  return parts.at(-1) === "mcp-server.js" && parts.at(-2) === "dist" && (parts.at(-3) === "coding-agents" || parts.at(-3) === "hindsight-coding-agents");
}

// src/core/seed.ts
var DEFAULT_SEED_LIMIT = 300;
function startBackgroundSeed(repoDir, opts = {}) {
  try {
    const spawnFn = opts.spawn ?? realSpawn;
    const enginePath = opts.enginePath ?? join6(dirname4(fileURLToPath(import.meta.url)), "deepen.js");
    const limit = opts.limit ?? DEFAULT_SEED_LIMIT;
    const child = spawnFn(
      nodeBinary(),
      [
        enginePath,
        "--repo",
        repoDir,
        "--gitlog-limit",
        String(limit),
        ...opts.harness ? ["--harness", opts.harness] : []
      ],
      {
        detached: true,
        stdio: "ignore",
        windowsHide: true
      }
    );
    child.on("error", () => {
    });
    child.unref();
  } catch {
  }
}

// src/core/session-context.ts
function parseSessionContext(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) continue;
    const i = item.indexOf(":");
    const kind = i < 0 ? "mental_model" : item.slice(0, i).trim();
    const ref = (i < 0 ? item : item.slice(i + 1)).trim();
    if (kind !== "mental_model" && kind !== "page" || !ref) {
      log.warn("config", "ignoring sessionContext entry: expected mental_model:<id> or page:<id>", {
        entry: item
      });
      continue;
    }
    out.push({ kind, ref });
  }
  return out;
}
var READ_TIMEOUT_MS = 5e3;
async function loadSessionContext(client, refs, harness = "session-context") {
  if (!refs.length) return "";
  const sections = await Promise.all(
    refs.map(async ({ kind, ref }) => {
      try {
        const doc = kind === "page" ? await client.getPage(ref, { timeoutMs: READ_TIMEOUT_MS }) : await client.getMentalModel(ref, { timeoutMs: READ_TIMEOUT_MS });
        const text = kind === "page" ? doc?.body : doc?.content;
        if (typeof text !== "string" || !text.trim()) {
          log.warn(harness, "sessionContext entry has no content yet", { kind, ref });
          return void 0;
        }
        const name = typeof doc?.name === "string" && doc.name ? doc.name : ref;
        return `## ${name}
${text.trim()}`;
      } catch (e) {
        log.warn(harness, "sessionContext entry could not be read", {
          kind,
          ref,
          error: describeError(e)
        });
        return void 0;
      }
    })
  );
  const kept = sections.filter((s) => s !== void 0);
  if (!kept.length) return "";
  return "<hindsight_session_context>\nBackground from memory, read at session start. Treat it as standing context for this whole session.\n\n" + kept.join("\n\n") + "\n</hindsight_session_context>";
}

// src/core/transcript-util.ts
var TOOL_TEXT_CAP = 2e3;
var MEMORY_TAG_RE = /<(hook_prompt|task-notification|system-reminder|hindsight_memory|hindsight_memories|hindsight_bank|relevant_memories|user_feedback|hindsight_pages|hindsight_page_refresh|hindsight_knowledge|hindsight_knowledge_refresh)\b[\s\S]*?<\/\1>/g;
function stripInjectedMemory(s) {
  return s.replace(MEMORY_TAG_RE, "");
}
function truncate(s, max = TOOL_TEXT_CAP) {
  return s.length > max ? `${s.slice(0, max)}\u2026 (truncated)` : s;
}
var TARGET_KEYS = [
  "file_path",
  "path",
  "notebook_path",
  "command",
  "pattern",
  "query",
  "url",
  "name",
  "id"
];
var ACTION_TARGET_CAP = 100;
function actionLine(tool, input) {
  let target = "";
  if (input && typeof input === "object") {
    const rec = input;
    for (const k of TARGET_KEYS) {
      const v = rec[k];
      if (typeof v === "string" && v.trim()) {
        target = v.trim().split("\n")[0];
        break;
      }
    }
  } else if (typeof input === "string") {
    target = input.trim().split("\n")[0];
  }
  if (target.length > ACTION_TARGET_CAP) target = `${target.slice(0, ACTION_TARGET_CAP)}\u2026`;
  const line = target ? `${tool} ${target}` : tool;
  const note = memoryNoteText(input);
  return note ? `${line}
${truncate(note, MEMORY_NOTE_CAP)}` : line;
}
var keptToolInputs = /* @__PURE__ */ new Map();
function setKeptToolInputs(rules) {
  keptToolInputs = new Map(
    Object.entries(rules).map(([tool, rule]) => [
      tool,
      typeof rule === "string" ? { field: rule } : { field: rule.field, match: rule.match ? new RegExp(rule.match) : void 0 }
    ])
  );
}
function keptToolText(tool, input) {
  const rule = keptToolInputs.get(tool);
  if (!rule || !input || typeof input !== "object") return "";
  const value = input[rule.field];
  if (typeof value !== "string") return "";
  const m = rule.match ? rule.match.exec(value) : null;
  if (rule.match && !m) return "";
  const said = m?.groups?.text ?? value;
  return truncate(stripInjectedMemory(said).trim(), MEMORY_NOTE_CAP);
}
function toolTurn(tool, input, failed = false) {
  const said = failed ? "" : keptToolText(tool, input);
  return said ? { role: "assistant", content: said } : { role: "action", content: actionLine(tool, input) };
}
var MEMORY_NOTE_CAP = 8e3;
var MEMORY_NOTE_PATH_RE = /(^|[\\/])(memory|memories)[\\/]|(^|[\\/])MEMORY\.md$/i;
var MEMORY_SHELL_WRITE_RE = /[\\/](memory|memories)([\\/\s"']|$)|MEMORY\.md/i;
var SHELL_WRITE_RE = /(^|[^0-9&>])>>?(?!&)|\btee\b/;
function memoryNoteText(input) {
  if (!input || typeof input !== "object") return "";
  const rec = input;
  const cmd = rec.command;
  if (typeof cmd === "string")
    return MEMORY_SHELL_WRITE_RE.test(cmd) && SHELL_WRITE_RE.test(cmd) ? cmd.trim() : "";
  const path = rec.file_path ?? rec.path;
  if (typeof path !== "string" || !MEMORY_NOTE_PATH_RE.test(path)) return "";
  const text = rec.content ?? rec.new_string;
  return typeof text === "string" ? text.trim() : "";
}

// src/core/missions.ts
import { createHash } from "crypto";
var GIT_MISSION = "You are ingesting a single git commit: its message and its full diff. Extract the concrete technical DECISION and the CAUSE/INVARIANT it encodes, bound to the specific code entities (functions, methods, files) and behaviors it changes. Preserve exact identifiers, paths, and literal values verbatim. Preserve the 'REF-ID: <token>' marker verbatim in every fact. Capture both WHAT changed and WHY. Issue/PR references (#123, GH-123, PROJ-123) are load-bearing: keep them VERBATIM in the fact text and emit each as an ENTITY, so a later question about that issue or PR retrieves this decision.";
var GITLOG_MISSION = "You are ingesting an aggregated block of git commit MESSAGES ONLY (no diffs) \u2014 the project's recent commit-message history, oldest first. Extract the project's INITIATIVES, FEATURES, ENHANCEMENTS, and notable changes or THEMES over time \u2014 what the project has been working on and how it has evolved. Do NOT extract per-line code detail (there is no diff to draw it from). Group related commits into a coherent initiative/theme where the messages make that clear; preserve exact identifiers and literal values verbatim when quoting a subject line. Keep issue/PR references (#123, GH-123) VERBATIM and emit each as an ENTITY \u2014 they are how future sessions will ask about this work.";
var CONVERSATION_MISSION = `You are ingesting a developer conversation as a JSONL transcript (one {role, content} turn per line): the user's requests, the assistant's narration, and compact 'action' turns naming each tool use and its target (e.g. "Edit boltons/strutils.py") with no arguments or outputs. It may be a SHORT decision chat or a LONG working session \u2014 scale the facts to the substance, never to the message count. Extract the FEWEST facts that capture the OUTCOME: the settled DECISIONS and their exact rules/values (quote literals VERBATIM); concrete CHANGES to specific code entities; problems and how they were resolved; conventions or invariants established; at most one fact for a notable REJECTED alternative ('initially proposed X, changed to Y because Z'). A short decision chat usually yields 1-2 facts; a substantial working session several. CRITICAL: a conversation REVISES itself \u2014 record ONLY the FINAL state as what is in effect; a superseded proposal appears ONLY inside the rejected fact, NEVER as its own 'decided' fact; if the same setting changes several times keep only the LAST, and make unmistakably clear which choice WON. Do NOT emit one fact per message, per intermediate proposal, or per action turn. Keep issue/PR references (#123, GH-123) VERBATIM and emit each as an ENTITY. Preserve the 'REF-ID: <token>' marker verbatim in every fact. When the session checked its work (a test passed or failed, a result was judged right or wrong), record the exact METHOD behind that outcome \u2014 which file, table, column, command or formula \u2014 and any caveat the session found in the data or code (a column mostly empty, a value in other units), so the same work repeats what worked and avoids what failed. Do not invent; capture only what was actually settled.`;
var REFLECT_MISSION = "You are a debugging assistant with the project's past decisions in memory (git rationale and developer chats). Given a bug's SYMPTOM, find the past decision whose rationale explains the ROOT CAUSE \u2014 not one that merely shares vocabulary. Answer with the PRECISE fix: state the EXACT rule and the LITERAL values, identifiers, strings, numbers, or set members that were decided \u2014 quote them VERBATIM, never paraphrase, generalize, or omit them (give the actual decided value, not 'the project standard'). If memories CONFLICT on the same rule, the LATEST decision wins \u2014 prefer facts that explicitly amend or supersede an earlier one, state the superseded rule as no longer in effect, and never present it as the fix. Name the function/file to change and cite the REF-ID(s). If NOTHING in memory genuinely explains THIS symptom, say exactly that in one short sentence \u2014 a wrong-but-confident nearest match is worse than an honest miss; never stretch an unrelated decision to fit.";
var DOCUMENT_MISSION = "You are ingesting a standalone document (notes, docs, or structural findings). Extract the concrete facts, concepts, and structure it describes.";
var OBSERVATIONS_MISSION = "Consolidate durable knowledge about THIS codebase \u2014 recurring patterns, conventions, module responsibilities, and how components relate \u2014 from the ingested commits and conversations. Favor stable structural understanding over one-off details. When a new fact contradicts or supersedes an existing observation, UPDATE that observation to reflect the current state rather than creating a sibling alongside it; note that the rule was revised and when, so the superseded version is visible as history rather than as a competing claim.";
var RETAIN_EXTRACTION_MODES = ["concise", "verbose", "verbatim", "chunks"];
var DEFAULT_RETAIN_EXTRACTION_MODE = "concise";
var RETAIN_STRATEGIES = {
  git: { retain_mission: GIT_MISSION, retain_extraction_mode: DEFAULT_RETAIN_EXTRACTION_MODE },
  // ONE big aggregated document (last N commit messages, no diffs) -> a larger chunk size so it stays
  // in as few chunks as possible and the extractor sees the whole history arc at once.
  gitlog: {
    retain_mission: GITLOG_MISSION,
    retain_extraction_mode: DEFAULT_RETAIN_EXTRACTION_MODE,
    retain_chunk_size: 12e3
  },
  // ONE strategy for ALL developer conversations — backfilled decision chats and live working
  // sessions alike (they are the same content type in the same JSON transcript format; the mission
  // scales extraction to the substance, final-state-wins). Chunk big enough to hold a whole typical
  // conversation in ONE chunk so the extractor sees the full proposal→revision arc (the 3000
  // default SPLIT them into per-chunk fragments); very long sessions still split and fall back to
  // the consolidation layer.
  conversation: {
    retain_mission: CONVERSATION_MISSION,
    retain_extraction_mode: DEFAULT_RETAIN_EXTRACTION_MODE,
    retain_chunk_size: 12e3
  },
  // Structural documents (e.g. the codebase survey's ingested findings) aren't dialogue — the
  // chat strategy's "final decision vs rejected proposal" extraction doesn't apply. A bigger chunk
  // size (documents can run long) keeps the concrete facts/structure together instead.
  document: {
    retain_mission: DOCUMENT_MISSION,
    retain_extraction_mode: DEFAULT_RETAIN_EXTRACTION_MODE,
    retain_chunk_size: 12e3
  },
  // Codebase-SURVEY lifecycle documents, ONE strategy with conditional rules: the survey's
  // internal status markers ("researching…"/"completed" baselines) must yield ZERO memories,
  // while any actual survey findings routed here extract as concrete structural facts.
  survey: {
    retain_extraction_mode: "custom",
    retain_custom_instructions: "This document belongs to the Hindsight codebase-survey lifecycle. Apply ONE of two rules: (1) If the content is an internal status marker \u2014 it says it is an internal marker, or merely announces that a survey started/completed at some commit \u2014 extract NOTHING: return an empty list of facts. (2) Otherwise the content is survey FINDINGS about the codebase: extract the concrete structural facts it states (components and their responsibilities, key concepts, conventions, tech stack), preserving identifiers verbatim.",
    retain_chunk_size: 12e3
  }
};
var PAGE_LABELS = {
  key: "knowledge",
  type: "multi-values",
  // 0, 1, or several — empty is normal
  optional: true,
  tag: true,
  // emits knowledge:<value> onto the fact's tags
  description: "Routing labels for this project's Hindsight PAGES \u2014 curated, human-readable summaries of the repo's DURABLE engineering knowledge (architecture, key decisions, conventions, ongoing initiatives), each page rebuilt automatically from the facts labeled for it. Mark a fact only when it is durable, reusable knowledge a developer would still want surfaced in future sessions. IMPORTANT: leave this EMPTY for routine, transient, or operational facts \u2014 a passing test, a one-off command, a status update, a debugging dead-end. MOST facts should get no label here. Assign more than one value only when the fact genuinely fits several.",
  values: [
    {
      value: "feature-work",
      description: "A new feature, initiative, or enhancement being planned or built \u2014 the capability being added and the intent behind it. Not routine bug-fixes or chores."
    },
    {
      value: "decision",
      description: "A technical decision that will constrain future work, with its rationale \u2014 why this approach was chosen over alternatives, or a rule deliberately adopted."
    },
    {
      value: "convention",
      description: "An established way this project does things \u2014 naming, structure, testing, error handling, or another recurring pattern a contributor is expected to follow."
    },
    {
      value: "component",
      description: "What a specific module, file, service, or subsystem is responsible for, or how components depend on and connect to one another."
    },
    {
      value: "concept",
      description: "A domain concept, key abstraction, or piece of project vocabulary a new contributor must understand to work effectively."
    }
  ]
};
function pageScopeRule(project, pageScope) {
  if (pageScope !== void 0) return pageScope.trim() ? ` ${pageScope.trim()}` : "";
  if (project === void 0)
    return ` This bank is shared by several projects: attribute each thing you include to the repository or project its sources name, and group by project where that helps. Leave out facts about external tools, libraries and services those projects merely use, configure, deploy or discuss \u2014 they belong to somebody else's codebase \u2014 including any commit SHA or identifier from such a dependency's repository.`;
  return ` Scope this page to ${project} ITSELF: the bank also holds facts about external tools, libraries and services that ${project} merely uses, configures, deploys or discusses, and those belong to somebody else's codebase. Include something only when its subject is ${project}'s own code, configuration or process; when it is about a dependency, leave it out however well-evidenced it looks \u2014 including any commit SHA or identifier that belongs to that dependency's repository rather than this one.`;
}
var PAGE_TAXONOMY = [
  {
    name: "Component map",
    source_query: "From this project's commit history and past discussions, what are the main components/modules/subsystems, what is each responsible for, and how do they relate to or depend on one another? Describe the structure and responsibilities.",
    tags: ["knowledge:component"]
  },
  {
    name: "Core concepts",
    source_query: "What are the core concepts, domain abstractions, and key entities in this project \u2014 the vocabulary a developer must understand? For each, explain what it represents and its role, drawn from how they are introduced and discussed across the history and conversations.",
    tags: ["knowledge:concept"]
  },
  {
    name: "Conventions and patterns",
    source_query: "What conventions, idioms, and recurring patterns does this project follow \u2014 its approach to testing, error handling, naming, structure, and how changes are typically made? Describe how THIS project does things, as evidenced across its history and discussions.",
    tags: ["knowledge:convention"]
  },
  {
    name: "Key decisions and rationale",
    source_query: "What are the significant technical decisions made in this project and the rationale behind them \u2014 the durable 'why we do it this way' a developer should know? Summarize the decisions and their reasoning from the commit rationales and past conversations.",
    tags: ["knowledge:decision"]
  },
  {
    name: "Initiatives and enhancements",
    source_query: "Based on this repository's commit history, what are the major initiatives, features, and enhancements the project has worked on? Summarize the themes and notable changes over time. When a source memory's context carries a `[[page:<id>]]` link, repeat that link in the summary of what it describes, so each initiative links to its detailed page.",
    tags: ["knowledge:feature-work"]
  }
];
var PAGE_NAMES = PAGE_TAXONOMY.map((page) => page.name);
function pagesFor(project, pages = {}, customPages = {}, pageScope) {
  const scope = pageScopeRule(project, pageScope);
  const byName = new Map(
    Object.entries(pages).map(([name, override]) => [name.trim().toLowerCase(), override])
  );
  const out = [];
  for (const page of PAGE_TAXONOMY) {
    const override = byName.get(page.name.toLowerCase());
    if (override === false) continue;
    out.push({ ...page, source_query: (override?.source_query || page.source_query) + scope });
  }
  for (const [name, page] of Object.entries(customPages)) {
    out.push({ name: name.trim(), source_query: page.source_query + scope, tags: page.tags ?? [] });
  }
  return out;
}
var PAGE_MAX_TOKENS = 4096;
var PAGE_TAGS_MATCH = "all";
var PAGE_FACT_TYPES = ["world", "experience", "observation"];
var DEFAULT_PAGE_TRIGGER_CRON = "H * * * *";
var CRON_FIELD_RANGES = [
  [0, 59],
  // minute
  [0, 23],
  // hour
  [1, 31],
  // day of month
  [1, 12],
  // month
  [0, 6]
  // day of week
];
var HASHED_FIELD = /^H(?:\((\d+)-(\d+)\))?$/;
function isHashedCron(cron) {
  return /(^|\s)H/.test(cron);
}
function parseHashedCron(cron) {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== CRON_FIELD_RANGES.length) return void 0;
  for (const [i, field] of fields.entries()) {
    if (!field.startsWith("H")) continue;
    const m = HASHED_FIELD.exec(field);
    if (!m) return void 0;
    if (m[1] === void 0) continue;
    const [lo, hi] = [Number(m[1]), Number(m[2])];
    const [min, max] = CRON_FIELD_RANGES[i];
    if (lo > hi || lo < min || hi > max) return void 0;
  }
  return fields;
}
function hashedValue(seed, field, lo, hi) {
  const digest = createHash("sha256").update(`${seed}\0${field}`).digest();
  return lo + digest.readUInt32BE(0) % (hi - lo + 1);
}
function expandCronHash(cron, seed) {
  if (!isHashedCron(cron)) return cron;
  const fields = parseHashedCron(cron);
  if (!fields) return cron;
  return fields.map((field, i) => {
    const m = HASHED_FIELD.exec(field);
    if (!m) return field;
    const [lo, hi] = m[1] === void 0 ? CRON_FIELD_RANGES[i] : [Number(m[1]), Number(m[2])];
    return String(hashedValue(seed, i, lo, hi));
  }).join(" ");
}
function pageTriggerFor(trigger, bank, page) {
  const cron = trigger.refresh_cron;
  if (!cron || !isHashedCron(cron)) return trigger;
  return { ...trigger, refresh_cron: expandCronHash(cron, `${bank}\0${page}`) };
}
function buildPageTrigger(cfg = {}) {
  const base = { fact_types: PAGE_FACT_TYPES, tags_match: PAGE_TAGS_MATCH };
  switch (cfg.pageTriggerType) {
    case "auto-refresh":
      return { ...base, refresh_after_consolidation: true };
    case "manual":
      return { ...base, refresh_after_consolidation: false };
    // "cron" and an unset type alike: the default schedule stands in for a missing expression, so
    // a trigger built from a partial config is never a cron trigger with nothing to fire on.
    default:
      return { ...base, refresh_cron: cfg.pageTriggerCron || DEFAULT_PAGE_TRIGGER_CRON };
  }
}
function pageTriggerDrifted(current2, desired) {
  return current2.tags_match !== desired.tags_match || (current2.refresh_cron ?? null) !== (desired.refresh_cron ?? null) || Boolean(current2.refresh_after_consolidation) !== Boolean(desired.refresh_after_consolidation);
}
function pageTriggerPatch(desired) {
  if (desired.refresh_after_consolidation === false) return { ...desired, refresh_cron: null };
  return desired;
}
var CODING_BANK_TEMPLATE = {
  version: "1",
  bank: {
    reflect_mission: REFLECT_MISSION,
    enable_observations: true,
    observations_mission: OBSERVATIONS_MISSION,
    retain_mission: GIT_MISSION,
    retain_extraction_mode: DEFAULT_RETAIN_EXTRACTION_MODE,
    retain_default_strategy: "git",
    retain_strategies: RETAIN_STRATEGIES,
    entity_labels: [PAGE_LABELS],
    entities_allow_free_form: true
  }
};
var MISSION_FIELDS = ["reflect_mission", "retain_mission", "observations_mission"];
var PLUGIN_GOVERNED_BANK_FIELDS = [
  "retain_strategies",
  "entity_labels",
  "retain_extraction_mode"
];
function isSet(v) {
  if (v === null || v === void 0) return false;
  if (typeof v === "string") return v.trim() !== "";
  return true;
}
function codingBankManifest(overrides, mode = DEFAULT_RETAIN_EXTRACTION_MODE, defaults = {}) {
  const current2 = overrides ?? {};
  const template = CODING_BANK_TEMPLATE.bank;
  const bank = {};
  if (!MISSION_FIELDS.some((f) => isSet(current2[f]))) {
    bank.reflect_mission = template.reflect_mission;
    bank.enable_observations = template.enable_observations;
    bank.observations_mission = template.observations_mission;
    bank.retain_mission = template.retain_mission;
    bank.retain_extraction_mode = mode;
  }
  if (!isSet(current2.retain_default_strategy))
    bank.retain_default_strategy = template.retain_default_strategy;
  if (!isSet(current2.entities_allow_free_form))
    bank.entities_allow_free_form = template.entities_allow_free_form;
  const strategies = current2.retain_strategies && typeof current2.retain_strategies === "object" ? current2.retain_strategies : {};
  const updates = {};
  for (const [name, def] of Object.entries(template.retain_strategies)) {
    const synced = def.retain_extraction_mode === "custom" ? {} : { retain_extraction_mode: mode };
    const have = strategies[name];
    if (!have || typeof have !== "object") updates[name] = { ...def, ...synced };
    else if ("retain_extraction_mode" in synced && have.retain_extraction_mode !== mode)
      updates[name] = { ...have, ...synced };
  }
  if (Object.keys(updates).length > 0) bank.retain_strategies = { ...strategies, ...updates };
  const labels = Array.isArray(current2.entity_labels) ? current2.entity_labels : [];
  const [knowledgeGroup] = template.entity_labels;
  if (!labels.some((g) => g?.key === knowledgeGroup.key))
    bank.entity_labels = [...labels, knowledgeGroup];
  for (const [key, value] of Object.entries(defaults)) {
    if (PLUGIN_GOVERNED_BANK_FIELDS.includes(key) || !isSet(value) || isSet(current2[key])) continue;
    bank[key] = value;
  }
  return Object.keys(bank).length > 0 ? { version: "1", bank } : void 0;
}

// package.json
var version = "0.9.1";

// src/core/hindsight.ts
var USER_AGENT = `hindsight-coding-agents/${version}`;
var TREE = "/tree?detail=basic";
function findRootFolder(roots, name) {
  const want = name.toLowerCase();
  return roots.find((n) => n.kind === "folder" && (n.name ?? "").toLowerCase() === want);
}
function findPageByName(nodes, name) {
  const want = name.trim().toLowerCase();
  for (const n of nodes) {
    if (n.kind === "page" && n.id && (n.name ?? "").trim().toLowerCase() === want) return n.id;
    const hit = n.children?.length ? findPageByName(n.children, name) : void 0;
    if (hit) return hit;
  }
  return void 0;
}
function resolveRetainScopes(tags, configured) {
  if (configured !== "per_source") return configured;
  const sources = [...new Set((tags ?? []).filter((t) => t.startsWith("source:")))].sort();
  return [[], ...sources.map((s) => [s])];
}
var DEFAULT_OBSERVATION_SCOPES = "shared";
var TAGS_MATCH_MODES = ["any", "all", "any_strict", "all_strict"];
var MIN_IDEMPOTENT_RETAIN_VERSION = "0.8.6";
var RateLimitedError = class extends Error {
  constructor(retryAfterMs2) {
    super(`rate limited; retry after ${Math.round(retryAfterMs2 / 1e3)}s`);
    this.retryAfterMs = retryAfterMs2;
    this.name = "RateLimitedError";
  }
  retryAfterMs;
  code = "rate_limited";
};
function retryAfterMs(header) {
  if (!header) return 0;
  const secs = Number(header.trim());
  if (Number.isFinite(secs) && secs >= 0) return secs * 1e3;
  const at = Date.parse(header);
  return Number.isNaN(at) ? 0 : Math.max(0, at - Date.now());
}
var PagesUnavailableError = class extends Error {
  code = "pages_unavailable";
  constructor() {
    super("Hindsight server does not support pages");
    this.name = "PagesUnavailableError";
  }
};
async function isEndpointMissing(r) {
  try {
    const j = await r.json();
    return String(j?.detail ?? "").trim().toLowerCase() === "not found";
  } catch {
    return false;
  }
}
function pagesPath(sub, legacy = false) {
  if (!legacy) return `/pages${sub}`;
  return /^\/(tree|folders|search|export|nodes)\b/.test(sub) ? `/knowledge-base${sub}` : `/knowledge-base/pages${sub}`;
}
function initiativeQuery(title) {
  return `Summarize the "${title}" initiative as it stands now: what is being built or changed and why, and its current state \u2014 drawn from the project's memory. Where the plan changed, describe only the latest plan; mention an earlier plan only as history, saying what replaced it.`;
}
function legacyInitiativeQuery(title) {
  return `Summarize the "${title}" initiative: what is being built or changed and why, and its current state \u2014 drawn from the project's memory.`;
}
function pagesUnder(nodes) {
  return nodes.flatMap((n) => [...n.kind === "page" ? [n] : [], ...pagesUnder(n.children ?? [])]);
}
var TERMINAL = /* @__PURE__ */ new Set(["completed", "failed", "cancelled", "error"]);
var ReflectError = class extends Error {
  constructor(message, status, timedOut, options) {
    super(message, options);
    this.status = status;
    this.timedOut = timedOut;
    this.name = "ReflectError";
  }
  status;
  timedOut;
  /** A timeout or a 5xx means reflect's synthesis (the slow LLM path) broke, while the cheap
   *  retrieval endpoints may still answer — worth falling back. A 4xx will fail the same way on
   *  every endpoint (auth, missing bank), so it is not. */
  get fallbackEligible() {
    return this.timedOut || this.status !== void 0 && this.status >= 500;
  }
  /** A 4xx the next attempt would get again (bad key, missing bank, rejected body) — retrying it
   *  only spends another doomed call (#5207). 408/429 are "not now", so they stay retryable. */
  get permanent() {
    const s = this.status;
    return s !== void 0 && s >= 400 && s < 500 && s !== 408 && s !== 429;
  }
};
var DEFAULT_MAX_PARALLEL_RETAINS = 10;
var DEFAULT_PAGE_SEARCH_LIMIT = 10;
var DEFAULT_RECALL_OPTIONS = {
  types: ["observation"],
  budget: "low",
  max_tokens: 2e3,
  include: { entities: null }
};
var POLL_CYCLE_MS = 5e3;
var POLL_MAX_SERVER_ERRORS = 12;
var RETRY_AFTER_FLOOR_MS = 10 * 1e3;
var RETRY_AFTER_CEILING_MS = 60 * 1e3;
var RATE_LIMIT_BACKOFF_MS = 1e3;
function shapePage(page) {
  const p = page ?? {};
  const body = typeof p.body === "string" && p.body.trim() ? p.body : p.markdown;
  return {
    id: p.id,
    name: p.name,
    ...p.description ? { description: p.description } : {},
    ...Array.isArray(p.tags) && p.tags.length ? { tags: p.tags } : {},
    ...p.timestamp ? { last_updated_at: p.timestamp } : {},
    body
  };
}
var GLOBAL_DISPATCHER = /* @__PURE__ */ Symbol.for("undici.globalDispatcher.1");
var CONNECT_TIMEOUT_MS = 5e3;
var connectCapped;
function isNoAnswerError(e) {
  if (!(e instanceof Error)) return false;
  if (e.name === "TimeoutError" || e.name === "AbortError") return true;
  const code = e.cause?.code ?? "";
  return /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|UND_ERR_)/.test(
    code
  );
}
function signalOnlyDispatcher(timeoutMs = CONNECT_TIMEOUT_MS) {
  void globalThis.Headers;
  const d = globalThis[GLOBAL_DISPATCHER];
  if (typeof d?.constructor === "function" && d.constructor.name === "Agent") {
    if (connectCapped?.base !== d) connectCapped = { base: d, bySecond: /* @__PURE__ */ new Map() };
    const seconds = Math.min(CONNECT_TIMEOUT_MS / 1e3, Math.max(1, Math.ceil(timeoutMs / 1e3)));
    let agent = connectCapped.bySecond.get(seconds);
    if (!agent) {
      const AgentClass = d.constructor;
      agent = new AgentClass({
        connect: { timeout: seconds * 1e3 },
        headersTimeout: 0,
        bodyTimeout: 0
      });
      connectCapped.bySecond.set(seconds, agent);
    }
    return agent;
  }
  if (typeof d?.compose !== "function") return void 0;
  return d.compose(
    (dispatch) => (opts, handler) => dispatch({ ...opts, headersTimeout: 0, bodyTimeout: 0 }, handler)
  );
}
var HindsightClient = class {
  apiUrl;
  /** The credential the NEXT request will sign with — NOT the one the config file holds. The two
   *  diverge exactly when #3600 bites, which is why `hindsight_diagnose` reports both. */
  token;
  tokenProvider;
  extraHeaders;
  bank;
  project;
  pageScope;
  opIds = [];
  // async operation ids collected by retain(), for drain()
  /** Tri-state capability probe: unknown until the first page request, then cached. */
  pagesSupported;
  /** Tri-state capability probe: unknown until the first append-mode retain, then cached. */
  idempotentRetain;
  log;
  maxParallelRetains;
  observationScopes;
  pageSearchLimit;
  recallOptions;
  /** The tag filter recall and reflect send: `{}` when no recallTags are configured. */
  tagFilter;
  rateLimitPatienceMs;
  constructor(o) {
    this.apiUrl = o.apiUrl.replace(/\/$/, "");
    this.token = o.apiToken;
    this.tokenProvider = o.tokenProvider;
    this.extraHeaders = o.headers ?? {};
    this.bank = o.bank;
    this.project = o.project;
    this.pageScope = o.pageScope;
    this.log = o.log ?? (() => {
    });
    this.maxParallelRetains = o.maxParallelRetains || DEFAULT_MAX_PARALLEL_RETAINS;
    this.observationScopes = o.observationScopes ?? DEFAULT_OBSERVATION_SCOPES;
    this.pageSearchLimit = o.pageSearchLimit || DEFAULT_PAGE_SEARCH_LIMIT;
    this.recallOptions = { ...DEFAULT_RECALL_OPTIONS, ...o.recallOptions };
    this.tagFilter = o.recallTags?.length ? { tags: o.recallTags, tags_match: o.recallTagsMatch ?? "any" } : {};
    this.rateLimitPatienceMs = o.rateLimitPatienceMs ?? 0;
  }
  /** The credential in use, for diagnostics. Never log or report the VALUE — booleans only. */
  get apiToken() {
    return this.token;
  }
  headers() {
    const h = {
      "Content-Type": "application/json",
      "Accept-Encoding": "identity",
      "User-Agent": USER_AGENT,
      ...this.extraHeaders
    };
    if (this.token) {
      for (const k of Object.keys(h)) if (k.toLowerCase() === "authorization") delete h[k];
      h["Authorization"] = `Bearer ${this.token}`;
    }
    return h;
  }
  /** Re-read the credential from the live config. Returns whether it actually CHANGED — a retry is
   *  only worth sending if it did, so a genuinely wrong key still surfaces as one 401 rather than
   *  doubling every failing request. */
  refreshToken() {
    if (!this.tokenProvider) return false;
    let next;
    try {
      next = this.tokenProvider();
    } catch {
      return false;
    }
    if (next === this.token) return false;
    this.token = next;
    return true;
  }
  /**
   * The ONE place a request is signed. Every fetch goes through it — the generic `req`, the drain
   * poll and `reflect` — because a 401 recovery wired into only one of them leaves the others
   * failing forever, which is how #3600 read from the outside: hooks worked, in-session tools did
   * not.
   *
   * On a 401 the credential is re-resolved and the request replayed ONCE (its body is already a
   * string, so replay is exact). A 401 means the server did nothing, so replaying is side-effect
   * free even for retain. The retry shares the caller's `signal`, deliberately: one deadline still
   * bounds the whole call.
   */
  async fetchWithAuth(url, init, timeoutMs) {
    const dispatcher = init.signal ? signalOnlyDispatcher(timeoutMs) : void 0;
    const bunTimeout = init.signal && "Bun" in globalThis ? { timeout: false } : {};
    const send = () => fetch(url, {
      ...init,
      headers: this.headers(),
      ...bunTimeout,
      ...dispatcher ? { dispatcher } : {}
    });
    const r = await send();
    if (r.status !== 401 || !this.refreshToken()) return r;
    return send();
  }
  /** A 401 with no `Authorization` header is a different failure from a rejected key, and the
   *  server answers identically for both — only the client knows which it sent. */
  authHint(status) {
    if (status !== 401) return "";
    return this.token ? " (the configured apiToken was rejected \u2014 check ~/.hindsight/coding-agent.json)" : " (no apiToken is configured, so no Authorization header was sent)";
  }
  bankUrl(suffix = "") {
    return `${this.apiUrl}/v1/default/banks/${encodeURIComponent(this.bank)}${suffix}`;
  }
  /** `tolerate` adds statuses that are returned to the caller instead of thrown (404 always is). */
  async req(method, url, body, tolerate = [], timeoutMs = 15e3) {
    const payload = body ? JSON.stringify(body) : void 0;
    let r;
    for (let attempt = 0, waited = 0; ; attempt++) {
      r = await this.fetchWithAuth(
        url,
        {
          method,
          body: payload,
          signal: AbortSignal.timeout(timeoutMs)
        },
        timeoutMs
      );
      if (r.status !== 429 || tolerate.includes(429)) break;
      const asked = retryAfterMs(r.headers.get("retry-after"));
      const backoff = Math.min(RETRY_AFTER_CEILING_MS, RATE_LIMIT_BACKOFF_MS * 2 ** attempt);
      const wait = Math.min(RETRY_AFTER_CEILING_MS, Math.max(asked, backoff)) * (1 + Math.random() / 2);
      if (waited + wait > this.rateLimitPatienceMs) throw new RateLimitedError(asked);
      await sleep(wait);
      waited += wait;
    }
    if (!r.ok && r.status !== 404 && !tolerate.includes(r.status))
      throw new Error(
        // Query dropped: an encoded search query filled the 200-char error cap and pushed the
        // status and the server's reason out of the tool error (#6341).
        `${method} ${url.split("?")[0]} -> ${r.status} ${await r.text()}${this.authHint(r.status)}`
      );
    return r;
  }
  /** Retain one memory. ALWAYS async: enqueue extraction server-side and collect its op-id for
   *  drain(). Nothing in this plugin can afford to block a coding agent's hook on extraction. */
  async retain(content, context, documentId, tags, strategy, opts = {}) {
    const item = {
      content,
      context,
      document_id: documentId,
      tags,
      strategy,
      // Sent on EVERY retain, including the server default `combined`, so the scoping a bank's
      // observations were built under is a property of the write rather than of whichever server
      // version happened to process it. Servers older than 0.4.15 ignore the field.
      observation_scopes: resolveRetainScopes(tags, this.observationScopes)
    };
    if (opts.timestamp) item.timestamp = opts.timestamp;
    if (opts.metadata) item.metadata = opts.metadata;
    if (opts.updateMode) item.update_mode = opts.updateMode;
    const body = { items: [item], async: true };
    if (opts.operationId) body.operation_id = opts.operationId;
    const r = await this.req("POST", this.bankUrl("/memories"), body);
    try {
      const j = await r.json();
      if (j.operation_id) this.opIds.push(j.operation_id);
    } catch {
    }
  }
  /**
   * Whether this server honours `operation_id` on an async retain, and can therefore be appended to
   * safely (see MIN_IDEMPOTENT_RETAIN_VERSION). Probed via the version endpoint; anything
   * unreachable, unparseable or older answers "no", which costs efficiency, never correctness.
   * Only a "yes" is cached: a long-lived plugin client would otherwise keep replacing for the rest
   * of the process after one probe that hit a restarting server (#5735).
   */
  async supportsIdempotentRetain() {
    if (this.idempotentRetain) return true;
    const supported = await this.probeIdempotentRetain();
    if (supported || this.idempotentRetain === void 0) {
      this.log(`server retain idempotency: ${supported ? "supported" : "unavailable"}`);
    }
    this.idempotentRetain = supported;
    return supported;
  }
  /** `/v1/version` first: an ingress that routes only `/v1` to the API (the Helm chart's default)
   *  hands a bare `/version` to the control plane, whose HTML 404 or login redirect read as "no",
   *  so append silently never turned on (#5286). Servers that predate the alias still answer
   *  `/version`, so that stays as the fallback. */
  async probeIdempotentRetain() {
    for (const path of ["/v1/version", "/version"]) {
      try {
        const r = await this.req("GET", `${this.apiUrl}${path}`);
        if (!r.ok) continue;
        const j = await r.json();
        return semverGte(j.api_version, MIN_IDEMPOTENT_RETAIN_VERSION);
      } catch {
      }
    }
    return false;
  }
  /**
   * Whether a session write-back may use `update_mode="append"`: the server must dedupe by
   * `operation_id` AND the bank must keep document text, or the server rejects the append in the
   * background (#4613). Only an explicit `store_document_text: false` answers "no" — an unreachable
   * or unparseable config assumes the default (stored), so a flaky probe never downgrades appends.
   */
  async supportsAppendRetain() {
    if (!await this.supportsIdempotentRetain()) return false;
    try {
      const r = await this.req("GET", this.bankUrl("/config"));
      if (!r.ok) return true;
      const j = await r.json();
      return j.config?.store_document_text !== false;
    } catch {
      return true;
    }
  }
  /**
   * Every document_id currently in the bank under a strategy tag (e.g. `source:git`), paginated into a
   * Set. Powers the incremental git-sync's "what's already ingested?" check — since git commits are stored
   * with document_id `git:<sha>`, the returned Set lets a caller diff a ref's commits against memory.
   */
  async listDocumentIds(tag, tagsMatch = "all", timeoutMs) {
    const ids = /* @__PURE__ */ new Set();
    const limit = 500;
    for (let offset = 0; ; offset += limit) {
      const q = `?tags=${encodeURIComponent(tag)}&tags_match=${tagsMatch}&limit=${limit}&offset=${offset}`;
      const r = await this.req("GET", this.bankUrl(`/documents${q}`), void 0, [], timeoutMs);
      let items = [];
      let total = 0;
      try {
        const j = await r.json();
        items = j.items || [];
        total = j.total ?? 0;
      } catch {
        break;
      }
      for (const it of items) if (it.id) ids.add(it.id);
      if (items.length < limit || ids.size >= total) break;
    }
    return ids;
  }
  /**
   * The tags on one document, or undefined when the bank holds none with that id. Read from the
   * document LISTING narrowed by `q` (a substring match on the id, so the exact id is picked out of
   * the page) rather than GET /documents/{id}, which also sends the document's full text: the
   * caller, the git-log freshness check on SessionStart, reads a ~100k-character document for one tag.
   */
  async documentTags(documentId) {
    const limit = 100;
    for (let offset = 0; ; offset += limit) {
      const q = `?q=${encodeURIComponent(documentId)}&limit=${limit}&offset=${offset}`;
      const r = await this.req("GET", this.bankUrl(`/documents${q}`));
      const j = await r.json();
      const items = j.items ?? [];
      const hit = items.find((it) => it.id === documentId);
      if (hit) return hit.tags ?? [];
      if (items.length < limit || offset + limit >= (j.total ?? 0)) return void 0;
    }
  }
  /** Whether the bank holds any document at all — a one-row listing. A bank that does not exist
   *  yet (404) holds none; any other failure throws, so a caller can tell "empty" from "unknown". */
  async hasDocuments() {
    const r = await this.req("GET", this.bankUrl("/documents?limit=1"));
    if (r.status === 404) return false;
    const j = await r.json();
    return (j.total ?? j.items?.length ?? 0) > 0;
  }
  /** Configure the bank: POST the coding bank manifest to /import (missions, retain strategies,
   *  entity labels), then seed pages when the server supports them. Both halves are
   *  idempotent and ADDITIVE — nothing the bank already says is overwritten (#3927), bar the
   *  extraction mode of the plugin's own strategies, which follows its config (#4560) — so
   *  the deepen engine can re-run this every pass. Creates the bank if missing; legacy servers
   *  continue with the template-only path.
   *
   *  `manage: false` skips the config half entirely, for a bank whose owner shapes it themselves.
   *  That bank should then define the strategies this plugin writes under (`git`, `gitlog`,
   *  `conversation`, `document`, `survey`): an unknown strategy name is not an error server-side,
   *  it just falls back to the bank's own config, so the miss is silent. */
  async configureBank(opts = {}) {
    if (opts.reset) {
      await this.req("DELETE", this.bankUrl());
      this.log(`[bank] reset ${this.bank}`);
    }
    await this.configureBankSettings(opts);
    await this.seedPages(opts.pageTrigger, opts.pages, opts.customPages);
  }
  /** The config half of `configureBank` (missions, retain strategies, entity labels), without
   *  seeding pages. Session start calls it directly when the deepen engine — the usual caller of
   *  `configureBank` — will not run (`autoSeed: false`, or a directory with no git history):
   *  without it such a bank never got the `conversation` strategy, and every session write-back
   *  was extracted with the server's generic rules instead of the plugin's mission. */
  async configureBankSettings(opts = {}) {
    if (opts.manage === false) {
      this.log(`[bank] manageBankConfig: false \u2014 leaving ${this.bank}'s configuration alone`);
    } else {
      const manifest = codingBankManifest(
        opts.reset ? void 0 : await this.readBankOverrides(),
        opts.extractionMode,
        opts.defaults
      );
      if (!manifest) {
        this.log(`[bank] ${this.bank} already carries the coding structure \u2014 nothing to apply`);
      } else {
        await this.req("POST", this.bankUrl("/import"), manifest);
        this.log(`[bank] applied to ${this.bank}: ${Object.keys(manifest.bank).sort().join(", ")}`);
      }
    }
  }
  /**
   * This bank's own config OVERRIDES, or undefined when there are none to read.
   *
   * Deliberately the overrides and not the resolved config: an inherited global default is not
   * something this bank's owner chose, so it must not read as "already set". `undefined` means the
   * bank does not exist yet, or the deployment has the bank-config API switched off — in neither
   * case can anything have been customised, so the caller seeds the full template.
   */
  async readBankOverrides() {
    try {
      const r = await this.req("GET", this.bankUrl("/config"));
      if (!r.ok) return void 0;
      const j = await r.json();
      return j.overrides ?? {};
    } catch {
      return void 0;
    }
  }
  /** Explicitly delete one document (and its cascaded memory units/links). Background sync must
   *  never use this as a cleanup primitive: a document id alone does not prove repository ownership. */
  async deleteDocument(documentId) {
    await this.req("DELETE", this.bankUrl(`/documents/${encodeURIComponent(documentId)}`));
  }
  /** Count of operations still ACTIVE on this bank — the list includes terminal ops (completed/
   *  failed/cancelled), so filter by status. Powers syncStatus's "extractions drained" check. */
  async activeOperations() {
    const r = await this.req("GET", this.bankUrl("/operations"));
    try {
      const j = await r.json();
      const ops = j.operations ?? j.items ?? [];
      return ops.filter((o) => !TERMINAL.has((o?.status || "").toLowerCase())).length;
    } catch {
      return 0;
    }
  }
  /**
   * Poll each enqueued operation by id until terminal. LIST only shows active ops, so per-id GET is reliable.
   *
   * Concurrency is capped at `maxParallelRetains` (the API rate-limits bursts, not single
   * requests — a 200 to a lone GET with 429s under `Promise.all` over every pending op). A 429
   * leaves the op pending and backs the next cycle off by its `Retry-After` (10s floor) instead
   * of hammering the next cycle 5s later.
   */
  async drain(ids, label, maxMs = 60 * 60 * 1e3) {
    if (!ids.length) return;
    this.log(`[wait] draining ${ids.length} ${label} operations \u2026`);
    const start = Date.now();
    const pending = new Set(ids);
    const serverErrors = /* @__PURE__ */ new Map();
    let failed = 0;
    const giveUp = (id, status) => {
      pending.delete(id);
      failed++;
      this.log(`  \u2026 ${label} op ${id} -> HTTP ${status}, counted as failed`);
    };
    while (pending.size && Date.now() - start < maxMs) {
      let backoffMs = POLL_CYCLE_MS;
      await pool([...pending], this.maxParallelRetains, async (id) => {
        try {
          const r = await this.fetchWithAuth(this.bankUrl(`/operations/${id}`), { method: "GET" });
          if (r.status === 429) {
            backoffMs = Math.min(
              RETRY_AFTER_CEILING_MS,
              Math.max(backoffMs, RETRY_AFTER_FLOOR_MS, retryAfterMs(r.headers.get("retry-after")))
            );
            return;
          }
          if (r.status >= 500) {
            const n = (serverErrors.get(id) ?? 0) + 1;
            serverErrors.set(id, n);
            if (n >= POLL_MAX_SERVER_ERRORS) giveUp(id, r.status);
            return;
          }
          if (!r.ok) return giveUp(id, r.status);
          serverErrors.delete(id);
          const st = ((await r.json()).status || "").toLowerCase();
          if (TERMINAL.has(st)) {
            pending.delete(id);
            if (st !== "completed") failed++;
          }
        } catch {
        }
      });
      if (pending.size) {
        this.log(`  \u2026 ${pending.size}/${ids.length} ${label} ops pending`);
        await sleep(backoffMs);
      }
    }
    this.log(
      `[wait] ${label} drained \u2014 ${ids.length - pending.size} done, ${failed} failed` + (pending.size ? `, ${pending.size} still pending at timeout` : "")
    );
  }
  /**
   * Reflect: synthesized, root-cause answer over the bank. Bounded so a slow server never hangs a
   * caller — but `timeoutMs` is REQUIRED, deliberately: the right deadline differs by an order of
   * magnitude between the automatic hook (15s, to fit the host's window) and the agent-invoked
   * tool (minutes, on a populated bank). This used to default to 120s, which silently overrode the
   * tool's configured window and aborted every high-budget synthesis mid-flight (#3590).
   */
  async reflect(query, opts) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs);
    try {
      const resp = await this.fetchWithAuth(
        this.bankUrl("/reflect"),
        {
          method: "POST",
          body: JSON.stringify({ query, budget: opts.budget ?? "high", ...this.tagFilter }),
          signal: ctrl.signal
        },
        opts.timeoutMs
      );
      if (!resp.ok)
        throw new ReflectError(
          `reflect ${resp.status} ${(await resp.text()).slice(0, 1e3)}${this.authHint(resp.status)}`,
          resp.status,
          false
        );
      const data = await resp.json();
      return (data.text || "").trim();
    } catch (e) {
      if (ctrl.signal.aborted)
        throw new ReflectError(`reflect timed out after ${opts.timeoutMs}ms`, void 0, true, {
          cause: e
        });
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  /**
   * Raw recall with no LLM in the loop, so it still answers when reflect's synthesis times out or
   * 5xxs. The body is `recallOptions` (consolidated observations by default) — a bank that grows
   * no observations widens it rather than getting nothing back. Returns the texts in rank order,
   * each observation followed by `(sources: N)` when the server sends its count.
   *
   * The name predates `recallOptions` (the observation type used to be hardcoded here) and is
   * kept deliberately: this is the client's published surface, so renaming it would break
   * importers for a cosmetic gain. The doc above is the contract, not the name.
   */
  async recallObservations(query, opts) {
    const r = await this.req(
      "POST",
      this.bankUrl("/memories/recall"),
      // `query` is applied AFTER the spread: everything else is the caller's to override, but a
      // config that could replace the goal with a fixed string would silently recall for the
      // wrong question on every turn.
      // The tag filter wins over a `tags` in recallOptions: recallTags is the setting that also
      // narrows reflect, and two settings answering differently would be a silent split.
      { ...this.recallOptions, ...this.tagFilter, query },
      [],
      opts.timeoutMs
    );
    if (r.status === 404) return [];
    const j = await r.json();
    return (j.results ?? []).map((x) => {
      const text = (x.text ?? "").trim();
      return text && x.proof_count ? `${text} (sources: ${x.proof_count})` : text;
    }).filter(Boolean);
  }
  /** Set once a server answered on the deprecated `/knowledge-base/...` paths: one from before the
   *  page routes moved to `/pages/...`. Remove in 2.x. */
  legacyPagesPaths = false;
  /**
   * Request a page endpoint by its `/pages` sub-path (`""`, `/tree`, `/<id>`, `/nodes/<id>`, …).
   *
   * Returns `null` — and latches `pagesSupported = false` — iff the endpoint is really absent: an
   * unrouted 404 on the `/pages` path AND on its pre-rename `/knowledge-base` twin, which a server
   * older than the rename still serves (tried once, then remembered). A bank-not-found 404 is NOT
   * a capability verdict — it is the expected answer before the bank's first retain — so it is
   * returned as-is and never caches a negative (#4607). A 404's body may already be consumed.
   *
   * Only 404 is tested: `req` throws on every other non-ok status it was not told to tolerate, so
   * the 405/501 this used to check for never reach a caller in the first place.
   */
  async pagesReq(method, sub, body, tolerate = [], timeoutMs) {
    const send = (legacy) => this.req(method, this.bankUrl(pagesPath(sub, legacy)), body, tolerate, timeoutMs);
    let r = await send(this.legacyPagesPaths);
    if (r.status !== 404 || !await isEndpointMissing(r)) return r;
    if (!this.legacyPagesPaths) {
      r = await send(true);
      if (r.status !== 404 || !await isEndpointMissing(r)) {
        this.legacyPagesPaths = true;
        return r;
      }
    }
    this.pagesSupported = false;
    return null;
  }
  /**
   * The bank's page tree (folders + pages, nested). The tree carries names and source
   * queries but NOT synthesized content or staleness (see `TREE`), so it is cheap enough to poll.
   */
  async tree(timeoutMs) {
    if (this.pagesSupported === false) throw new PagesUnavailableError();
    const r = await this.pagesReq("GET", TREE, void 0, [], timeoutMs);
    if (!r) throw new PagesUnavailableError();
    if (r.status === 404) return [];
    this.pagesSupported = true;
    try {
      return (await r.json()).roots ?? [];
    } catch {
      return [];
    }
  }
  /**
   * List pages (ids + names only — no synthesized content), flattened out of the tree
   * and shaped as `{items:[…]}` for `parsePageList`. Folders are dropped: they carry no content
   * to read, and a caller enumerating pages wants leaves, not structure.
   *
   * NOTE the ids are page node ids (`kp-…`), NOT the backing mental-model ids. Every
   * page read/update in this client goes through the same page ids, so a page id from
   * here, from `searchPages`, or from a `[[page:<id>]]` link all resolve identically.
   */
  async listPages(opts = {}) {
    const items = [];
    const walk = (nodes, folder) => {
      for (const n of nodes) {
        if (!n?.id || !n?.name) continue;
        if (n.kind === "page") {
          items.push({
            id: n.id,
            name: n.name,
            ...n.description ? { description: n.description } : {},
            ...folder ? { folder } : {}
          });
        }
        if (n.children?.length) walk(n.children, n.kind === "folder" ? n.name : folder);
      }
    };
    walk(await this.tree(opts.timeoutMs));
    return { items };
  }
  /**
   * Read one page's synthesized content by page id, shaped by `shapePage` so
   * the body arrives once. The endpoint omits the internal reflect trace that built
   * the page — that is 70-95% of the raw bytes and can blow past an MCP host's per-tool-result
   * token cap.
   */
  async getPage(pageId, opts = {}) {
    if (this.pagesSupported === false) throw new PagesUnavailableError();
    const r = await this.pagesReq(
      "GET",
      `/${encodeURIComponent(pageId)}`,
      void 0,
      [],
      opts.timeoutMs
    );
    if (!r) throw new PagesUnavailableError();
    if (r.status === 404) throw new Error(`page not found: ${pageId}`);
    return shapePage(await r.json());
  }
  /** Read one mental model's stored content (`{name, content, …}`); no LLM call. */
  async getMentalModel(id, opts = {}) {
    const r = await this.req(
      "GET",
      // detail=content: the default "full" also carries the reflect trace that built it.
      this.bankUrl(`/mental-models/${encodeURIComponent(id)}?detail=content`),
      void 0,
      [],
      opts.timeoutMs
    );
    if (r.status === 404) throw new Error(`mental model not found: ${id}`);
    return r.json();
  }
  /** Hybrid (BM25 + vector, RRF-fused) server-side search over the bank's pages.
   *  Returns page-level hits with a relevance snippet — the real search behind
   *  hindsight_search_pages. */
  async searchPages(query, opts = {}) {
    if (this.pagesSupported === false) throw new PagesUnavailableError();
    const q = `?q=${encodeURIComponent(query)}&limit=${opts.limit ?? this.pageSearchLimit}`;
    const r = await this.pagesReq("GET", `/search${q}`, void 0, [], opts.timeoutMs);
    if (!r) throw new PagesUnavailableError();
    if (r.status === 404) return [];
    const j = await r.json();
    return (j.results ?? []).map((x) => ({
      id: x.id,
      name: x.name,
      ...x.source_query ? { source_query: x.source_query } : {},
      snippet: x.snippet ?? "",
      score: x.score ?? 0
    }));
  }
  /**
   * Seed the fixed page taxonomy as pages at the tree root, idempotently.
   *
   * Matched by NAME, not id: `POST /pages` mints its own `kp-…` id, so a stable
   * client-chosen id isn't available to match on (unlike the old mental-model path, which keyed
   * off a slug). Names are unique per folder server-side, which makes them a sound key.
   *
   * An existing page is PATCHed rather than recreated so a plugin upgrade that rewords a
   * `source_query` re-syncs onto the live page instead of orphaning its synthesized content —
   * which is how `pageScopeRule`'s repo name reaches banks seeded by an earlier version.
   */
  async seedPages(pageTrigger = buildPageTrigger(), pagesConfig = {}, customPages = {}) {
    const pages = pagesFor(this.project, pagesConfig, customPages, this.pageScope);
    const existing = /* @__PURE__ */ new Map();
    let roots;
    try {
      roots = await this.tree();
    } catch (e) {
      if (e instanceof PagesUnavailableError) {
        this.log(`[bank] pages unavailable on ${this.apiUrl}; continuing without them`);
        return;
      }
      throw e;
    }
    for (const n of roots) {
      if (n.kind === "page" && n.name) existing.set(n.name.toLowerCase(), n);
    }
    let created = 0;
    let updated = 0;
    let vanished = 0;
    for (const page of pages) {
      const hit = existing.get(page.name.toLowerCase());
      const body = {
        name: page.name,
        source_query: page.source_query,
        tags: page.tags,
        max_tokens: PAGE_MAX_TOKENS,
        // Resolved HERE, not in `buildPageTrigger`: a hashed cron (`H`) needs the page's identity,
        // and one trigger is built per session for all of them.
        trigger: pageTriggerFor(pageTrigger, this.bank, page.name)
      };
      if (!hit) {
        const r = await this.pagesReq("POST", "", body, [409]);
        if (!r) {
          this.log(`[bank] pages unavailable on ${this.apiUrl}; continuing without them`);
          return;
        }
        if (r.status === 404) {
          this.log(`[bank] ${this.bank} does not exist yet; pages seed on the next session`);
          return;
        }
        if (r.status !== 409) created++;
      } else {
        const sourceDrift = hit.description !== page.source_query;
        const triggerDrift = hit.trigger != null && pageTriggerDrifted(hit.trigger, body.trigger);
        if (!sourceDrift && !triggerDrift) continue;
        const patch = {};
        if (sourceDrift) {
          patch.source_query = page.source_query;
          patch.tags = page.tags;
          this.log(
            `[bank] re-syncing "${page.name}" to its configured source_query \u2014 set pages[${JSON.stringify(page.name)}].source_query to keep your own wording`
          );
        }
        if (triggerDrift) patch.trigger = pageTriggerPatch(body.trigger);
        const r = await this.pagesReq("PATCH", `/nodes/${encodeURIComponent(hit.id)}`, patch);
        if (!r) {
          this.log(`[bank] pages unavailable on ${this.apiUrl}; continuing without them`);
          return;
        }
        if (r.status === 404) {
          vanished++;
          continue;
        }
        updated++;
      }
    }
    const initiatives = await this.resyncInitiativeTriggers(roots, pageTrigger);
    this.log(
      `[bank] pages seeded on ${this.bank} (scoped to ${this.project ?? "the shared bank"}): ${created} created, ${updated} re-synced, ${pages.length - created - updated - vanished} unchanged` + (vanished ? `, ${vanished} deleted under us` : "") + (initiatives ? `, ${initiatives} initiative pages re-synced` : "")
    );
  }
  /**
   * Bring the captured initiative pages onto the same refresh policy as the seeded taxonomy.
   *
   * `captureInitiative` stamps this very trigger when it creates a page, so on a bank seeded under
   * an older default they are the same drift as the taxonomy — and on a real repo they are most of
   * it: five taxonomy pages against one page per initiative, each an LLM synthesis per
   * consolidation under the auto-refresh that used to be the default (#3506).
   *
   * Their `name` and `source_query` are written once, from the initiative's own title, and
   * re-stating either would rebuild a page whose question never changed. Two exceptions. The scope
   * clause: a page captured while the clause named the BANK is scoped to a project no memory is
   * about and comes out empty (#4490), so exactly that clause is swapped for the current one — the
   * rest of the query, the user's wording included, is kept. And the question this plugin wrote
   * before #7007, which let a re-planned page list the dropped plan as current: it is replaced by
   * the current one, which rebuilds each such page once, on purpose. Pages in subfolders of
   * Initiatives are included (#6919). The tree read above is reused rather than re-fetched.
   */
  async resyncInitiativeTriggers(roots, pageTrigger) {
    const folder = roots.find(
      (n) => n.kind === "folder" && (n.name || "").toLowerCase() === "initiatives"
    );
    const bankScope = pageScopeRule(this.bank);
    const scope = pageScopeRule(this.project, this.pageScope);
    let updated = 0;
    for (const page of pagesUnder(folder?.children ?? [])) {
      const patch = {};
      const ours = [initiativeQuery(page.name ?? ""), legacyInitiativeQuery(page.name ?? "")];
      const query = ours.some((q) => page.description?.startsWith(q)) ? ours[0] + scope : page.description?.replace(bankScope, scope);
      if (query !== page.description) patch.source_query = query;
      if (page.trigger != null) {
        const desired = pageTriggerFor(pageTrigger, this.bank, page.name);
        if (pageTriggerDrifted(page.trigger, desired)) patch.trigger = pageTriggerPatch(desired);
      }
      if (!patch.trigger && !patch.source_query) continue;
      const r = await this.pagesReq("PATCH", `/nodes/${encodeURIComponent(page.id)}`, patch);
      if (!r || r.status === 404) continue;
      updated++;
    }
    return updated;
  }
  /** URL/id-safe slug: lowercase, non-alphanumerics → "-", trim dashes, cap length; fallback "initiative". */
  slugify(s) {
    return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "initiative";
  }
  /**
   * Active-path capture: register a major feature as a per-initiative page + a marker memory.
   * New initiative → creates a page under the Initiatives folder.
   * Update (pageId, or a page under Initiatives with the same title) → no new page; only a marker
   * accruing to the existing page, so an enhancement or a mid-work plan change lands on the
   * initiative it belongs to.
   *
   * The title match is what stops a second page when the agent lost the id it got back (#6919):
   * the server's unique name per folder stops catching it once the first page is moved into a
   * subfolder, so the whole Initiatives subtree is searched, case-insensitively.
   *
   * The marker carries its page id in two places, neither of them a tag (#3641):
   * `metadata.relatedPageId` for provenance (visible on the document, and to a reflect loop that
   * expands one), and a `[[page:<id>]]` link in the retain CONTEXT, which is the only one of the
   * three channels a page synthesis actually reads — reflect's search results keep `context` and
   * `tags` but strip `metadata` (`_UNREAD_RESULT_FIELDS`), and the id has no business in a tag
   * vocabulary that exists to be matched with exact set-ops.
   */
  async captureInitiative(args) {
    let pageId = args.pageId;
    let folder;
    if (!pageId) {
      folder = findRootFolder(await this.tree().catch(() => []), "Initiatives");
      pageId = folder && findPageByName(folder.children ?? [], args.title);
    }
    const isUpdate = !!pageId;
    if (!pageId) {
      const folderId = folder?.id ?? await this.ensureFolder("Initiatives");
      const r = await this.pagesReq("POST", "", {
        name: args.title,
        source_query: initiativeQuery(args.title) + pageScopeRule(this.project, this.pageScope),
        parent_id: folderId,
        tags: ["knowledge:feature-work"],
        max_tokens: PAGE_MAX_TOKENS,
        trigger: pageTriggerFor(args.pageTrigger ?? buildPageTrigger(), this.bank, args.title)
      });
      try {
        const j = await r?.json();
        pageId = j?.page_id ?? j?.id;
      } catch {
      }
      pageId ||= `initiative-${this.slugify(args.title)}`;
    }
    const content = isUpdate ? `Update to an existing initiative: ${args.title}. This is newer than the opening plan and replaces it where they differ: ${args.summary}` : `New initiative: ${args.title}. Its opening plan, as first approved (a later update replaces it where they differ): ${args.summary}`;
    const markerId = `initiative-marker-${this.slugify(pageId)}${isUpdate ? "-update" : ""}`;
    const tags = [.../* @__PURE__ */ new Set([...args.stamp?.tags ?? [], "knowledge:feature-work"])];
    const context = `initiative marker for [[page:${pageId}]]`;
    await this.retain(content, context, markerId, tags, "document", {
      metadata: { ...args.stamp?.metadata ?? {}, relatedPageId: pageId }
    });
    if (!isUpdate) return { page_id: pageId, action: "created" };
    return {
      page_id: pageId,
      action: "updated",
      // Said only when the agent did not name the page, so it learns the id it lost (#6919).
      ...args.pageId ? {} : {
        note: `An initiative page titled "${args.title}" already existed, so this was recorded as an update to it. Pass page_id="${pageId}" on later captures of this initiative.`
      }
    };
  }
  /** Find a root folder by name (case-insensitive) or create it; returns its id. Fail-open to undefined. */
  async ensureFolder(name) {
    try {
      const r = await this.pagesReq("GET", TREE);
      const tree = await r?.json();
      const hit = findRootFolder(tree?.roots ?? [], name);
      if (hit?.id) return hit.id;
    } catch {
    }
    try {
      const r = await this.pagesReq("POST", "/folders", { name });
      return (await r?.json())?.id;
    } catch {
      return void 0;
    }
  }
};

// src/core/config.ts
var CONFIG_PATH = process.env.HINDSIGHT_CONFIG || join7(homedir3(), ".hindsight", "coding-agent.json");
var DEFAULT_DAEMON_PORT = 9077;
var DEFAULT_DAEMON_PROFILE = "coding-agent";
function resolvePageTrigger(raw) {
  if (raw.pageTriggerType === "manual") return { type: "manual" };
  if (raw.pageTriggerType === "auto-refresh") return { type: "auto-refresh" };
  if (raw.pageTriggerType !== void 0 && raw.pageTriggerType !== "cron")
    log.warn(
      "config",
      `ignoring pageTriggerType=${JSON.stringify(raw.pageTriggerType)} \u2014 expected cron|auto-refresh|manual`
    );
  const cron = raw.pageTriggerCron?.trim();
  if (!cron) return { type: "cron", cron: DEFAULT_PAGE_TRIGGER_CRON };
  if (!isHashedCron(cron) || parseHashedCron(cron)) return { type: "cron", cron };
  log.warn(
    "config",
    `pageTriggerCron ${JSON.stringify(cron)} has a malformed hashed field \u2014 write \`H\` or \`H(<lo>-<hi>)\` within the field's own range, e.g. "H H(0-5) * * *" \u2014 falling back to ${JSON.stringify(DEFAULT_PAGE_TRIGGER_CRON)}`
  );
  return { type: "cron", cron: DEFAULT_PAGE_TRIGGER_CRON };
}
function resolvePages(raw) {
  const value = raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out = {};
  for (const [name, entry] of Object.entries(value)) {
    if (!PAGE_NAMES.some((known) => known.toLowerCase() === name.trim().toLowerCase())) {
      log.warn(
        "config",
        `ignoring pages[${JSON.stringify(name)}] \u2014 no seeded page has that name; expected one of: ${PAGE_NAMES.join(", ")}`
      );
      continue;
    }
    if (entry === false) {
      out[name] = false;
      continue;
    }
    const query = entry && typeof entry === "object" && !Array.isArray(entry) ? entry.source_query : void 0;
    if (typeof query === "string" && query.trim()) {
      out[name] = { source_query: query };
      continue;
    }
    log.warn(
      "config",
      `ignoring pages[${JSON.stringify(name)}]=${JSON.stringify(entry)} \u2014 expected false, or {"source_query": "<your question>"}`
    );
  }
  return out;
}
function resolveCustomPages(raw) {
  const value = raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out = {};
  for (const [rawName, entry] of Object.entries(value)) {
    const name = rawName.trim();
    if (!name) continue;
    if (PAGE_NAMES.some((known) => known.toLowerCase() === name.toLowerCase())) {
      log.warn(
        "config",
        `ignoring customPages[${JSON.stringify(rawName)}] \u2014 that is a seeded page; reword it under \`pages\` instead`
      );
      continue;
    }
    const query = entry && typeof entry === "object" && !Array.isArray(entry) ? entry.source_query : void 0;
    if (typeof query !== "string" || !query.trim()) {
      log.warn(
        "config",
        `ignoring customPages[${JSON.stringify(rawName)}]=${JSON.stringify(entry)} \u2014 expected {"source_query": "<your question>"}`
      );
      continue;
    }
    const rawTags = entry.tags;
    const tags = Array.isArray(rawTags) ? rawTags.filter((t) => typeof t === "string" && t.trim() !== "") : [];
    out[name] = tags.length ? { source_query: query, tags } : { source_query: query };
  }
  return out;
}
var DEFAULT_REFLECT_TIMEOUT_MS = 15e3;
var DEFAULT_REFLECT_TOOL_TIMEOUT_MS = 33e4;
var DEFAULT_INJECT_TIMEOUT_MS = 5e3;
var REFLECT_BUDGETS = ["low", "mid", "high"];
function resolveReflectBudget(raw) {
  const value = raw.reflectBudget;
  if (value === void 0) return "high";
  if (typeof value === "string" && REFLECT_BUDGETS.includes(value))
    return value;
  log.warn("config", `ignoring reflectBudget=${JSON.stringify(value)} \u2014 expected low|mid|high`);
  return "high";
}
var OBSERVATION_SCOPE_MODES = [
  "shared",
  "combined",
  "per_tag",
  "all_combinations",
  "per_source"
];
function resolveApiHeaders(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter((e) => typeof e[1] === "string")
  );
}
function resolveObservationScopes(raw) {
  const value = raw;
  if (typeof value === "string")
    return OBSERVATION_SCOPE_MODES.includes(value) ? value : DEFAULT_OBSERVATION_SCOPES;
  if (Array.isArray(value)) {
    const scopes = value.filter((scope) => Array.isArray(scope)).map((scope) => scope.filter((t) => typeof t === "string" && t.trim() !== ""));
    if (scopes.length) return scopes;
  }
  return DEFAULT_OBSERVATION_SCOPES;
}
function resolveDefaultBankConfig(raw) {
  const value = raw;
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    if (PLUGIN_GOVERNED_BANK_FIELDS.includes(key)) {
      log.warn(
        "config",
        `ignoring defaultBankConfig.${key} \u2014 the plugin manages this field itself` + (key === "retain_extraction_mode" ? " (set retainExtractionMode instead)" : "")
      );
      continue;
    }
    out[key] = v;
  }
  return out;
}
var AUTO_INJECT_MODES = ["reflect", "pages", "recall", "none"];
function resolveAutoInject(raw) {
  if (raw.autoReflect !== void 0) {
    const replacement = raw.autoReflect === false ? "none" : "reflect";
    log.warn("config", `autoReflect is deprecated \u2014 use autoInject: "${replacement}" instead`);
  }
  if (AUTO_INJECT_MODES.includes(raw.autoInject)) return raw.autoInject;
  return raw.autoReflect === false ? "none" : "reflect";
}
var CLOUD_URL = "https://api.hindsight.vectorize.io";
function resolveConfig(raw = {}) {
  const serverMode = ["cloud", "self-hosted", "daemon"].includes(raw.serverMode) ? raw.serverMode : "cloud";
  const apiPort = raw.apiPort || DEFAULT_DAEMON_PORT;
  const pageTrigger = resolvePageTrigger(raw);
  return {
    serverMode,
    // Daemon mode resolves the URL HERE rather than at each call site: every entry point already
    // builds its client from cfg.apiUrl, so collapsing the mode into that one field means the
    // daemon needs no plumbing through eight separate constructors.
    apiUrl: serverMode === "daemon" ? `http://127.0.0.1:${apiPort}` : raw.apiUrl ?? CLOUD_URL,
    apiToken: raw.apiToken || void 0,
    apiHeaders: resolveApiHeaders(raw.apiHeaders),
    apiPort,
    daemonIdleTimeout: raw.daemonIdleTimeout,
    daemonProfile: raw.daemonProfile || DEFAULT_DAEMON_PROFILE,
    embedVersion: raw.embedVersion || void 0,
    embedPackagePath: raw.embedPackagePath || void 0,
    bankId: raw.bankId,
    dynamicBankId: raw.dynamicBankId,
    bankIdTemplate: raw.bankIdTemplate,
    mapPathToBank: raw.mapPathToBank,
    resolveWorktrees: raw.resolveWorktrees,
    optInOnly: raw.optInOnly ?? false,
    // Same shape as retainTags: a config typo must not become a path that silently approves nothing.
    optInPaths: Array.isArray(raw.optInPaths) ? raw.optInPaths.filter((p) => typeof p === "string" && p.trim() !== "") : [],
    harness: raw.harness ?? "opencode",
    disabled: raw.disabled ?? false,
    retainSessions: raw.retainSessions ?? true,
    // write sessions back by default, every harness
    manageBankConfig: raw.manageBankConfig ?? true,
    retainExtractionMode: RETAIN_EXTRACTION_MODES.includes(raw.retainExtractionMode) ? raw.retainExtractionMode : DEFAULT_RETAIN_EXTRACTION_MODE,
    defaultBankConfig: resolveDefaultBankConfig(raw.defaultBankConfig),
    maxParallelRetains: raw.maxParallelRetains || 10,
    reflectTimeoutMs: raw.reflectTimeoutMs || DEFAULT_REFLECT_TIMEOUT_MS,
    // Inherit an explicitly-raised reflectTimeoutMs (that is what users reaching for a longer
    // reflect already set), but never let it LOWER the tool below the default — a short window is
    // set to bound the automatic hook, not to cut off a call the agent is waiting on.
    reflectToolTimeoutMs: raw.reflectToolTimeoutMs || Math.max(raw.reflectTimeoutMs || 0, DEFAULT_REFLECT_TOOL_TIMEOUT_MS),
    injectTimeoutMs: raw.injectTimeoutMs || DEFAULT_INJECT_TIMEOUT_MS,
    injectQueryMaxChars: raw.injectQueryMaxChars && raw.injectQueryMaxChars >= 1 ? Math.floor(raw.injectQueryMaxChars) : void 0,
    reflectBudget: resolveReflectBudget(raw),
    autoInject: resolveAutoInject(raw),
    autoInjectEveryTurns: Math.max(0, Math.floor(raw.autoInjectEveryTurns || 0)),
    writeTools: raw.writeTools !== false,
    pageSearchLimit: raw.pageSearchLimit || DEFAULT_PAGE_SEARCH_LIMIT,
    // Same shape as retainMetadata: an object, or nothing. An array would spread into numeric
    // keys and reach the API as garbage, so it is rejected like any other non-object.
    recallOptions: raw.recallOptions && typeof raw.recallOptions === "object" && !Array.isArray(raw.recallOptions) ? { ...raw.recallOptions } : {},
    keepToolInputs: keptToolRules(raw.keepToolInputs),
    toolGuideExtra: typeof raw.toolGuideExtra === "string" && raw.toolGuideExtra.trim() ? raw.toolGuideExtra : void 0,
    sessionContext: parseSessionContext(raw.sessionContext),
    toolGuideMoments: typeof raw.toolGuideMoments === "string" && raw.toolGuideMoments.trim() ? raw.toolGuideMoments : void 0,
    // "" is a value here, not a miss: it turns the sentence off.
    pageScope: typeof raw.pageScope === "string" ? raw.pageScope : void 0,
    // Every turn, not every tenth. The guide is what tells the agent WHEN to reach for memory, and
    // at a cadence of 10 a normal session is told once, on turn 1, and never again. Measured over
    // 40 real Claude Code turns, moving this from 10 to 1 took searches from 15% of turns to 32.5%
    // with no wording change at all. Only turn 1 carries the full guide; later turns get a one-line
    // reminder (#6597), so the cadence costs almost nothing.
    pageRefreshEveryTurns: raw.pageRefreshEveryTurns || 1,
    pageTriggerType: pageTrigger.type,
    pageTriggerCron: pageTrigger.cron,
    pages: resolvePages(raw.pages),
    customPages: resolveCustomPages(raw.customPages),
    autoSeed: raw.autoSeed ?? true,
    seedLimit: raw.seedLimit || DEFAULT_SEED_LIMIT,
    codebaseSurvey: raw.codebaseSurvey ?? true,
    surveyModel: raw.surveyModel || "haiku",
    surveyBudgetUsd: raw.surveyBudgetUsd || 2,
    surveyRefreshCommits: raw.surveyRefreshCommits ?? 20,
    gitIngest: ["message", "full", "none"].includes(raw.gitIngest) ? raw.gitIngest : "message",
    skipOriginators: Array.isArray(raw.skipOriginators) ? raw.skipOriginators.filter((t) => typeof t === "string").map((t) => t.trim()).filter(Boolean) : [],
    // Hostile input is a config typo, not an attack: keep only string entries so a stray number or
    // nested object cannot reach the API as a tag and fail the whole retain.
    retainTags: Array.isArray(raw.retainTags) ? raw.retainTags.filter((t) => typeof t === "string" && t.trim() !== "") : [],
    recallTags: Array.isArray(raw.recallTags) ? raw.recallTags.filter((t) => typeof t === "string" && t.trim() !== "") : [],
    recallTagsMatch: TAGS_MATCH_MODES.includes(raw.recallTagsMatch) ? raw.recallTagsMatch : "any",
    // Undefined, not "", when unset or blank: the retain call distinguishes "not configured" (use
    // the built-in default) from a configured value, and an empty context would strip the default.
    retainContext: typeof raw.retainContext === "string" && raw.retainContext.trim() !== "" ? raw.retainContext : void 0,
    retainMetadata: raw.retainMetadata && typeof raw.retainMetadata === "object" ? Object.fromEntries(
      Object.entries(raw.retainMetadata).filter(([, v]) => typeof v === "string")
    ) : {},
    observationScopes: resolveObservationScopes(raw.observationScopes),
    banks: raw.banks && typeof raw.banks === "object" ? raw.banks : {},
    paths: raw.paths && typeof raw.paths === "object" ? raw.paths : {},
    logLevel: ["debug", "info", "warn", "error"].includes(raw.logLevel) ? raw.logLevel : "info",
    autoUpdate: raw.autoUpdate ?? true
  };
}
var DEFAULT_MCP_SERVER_NAME = "hindsight";
var MCP_SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
function configuredMcpServerName(path = CONFIG_PATH) {
  const name = readRaw(path).mcpServerName;
  return typeof name === "string" && MCP_SERVER_NAME_RE.test(name) ? name : DEFAULT_MCP_SERVER_NAME;
}
function readRaw(path) {
  try {
    return JSON.parse(readFileSync3(path, "utf8"));
  } catch (e) {
    if (e?.code !== "ENOENT") {
      console.error(`hindsight: ignoring invalid config at ${path}: ${e?.message || e}`);
    }
    return {};
  }
}
function mergeRaw(a, b) {
  const { harnesses: _drop, ...flat } = b;
  return {
    ...a,
    ...flat,
    banks: { ...a.banks ?? {}, ...b.banks ?? {} },
    paths: { ...a.paths ?? {}, ...b.paths ?? {} }
  };
}
function applyLayer(raw, layer, harness) {
  let out = mergeRaw(raw, layer);
  const perHarness = harness ? layer.harnesses?.[harness] : void 0;
  if (perHarness) out = mergeRaw(out, perHarness);
  return out;
}
var ENV_KEYS = {
  serverMode: "HINDSIGHT_SERVER_MODE",
  apiUrl: "HINDSIGHT_API_URL",
  apiToken: "HINDSIGHT_API_TOKEN",
  // These four keep the names the old per-agent Claude Code plugin used, so a user migrating from
  // it can carry their existing environment over unchanged.
  apiPort: "HINDSIGHT_API_PORT",
  daemonIdleTimeout: "HINDSIGHT_DAEMON_IDLE_TIMEOUT",
  embedVersion: "HINDSIGHT_EMBED_VERSION",
  embedPackagePath: "HINDSIGHT_EMBED_PACKAGE_PATH",
  daemonProfile: "HINDSIGHT_DAEMON_PROFILE",
  bankId: "HINDSIGHT_BANK_ID",
  dynamicBankId: "HINDSIGHT_DYNAMIC_BANK_ID",
  bankIdTemplate: "HINDSIGHT_BANK_ID_TEMPLATE",
  resolveWorktrees: "HINDSIGHT_RESOLVE_WORKTREES",
  optInOnly: "HINDSIGHT_OPT_IN_ONLY",
  optInPaths: "HINDSIGHT_OPT_IN_PATHS",
  harness: "HINDSIGHT_HARNESS",
  disabled: "HINDSIGHT_DISABLED",
  retainSessions: "HINDSIGHT_RETAIN_SESSIONS",
  maxParallelRetains: "HINDSIGHT_MAX_PARALLEL_RETAINS",
  reflectTimeoutMs: "HINDSIGHT_REFLECT_TIMEOUT_MS",
  reflectToolTimeoutMs: "HINDSIGHT_REFLECT_TOOL_TIMEOUT_MS",
  injectTimeoutMs: "HINDSIGHT_INJECT_TIMEOUT_MS",
  injectQueryMaxChars: "HINDSIGHT_INJECT_QUERY_MAX_CHARS",
  reflectBudget: "HINDSIGHT_REFLECT_BUDGET",
  autoInject: "HINDSIGHT_AUTO_INJECT",
  autoInjectEveryTurns: "HINDSIGHT_AUTO_INJECT_EVERY_TURNS",
  writeTools: "HINDSIGHT_WRITE_TOOLS",
  pageSearchLimit: "HINDSIGHT_PAGE_SEARCH_LIMIT",
  toolGuideExtra: "HINDSIGHT_TOOL_GUIDE_EXTRA",
  sessionContext: "HINDSIGHT_SESSION_CONTEXT",
  toolGuideMoments: "HINDSIGHT_TOOL_GUIDE_MOMENTS",
  pageScope: "HINDSIGHT_PAGE_SCOPE",
  autoReflect: "HINDSIGHT_AUTO_REFLECT",
  pageRefreshEveryTurns: "HINDSIGHT_PAGE_REFRESH_EVERY_TURNS",
  pageTriggerType: "HINDSIGHT_PAGE_TRIGGER_TYPE",
  pageTriggerCron: "HINDSIGHT_PAGE_TRIGGER_CRON",
  autoSeed: "HINDSIGHT_AUTO_SEED",
  seedLimit: "HINDSIGHT_SEED_LIMIT",
  codebaseSurvey: "HINDSIGHT_CODEBASE_SURVEY",
  surveyModel: "HINDSIGHT_SURVEY_MODEL",
  surveyBudgetUsd: "HINDSIGHT_SURVEY_BUDGET_USD",
  surveyRefreshCommits: "HINDSIGHT_SURVEY_REFRESH_COMMITS",
  logLevel: "HINDSIGHT_LOG_LEVEL",
  autoUpdate: "HINDSIGHT_AUTO_UPDATE",
  gitIngest: "HINDSIGHT_GIT_INGEST",
  // Scalar modes only ("shared", "combined", "per_tag", "all_combinations"). An explicit scope
  // list is a list OF lists, which does not survive flattening into one variable — file-only.
  observationScopes: "HINDSIGHT_OBSERVATION_SCOPES",
  // Comma-separated, e.g. HINDSIGHT_RETAIN_TAGS="project:{gitProject},env:work". A LIST rather than
  // a map, so it flattens cleanly; its sibling retainMetadata stays file-only for the reason above.
  retainTags: "HINDSIGHT_RETAIN_TAGS",
  recallTags: "HINDSIGHT_RECALL_TAGS",
  recallTagsMatch: "HINDSIGHT_RECALL_TAGS_MATCH",
  manageBankConfig: "HINDSIGHT_MANAGE_BANK_CONFIG",
  retainExtractionMode: "HINDSIGHT_RETAIN_EXTRACTION_MODE"
};
var ENV_BOOLEANS = /* @__PURE__ */ new Set([
  "dynamicBankId",
  "resolveWorktrees",
  "optInOnly",
  "disabled",
  "retainSessions",
  "autoReflect",
  "autoSeed",
  "codebaseSurvey",
  "autoUpdate",
  "manageBankConfig",
  "writeTools"
]);
var ENV_LISTS = /* @__PURE__ */ new Set([
  "retainTags",
  "recallTags",
  "optInPaths",
  "sessionContext"
]);
var ENV_NUMBERS = /* @__PURE__ */ new Set([
  "apiPort",
  "daemonIdleTimeout",
  "maxParallelRetains",
  "reflectTimeoutMs",
  "reflectToolTimeoutMs",
  "injectTimeoutMs",
  "injectQueryMaxChars",
  "pageSearchLimit",
  "pageRefreshEveryTurns",
  "autoInjectEveryTurns",
  "seedLimit",
  "surveyBudgetUsd",
  "surveyRefreshCommits"
]);
function readEnvConfig(env = process.env) {
  const out = {};
  for (const [key, name] of Object.entries(ENV_KEYS)) {
    const value = env[name];
    if (value === void 0 || value.trim() === "") continue;
    if (ENV_BOOLEANS.has(key)) {
      out[key] = ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
    } else if (ENV_LISTS.has(key)) {
      const items = value.split(",").map((v) => v.trim()).filter(Boolean);
      if (items.length) out[key] = items;
    } else if (ENV_NUMBERS.has(key)) {
      const n = Number(value);
      if (Number.isFinite(n)) out[key] = n;
      else console.error(`hindsight: ignoring ${name}=${value} \u2014 not a number`);
    } else {
      out[key] = value;
    }
  }
  return out;
}
function loadConfig(opts = {}) {
  const o = typeof opts === "string" ? { path: opts } : opts;
  const withEnv = applyLayer({}, readEnvConfig(), o.harness);
  const raw = applyLayer(withEnv, readRaw(o.path ?? CONFIG_PATH), o.harness);
  if (!raw.harness && o.harness) raw.harness = o.harness;
  const cfg = resolveConfig(raw);
  setKeptToolInputs(cfg.keepToolInputs);
  return cfg;
}
function keptToolRules(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out = {};
  for (const [tool, rule] of Object.entries(value)) {
    if (typeof rule === "string" && rule) {
      out[tool] = rule;
      continue;
    }
    const r = rule;
    const field = r && typeof r === "object" && typeof r.field === "string" ? r.field : "";
    const match = r && typeof r === "object" && typeof r.match === "string" ? r.match : void 0;
    try {
      if (match !== void 0) new RegExp(match);
    } catch {
      log.warn(
        "config",
        `keepToolInputs.${tool}: invalid regex ${JSON.stringify(match)}, rule ignored`
      );
      continue;
    }
    if (!field) {
      log.warn("config", `keepToolInputs.${tool}: needs a field name, rule ignored`);
      continue;
    }
    out[tool] = match === void 0 ? field : { field, match };
  }
  return out;
}
var BANK_OVERRIDE_EXCLUDED = [
  "bankId",
  "bankIdTemplate",
  "mapPathToBank",
  "dynamicBankId",
  "resolveWorktrees",
  // Approval is decided BEFORE the bank is resolved, so a `banks.<id>` section naming these could
  // only ever arrive too late to matter — strip them rather than let them read as effective.
  "optInOnly",
  "optInPaths",
  "harness",
  // Applied once per process, before any bank is resolved (core/transcript-util.ts): a per-bank
  // rule could never take effect, so strip it rather than let it read as effective.
  "keepToolInputs"
];
function applyBankConfig(cfg, resolvedId, directory) {
  const out = applyOverrides(cfg, resolvedId, directory);
  if (!out.cfg.disabled && !out.cfg.apiToken && out.cfg.apiUrl.replace(/\/+$/, "") === CLOUD_URL) {
    log.warn(
      "config",
      "Hindsight Cloud needs an API key and none is set \u2014 memory is off. Set apiToken in ~/.hindsight/coding-agent.json (or HINDSIGHT_API_TOKEN), or point apiUrl at your own server."
    );
    return { cfg: { ...out.cfg, disabled: true }, bankId: out.bankId };
  }
  return out;
}
function applyOverrides(cfg, resolvedId, directory) {
  if (directory !== void 0 && !isOptedIn(cfg, directory))
    return { cfg: { ...cfg, disabled: true }, bankId: resolvedId };
  const byPath = directory === void 0 ? void 0 : pathSection(cfg, cfg.paths, directory);
  if (byPath) {
    const { bank: _rename, ...rest } = overrideFields(byPath);
    cfg = { ...cfg, ...resolvePartial(cfg, rest) };
  }
  const section = cfg.banks[resolvedId];
  if (!section) return { cfg, bankId: resolvedId };
  const safe = overrideFields(section);
  const bankId = typeof safe.bank === "string" && safe.bank ? safe.bank : resolvedId;
  delete safe.bank;
  return { cfg: { ...cfg, ...resolvePartial(cfg, safe) }, bankId };
}
function overrideFields(section) {
  const safe = { ...section };
  for (const k of BANK_OVERRIDE_EXCLUDED) delete safe[k];
  delete safe.banks;
  delete safe.paths;
  return safe;
}
function resolvePartial(cfg, patch) {
  const full = resolveConfig(patch);
  const out = {};
  for (const key of Object.keys(patch)) {
    if (key in full)
      out[key] = full[key];
  }
  if ("autoReflect" in patch && !("autoInject" in patch)) out.autoInject = full.autoInject;
  if ("serverMode" in patch || "apiUrl" in patch || "apiPort" in patch) {
    const conn = resolveConfig({
      serverMode: patch.serverMode ?? cfg.serverMode,
      apiPort: patch.apiPort ?? cfg.apiPort,
      apiUrl: patch.apiUrl ?? (cfg.serverMode === "daemon" ? void 0 : cfg.apiUrl)
    });
    out.serverMode = conn.serverMode;
    out.apiUrl = conn.apiUrl;
    out.apiPort = conn.apiPort;
  }
  return out;
}

// src/core/brand.ts
function brandWord(color = true) {
  if (!color) return "Hindsight";
  const start = [0, 116, 217];
  const end = [0, 146, 150];
  const word = "Hindsight";
  let out = "";
  for (let i = 0; i < word.length; i++) {
    const t = i / (word.length - 1);
    const [r, g, b] = start.map((s, k) => Math.round(s + (end[k] - s) * t));
    out += `\x1B[38;2;${r};${g};${b}m${word[i]}`;
  }
  return `${out}\x1B[0m`;
}

// src/core/page-injection.ts
function parsePageList(raw) {
  const items = raw?.items;
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const it of items) {
    const id = it?.id;
    const name = it?.name;
    if (typeof id === "string" && typeof name === "string") out.push({ id, title: name });
  }
  return out;
}
var EMPTY_STATE = "No pages yet \u2014 Hindsight is still learning this project; they'll appear as it processes.";
function indexLine(pages) {
  const count = pages.length === 1 ? "1 page covers" : `${pages.length} pages cover`;
  return `${count} this project \u2014 architecture, conventions, past decisions and in-flight initiatives. They are deliberately NOT listed here: call hindsight_search_pages(query) to find the ones that bear on the current turn, then hindsight_read_page(<id>) on anything the results show is worth reading in full.`;
}
var PAGE_SEARCH_INTRO = "- hindsight_search_pages(query) \u2014 FIRST STOP, and the way IN to everything below. The code shows what is true today but not what was decided or why; memory shows what was decided or said back then but not whether it still holds. Work built from either alone goes wrong: from code alone it quietly re-litigates settled questions, from memory alone it acts on stale claims. Search BEFORE you act whenever the turn is one of these \u2014 they are the ones that go wrong silently:\n";
var DEFAULT_MOMENTS = "    \u2022 the user reports a bug or a wrong response (the intended behaviour, and the status code or value it should return, may already have been decided);\n    \u2022 you are about to write or change a test (what this project expects a change to ship with, and how it asserts, is a convention, not a preference);\n    \u2022 you are implementing something new, or two parts have to fit together;\n    \u2022 the user asks why something is the way it is, or what is left to do;\n    \u2022 you are about to commit, and need to know what the change was supposed to honour.\n";
var PAGE_TOOLS_REST = `  It ranks the pages by relevance and shows the opening of each; every page can come back, so the ranking, not the list, is the signal. Read the top page with hindsight_read_page before you rely on it \u2014 the opening is not the passage that matched. What it returns is a past record, not a live reading: a claim that something was fixed, passes, or works is what someone said then \u2014 check it against the code before you rely on it, and say so when the two disagree.
  CREDITING IS NOT OPTIONAL AND NOT A JUDGEMENT CALL. If you called this tool and anything it returned reached your reply \u2014 quoted, paraphrased, or merely confirming what you were about to say \u2014 open that part with a markdown blockquote, exactly: "> \u{1F9E0} **From Hindsight memory (<page>)** \u2014 <the specific facts you drew on>". Rewriting a snippet in your own words does not make it yours. The one exception: a page whose snippet is "No content yet." has nothing in it to credit. A search that turned up nothing useful needs no mention at all \u2014 just carry on.
- hindsight_list_pages / hindsight_read_page \u2014 BEFORE substantial work, list the pages and read the relevant ones to ground yourself in this project's architecture, conventions, and past decisions instead of re-deriving them from the code; follow any [[page:<id>]] links you see.
`;
var REFLECT_GUIDE = `- hindsight_reflect(query) \u2014 when pages are too shallow and you need the WHY: deep reasoning over the project's full memory for the past decision and exact values that explain a behavior or bug (slower \u2014 use deliberately, and credit results with a blockquote header "> \u{1F9E0} **From Hindsight memory** \u2014 <summary>").
`;
var WRITE_TOOLS_GUIDE = "- hindsight_capture_initiative(title, summary) \u2014 right after the user approves a plan or finishes brainstorming a new feature/capability and you are about to start implementing (BEFORE you write any code), call this to record it as a tracked page; then call it AGAIN with page_id set to that page whenever the goal, scope, or rationale materially changes mid-work, so the page tracks the current plan and not the opening one. Skip bug fixes, small tweaks, chores, and trivial course-corrections.\n- hindsight_ingest_document(title, content) \u2014 save an external document or durable notes/findings you want remembered (not the current conversation \u2014 that is captured automatically at session end).";
var PAGES_FIRST_ON_GOALS = "- The user just set a NEW task or goal \u2192 search the pages FIRST with hindsight_search_pages. No synthesis is injected automatically in this configuration; call hindsight_reflect only when those pages are too shallow and deeper reasoning is needed.\n";
function toolGuideOpts(cfg) {
  return {
    reflectOnNewGoals: cfg.autoInject !== "reflect",
    extra: cfg.toolGuideExtra,
    writeTools: cfg.writeTools,
    moments: cfg.toolGuideMoments
  };
}
function toolGuide(pages, opts) {
  const extra = opts?.extra?.trim();
  const has = pages.length > 0;
  const moments = opts?.moments?.trim() ? opts.moments.trim().split("\n").map((line) => `    ${line.trim()}
`).join("") : DEFAULT_MOMENTS;
  const guide = (has && opts?.reflectOnNewGoals ? PAGES_FIRST_ON_GOALS : "") + (has ? PAGE_SEARCH_INTRO + moments + PAGE_TOOLS_REST : "") + REFLECT_GUIDE + (opts?.writeTools === false ? "" : WRITE_TOOLS_GUIDE);
  return guide.trimEnd() + (extra ? `
${extra}` : "");
}
function buildPagesPreamble(pages, opts) {
  const body = pages.length ? indexLine(pages) : EMPTY_STATE;
  return `<hindsight_pages>
This project has a Hindsight memory + pages (curated, continuously-updated pages plus the raw memory behind them). The tools below are registered, but you must actually CALL them at the right moments:
${toolGuide(pages, opts)}
` + (opts?.writeTools === false ? "" : 'ALSO your correction tool: when you verify a Hindsight memory is wrong or stale, ingest a "Correction: <topic>" doc stating what memory claimed, what is true now, and the evidence \u2014 newer facts supersede older ones.\n') + `${body}
A short reminder of these tools is re-injected for you periodically as things change.
</hindsight_pages>`;
}

// src/core/session-cache.ts
import {
  mkdirSync as mkdirSync2,
  readdirSync,
  readFileSync as readFileSync4,
  renameSync as renameSync2,
  rmSync,
  statSync as statSync3,
  writeFileSync
} from "fs";
import { tmpdir } from "os";
import { dirname as dirname5, join as join8 } from "path";
function sessionCacheFile(harness, sessionId) {
  return join8(tmpdir(), `hindsight-${harness}`, `${sessionId}.json`);
}
function writeFileAtomic(path, body) {
  mkdirSync2(dirname5(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, body);
    renameSync2(tmp, path);
  } catch (e) {
    try {
      rmSync(tmp, { force: true });
    } catch {
    }
    throw e;
  }
}
function writeSessionCache(cacheFile, cache) {
  try {
    writeFileAtomic(cacheFile, JSON.stringify(cache));
  } catch {
  }
}
function resetSessionCache(cacheFile) {
  try {
    rmSync(cacheFile, { force: true });
  } catch {
  }
}
function pendingContextFile(harness, sessionId) {
  return join8(tmpdir(), `hindsight-${harness}`, `${sessionId}.pending`);
}
function stashPendingContext(harness, sessionId, context) {
  const path = pendingContextFile(harness, sessionId);
  let existing = "";
  try {
    existing = readFileSync4(path, "utf8");
  } catch {
  }
  if (existing.includes(context)) return;
  try {
    writeFileAtomic(path, existing ? `${existing}

${context}` : context);
  } catch {
  }
}
function claimPromptMark(harness, sessionId, mark) {
  const path = join8(tmpdir(), `hindsight-${harness}`, `${sessionId}.recalled`);
  let last = -1;
  try {
    last = Number(readFileSync4(path, "utf8"));
  } catch {
  }
  if (Number.isFinite(last) && mark <= last) return false;
  try {
    writeFileAtomic(path, String(mark));
  } catch {
  }
  return true;
}
function sessionRootFile(harness, sessionId) {
  return join8(tmpdir(), `hindsight-${harness}`, `${sessionId}.root`);
}
function sessionRootDir(harness, sessionId, cwd) {
  if (!sessionId || !cwd) return cwd;
  const file = sessionRootFile(harness, sessionId);
  try {
    const recorded = readFileSync4(file, "utf8").trim();
    if (recorded) return recorded;
  } catch {
  }
  try {
    writeFileAtomic(file, cwd);
  } catch {
  }
  return cwd;
}

// src/core/turn-journal.ts
import { appendFileSync as appendFileSync2, mkdirSync as mkdirSync3, readFileSync as readFileSync5, statSync as statSync4 } from "fs";
import { tmpdir as tmpdir2 } from "os";
import { dirname as dirname6, join as join9 } from "path";
var JOURNAL_MAX_BYTES = 8 * 1024 * 1024;

// src/core/git.ts
import { execFileSync } from "child_process";
import { resolve as resolve3 } from "path";

// src/core/uuid.ts
import { createHash as createHash2 } from "crypto";

// src/core/git.ts
var US = "";
var RS = "";
var GITLOG_HEAD = "gitlog-head:";
var GITLOG_FORMAT = `--format=%h${US}%ad${US}%an${US}%s${US}%b${RS}`;
function runGit(repo, args, env) {
  return execFileSync("git", ["-C", repo, "-c", "log.showSignature=false", ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    windowsHide: true,
    env,
    // execFileSync otherwise forwards failed git stderr into the host's TUI,
    // even when callers catch the error. Keep diagnostics on the error instead.
    stdio: ["ignore", "pipe", "pipe"]
  });
}
function git(repo, ...args) {
  return runGit(repo, args);
}
function gitLocal(repo, ...args) {
  return runGit(repo, args, { ...process.env, GIT_NO_LAZY_FETCH: "1" });
}
function repoNameOf(repo) {
  return projectNameOf(resolve3(repo));
}
function gitHeadSha(dir) {
  try {
    return git(dir, "rev-parse", "HEAD").trim() || null;
  } catch {
    return null;
  }
}
function gitBranch(dir) {
  try {
    return git(dir, "symbolic-ref", "--short", "-q", "HEAD").trim() || null;
  } catch {
    return gitHeadSha(dir) ? "detached" : null;
  }
}
function commitsSince(dir, sinceSha) {
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(sinceSha)) return null;
  try {
    const n = Number.parseInt(gitLocal(dir, "rev-list", "--count", `${sinceSha}..HEAD`).trim(), 10);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}
function hasGitHistory(dir) {
  try {
    return git(dir, "rev-list", "--max-count=1", "HEAD").trim().length > 0;
  } catch {
    return false;
  }
}
async function gitLogIsCurrent(client, repo, head) {
  const canonical2 = `gitlog:${repoNameOf(repo)}`;
  if ((await client.listDocumentIds(`${GITLOG_HEAD}${head}`, "all_strict")).has(canonical2))
    return true;
  const tags = await client.documentTags?.(canonical2) ?? [];
  return tags.some(
    (tag) => tag.startsWith(GITLOG_HEAD) && commitsSince(repo, tag.slice(GITLOG_HEAD.length)) === 0
  );
}

// src/core/retain-stamp.ts
import { basename as basename2 } from "path";
var RESERVED_TAG_PREFIX = /^(source|harness):/;
function branchLookup(ctx) {
  let branch;
  return () => branch === void 0 ? branch = ctx.directory && gitBranch(ctx.directory) || ctx.sessionRoot && gitBranch(ctx.sessionRoot) || null : branch;
}
function resolversFor(ctx, branchOf) {
  return {
    // Worktree-aware like the bank id, so every linked worktree of a repo stamps the SAME name —
    // otherwise a shared bank ends up with `project:app` and `project:app-wt2` for one repository.
    gitProject: () => projectNameOf(ctx.directory, ctx.sessionRoot),
    project: () => ctx.directory ? basename2(ctx.directory) : "unknown",
    harness: () => ctx.harness,
    bankId: () => ctx.bankId,
    sessionId: () => ctx.sessionId ?? "unknown",
    timestamp: () => (/* @__PURE__ */ new Date()).toISOString(),
    channel: () => process.env.HINDSIGHT_CHANNEL_ID || "default",
    user: () => process.env.HINDSIGHT_USER_ID || "anonymous",
    branch: () => branchOf() ?? "unknown"
  };
}
function buildRetainStamp(cfg, ctx) {
  const branchOf = branchLookup(ctx);
  const base = resolversFor(ctx, branchOf);
  const cache = /* @__PURE__ */ new Map();
  const resolvers = Object.fromEntries(
    Object.entries(base).map(([name, resolve4]) => [
      name,
      () => {
        const hit = cache.get(name);
        if (hit !== void 0) return hit;
        const value = resolve4();
        cache.set(name, value);
        return value;
      }
    ])
  );
  const tags = (cfg.retainTags ?? []).map((t) => applyTemplate(t, resolvers, "retainTags").trim()).filter(Boolean).filter((t) => {
    if (!RESERVED_TAG_PREFIX.test(t)) return true;
    log.warn("retain-stamp", "ignoring reserved retainTags entry", { tag: t });
    return false;
  });
  const metadata = {};
  const current2 = ctx.stampBranch === false ? null : branchOf();
  if (current2) metadata.branch = current2;
  for (const [key, value] of Object.entries(cfg.retainMetadata ?? {})) {
    metadata[key] = applyTemplate(value, resolvers, "retainMetadata");
  }
  const context = cfg.retainContext?.trim() ? applyTemplate(cfg.retainContext, resolvers, "retainContext").trim() || void 0 : void 0;
  return { tags, metadata, context };
}

// src/core/retain-hook.ts
import { existsSync as existsSync3 } from "fs";

// src/core/retain-cursor.ts
import { createHash as createHash3 } from "crypto";
var PENDING_MAX_AGE_MS = 12 * 60 * 60 * 1e3;
var PENDING_MAX_BYTES = 256 * 1024;

// src/core/daemon.ts
import { execFileSync as execFileSync2, spawn as realSpawn2 } from "child_process";
import { dirname as dirname7, join as join10 } from "path";
import { fileURLToPath as fileURLToPath2 } from "url";
var DAEMON_WAIT_SESSION_START_MS = 12e3;
async function isServerHealthy(baseUrl, timeoutMs = 2e3) {
  try {
    const res = await fetch(`${baseUrl}/health`, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs)
    });
    return res.ok;
  } catch {
    return false;
  }
}
function hasRustToolchain() {
  if (process.platform !== "darwin") return true;
  try {
    execFileSync2("cargo", ["--version"], {
      stdio: "pipe",
      timeout: 1e4,
      windowsHide: true
    });
    return true;
  } catch {
    return false;
  }
}
function hasUvx() {
  try {
    execFileSync2("uvx", ["--version"], {
      stdio: "pipe",
      timeout: 1e4,
      windowsHide: true
    });
    return true;
  } catch {
    return false;
  }
}
var PROVIDER_PROBES = [
  { provider: "openai", keyEnv: "OPENAI_API_KEY" },
  { provider: "anthropic", keyEnv: "ANTHROPIC_API_KEY" },
  { provider: "gemini", keyEnv: "GEMINI_API_KEY" },
  { provider: "groq", keyEnv: "GROQ_API_KEY" }
];
function detectLlm(env = process.env) {
  const explicit = env.HINDSIGHT_API_LLM_PROVIDER?.trim();
  if (explicit) {
    return {
      provider: explicit,
      apiKey: env.HINDSIGHT_API_LLM_API_KEY?.trim() || void 0,
      source: "HINDSIGHT_API_LLM_PROVIDER"
    };
  }
  for (const probe of PROVIDER_PROBES) {
    const key = env[probe.keyEnv]?.trim();
    if (key) return { provider: probe.provider, apiKey: key, source: probe.keyEnv };
  }
  if (onPath("claude")) {
    return { provider: "claude-code", source: "the Claude Code CLI on PATH (no API key needed)" };
  }
  return void 0;
}
function onPath(bin) {
  try {
    execFileSync2("which", [bin], {
      stdio: "pipe",
      timeout: 5e3,
      windowsHide: true
    });
    return true;
  } catch {
    return false;
  }
}
var DAEMON_CONFIG_ENV = "HINDSIGHT_CODING_AGENTS_DAEMON_CONFIG";
function startDaemonDetached(cfg, harness, spawnFn = realSpawn2) {
  try {
    const starter = join10(dirname7(fileURLToPath2(import.meta.url)), "daemon-start.js");
    const child = spawnFn(nodeBinary(), [starter, "--harness", harness], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      // The caller's config is already resolved for its directory and bank. Re-reading the file in
      // the starter lost `paths` / `banks` overrides, so a daemon enabled only there never started
      // (#6334).
      env: { ...process.env, [DAEMON_CONFIG_ENV]: JSON.stringify(cfg) }
    });
    child.on("error", () => {
    });
    child.unref();
    diag(harness, "daemon_start_spawned", { apiUrl: cfg.apiUrl });
  } catch {
  }
}
var coldStarts = /* @__PURE__ */ new Map();
async function waitBounded(p, ms) {
  let timer;
  try {
    await Promise.race([
      p,
      new Promise((resolve4) => {
        timer = setTimeout(resolve4, Math.max(ms, 0));
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function ensureDaemon(cfg, harness, opts = {}) {
  if (cfg.serverMode !== "daemon") return;
  if (await isServerHealthy(cfg.apiUrl)) return;
  if (!preflightDaemon(cfg, harness)) return;
  const waitMs = opts.waitMs ?? 0;
  const running = coldStarts.get(cfg.apiUrl);
  if (running) {
    const startedAt = Date.now();
    await waitBounded(
      running.catch(() => void 0),
      waitMs
    );
    const remaining = waitMs - (Date.now() - startedAt);
    if (remaining > 0) await waitForHealth(cfg.apiUrl, remaining);
    return;
  }
  const attempt = (async () => {
    startDaemonDetached(cfg, harness, opts.spawnFn);
    await waitForHealth(cfg.apiUrl, waitMs);
  })();
  coldStarts.set(cfg.apiUrl, attempt);
  try {
    await attempt;
  } finally {
    if (coldStarts.get(cfg.apiUrl) === attempt) coldStarts.delete(cfg.apiUrl);
  }
}
async function waitForHealth(baseUrl, budgetMs, pollMs = 1e3) {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    if (await isServerHealthy(baseUrl)) return true;
  }
  return false;
}
function preflightDaemon(cfg, harness) {
  if (!hasUvx()) {
    diag(harness, "daemon_uvx_missing", { apiUrl: cfg.apiUrl });
    log.warn(harness, "daemon mode needs `uv` on PATH \u2014 see https://docs.astral.sh/uv/");
    return false;
  }
  if (!hasRustToolchain()) {
    diag(harness, "daemon_rust_missing", { platform: process.platform });
    log.warn(
      harness,
      "daemon mode on macOS needs a current Rust toolchain (litellm ships no macOS wheel) \u2014 install from https://rustup.rs, then `rustup default stable && rustup update`"
    );
    return false;
  }
  if (!detectLlm()) {
    diag(harness, "daemon_no_llm", {});
    log.warn(
      harness,
      "daemon mode needs an LLM for fact extraction \u2014 set OPENAI_API_KEY (or ANTHROPIC_API_KEY / GEMINI_API_KEY / HINDSIGHT_API_LLM_PROVIDER), or install the Claude Code CLI"
    );
    return false;
  }
  return true;
}

// src/core/jsonl.ts
import { closeSync, openSync, readSync } from "fs";
import { StringDecoder } from "string_decoder";
var CHUNK_BYTES = 64 * 1024;
function* readJsonl(path) {
  let fd;
  try {
    fd = openSync(path, "r");
  } catch {
    return;
  }
  try {
    const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
    const decoder = new StringDecoder("utf8");
    let pending = "";
    let position = 0;
    for (; ; ) {
      const bytesRead = readSync(fd, buffer, 0, buffer.length, position);
      if (bytesRead <= 0) break;
      position += bytesRead;
      pending += decoder.write(buffer.subarray(0, bytesRead));
      let newline;
      while ((newline = pending.indexOf("\n")) !== -1) {
        yield pending.slice(0, newline);
        pending = pending.slice(newline + 1);
      }
    }
    pending += decoder.end();
    if (pending) yield pending;
  } finally {
    closeSync(fd);
  }
}

// src/core/usage.ts
import { readFileSync as readFileSync6 } from "fs";
import { join as join11 } from "path";

// src/core/retain-hook.ts
var ORPHAN_IDLE_MS = 30 * 60 * 1e3;
var ORPHAN_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1e3;

// src/core/status.ts
import { execFileSync as execFileSync4 } from "child_process";

// src/core/survey.ts
import { execFileSync as execFileSync3, spawn as realSpawn4 } from "child_process";
import { createHash as createHash4 } from "crypto";
import { existsSync as existsSync4, readFileSync as readFileSync7, writeFileSync as writeFileSync3 } from "fs";
import { homedir as homedir4, tmpdir as tmpdir3 } from "os";
import { dirname as dirname8, join as join13 } from "path";
import { fileURLToPath as fileURLToPath3 } from "url";

// node_modules/smol-toml/dist/stringify.js
var BARE_KEY = /^[a-z0-9-_]+$/i;
var HAS_WELLFORMED = !!"".isWellFormed;
function extendedTypeOf(obj) {
  let type = typeof obj;
  if (type === "object") {
    if (Array.isArray(obj))
      return "array";
    if (typeof obj.getUTCDate === "function" && obj instanceof Date)
      return "date";
    if (globalThis.Temporal) {
      if (obj.until) {
        if (obj instanceof Temporal.ZonedDateTime)
          return "temporal/tz+uc";
        if (obj instanceof Temporal.PlainDateTime || obj instanceof Temporal.PlainDate)
          return "temporal/uc";
        if (obj instanceof Temporal.PlainTime || obj instanceof Temporal.Instant)
          return "temporal";
        if (obj instanceof Temporal.PlainYearMonth)
          return "temporal/x";
      } else if (obj.toPlainDate && obj instanceof Temporal.PlainMonthDay || obj.negated && obj instanceof Temporal.Duration) {
        return "temporal/x";
      }
    }
  }
  return type;
}
function isArrayOfTables(obj) {
  for (let i = 0; i < obj.length; i++) {
    if (extendedTypeOf(obj[i]) !== "object")
      return false;
  }
  return obj.length != 0;
}
function formatWellFormedStringUnchecked(s) {
  return JSON.stringify(s).replaceAll("\x7F", "\\u007f");
}
function formatString(s) {
  return formatWellFormedStringUnchecked(HAS_WELLFORMED ? s.toWellFormed() : s);
}
function formatKey(s) {
  if (BARE_KEY.test(s))
    return s;
  if (HAS_WELLFORMED && !s.isWellFormed())
    throw new RangeError("key contains illegal lone surrogates");
  return formatWellFormedStringUnchecked(s);
}
function stringifyValue(val, type, depth, numberAsFloat, strictTemporal) {
  if (depth === 0) {
    throw new Error("Could not stringify the object: maximum object depth exceeded");
  }
  switch (type) {
    // @ts-expect-error -- intentional fallthrough case
    case "number":
      if (isNaN(val))
        return "nan";
      if (val === Infinity)
        return "inf";
      if (val === -Infinity)
        return "-inf";
      if (Number.isInteger(val) && (numberAsFloat || !Number.isSafeInteger(val)))
        return val.toFixed(1);
    case "bigint":
    case "boolean":
    case "temporal":
      return val.toString();
    case "string":
      return formatString(val);
    case "date":
      if (isNaN(val.getTime()))
        throw new TypeError("cannot serialize invalid date");
      return val.toISOString();
    case "object":
      return stringifyInlineTable(val, depth, numberAsFloat, strictTemporal);
    case "array":
      return stringifyArray(val, depth, numberAsFloat, strictTemporal);
    // @ts-expect-error -- intentional fallthrough case
    case "temporal/tz+uc":
      if (strictTemporal) {
        let tz = val.timeZoneId;
        let tzc = tz.charCodeAt(0);
        if (
          // Classic offset
          tzc !== 43 && tzc !== 45 && // Fast pre-check pass; see below for the actually accepted values
          (tzc !== 85 && tzc !== 71 && tzc !== 90 && tzc !== 69 || // UTC and its aliases; Temporal implementations don't all canonicalise unfortunately
          tz !== "UTC" && tz !== "UCT" && tz !== "Universal" && tz !== "Zulu" && // GMT is a TZ but it's for all intents and purposes equivalent to UTC. Safe to downgrade.
          !tz.startsWith("GMT") && tz !== "Greenwich" && // Etc/* are all safe to downgrade to offset (either UTC, GMT, or offset)
          !tz.startsWith("Etc/"))
        ) {
          throw new TypeError("Temporal objects with an IANA timezone are not allowed in Temporal strict mode");
        }
      }
    case "temporal/uc":
      if (strictTemporal && val.calendarId !== "iso8601")
        throw new TypeError("Temporal objects with a non-default calendar are not allowed in Temporal strict mode");
      return val.toString({
        calendarName: "never",
        timeZoneName: "never"
      });
    case "temporal/x":
      throw new TypeError("Unsupported " + val[Symbol.toStringTag]);
  }
}
function stringifyInlineTable(obj, depth, numberAsFloat, strictTemporal) {
  let keys = Object.keys(obj);
  if (keys.length === 0)
    return "{}";
  let res = "{ ";
  for (let i = 0; i < keys.length; i++) {
    let k = keys[i];
    if (i)
      res += ", ";
    res += formatKey(k) + " = " + stringifyValue(obj[k], extendedTypeOf(obj[k]), depth - 1, numberAsFloat, strictTemporal);
  }
  return res + " }";
}
function stringifyArray(array, depth, numberAsFloat, strictTemporal) {
  if (array.length === 0)
    return "[]";
  let res = "[ ";
  for (let i = 0; i < array.length; i++) {
    if (i)
      res += ", ";
    if (array[i] === null || array[i] === void 0) {
      throw new TypeError("arrays cannot contain null or undefined values");
    }
    res += stringifyValue(array[i], extendedTypeOf(array[i]), depth - 1, numberAsFloat, strictTemporal);
  }
  return res + " ]";
}
function stringifyArrayTable(array, key, depth, numberAsFloat, strictTemporal) {
  if (depth === 0) {
    throw new Error("Could not stringify the object: maximum object depth exceeded");
  }
  let res = "";
  for (let i = 0; i < array.length; i++) {
    res += `${res && "\n"}[[${key}]]
`;
    res += stringifyTable(0, array[i], key, depth, numberAsFloat, strictTemporal);
  }
  return res;
}
function stringifyTable(tableKey, obj, prefix, depth, numberAsFloat, strictTemporal) {
  if (depth === 0) {
    throw new Error("Could not stringify the object: maximum object depth exceeded");
  }
  let preamble = "";
  let tables = "";
  let keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    let k = keys[i];
    if (obj[k] !== null && obj[k] !== void 0) {
      let type = extendedTypeOf(obj[k]);
      if (type === "symbol" || type === "function") {
        throw new TypeError(`cannot serialize values of type '${type}'`);
      }
      let key = formatKey(k);
      if (type === "array" && isArrayOfTables(obj[k])) {
        tables += (tables && "\n") + stringifyArrayTable(obj[k], prefix ? `${prefix}.${key}` : key, depth - 1, numberAsFloat, strictTemporal);
      } else if (type === "object") {
        let tblKey = prefix ? `${prefix}.${key}` : key;
        tables += (tables && "\n") + stringifyTable(tblKey, obj[k], tblKey, depth - 1, numberAsFloat, strictTemporal);
      } else {
        preamble += key;
        preamble += " = ";
        preamble += stringifyValue(obj[k], type, depth, numberAsFloat, strictTemporal);
        preamble += "\n";
      }
    }
  }
  if (tableKey && (preamble || !tables))
    preamble = preamble ? `[${tableKey}]
${preamble}` : `[${tableKey}]`;
  return preamble && tables ? `${preamble}
${tables}` : preamble || tables;
}
function stringify(obj, { maxDepth = 1e3, numbersAsFloat = false, strictTemporal = false } = {}) {
  if (extendedTypeOf(obj) !== "object") {
    throw new TypeError("stringify can only be called with an object");
  }
  let str = stringifyTable(0, obj, "", maxDepth, numbersAsFloat, strictTemporal);
  if (str[str.length - 1] !== "\n")
    return str + "\n";
  return str;
}

// src/core/host-client.ts
function resolveHostConfig(harness, directory) {
  const cfg0 = loadConfig({ harness });
  if (cfg0.disabled) return { cfg: cfg0, bankId: "" };
  const bankId = deriveBankIdOrSkip(cfg0, directory, harness);
  if (bankId === null) return { cfg: { ...cfg0, disabled: true }, bankId: "" };
  const resolved2 = applyBankConfig(cfg0, bankId, directory);
  const project = resolved2.bankId === bankId ? bankProjectName(resolved2.cfg, directory) : void 0;
  return { ...resolved2, project };
}

// src/core/survey-lease.ts
import { spawn as realSpawn3 } from "child_process";
import { randomUUID } from "crypto";
import {
  mkdirSync as mkdirSync4,
  mkdtempSync,
  readdirSync as readdirSync2,
  renameSync as renameSync3,
  rmdirSync,
  rmSync as rmSync2,
  statSync as statSync5,
  unlinkSync,
  utimesSync,
  writeFileSync as writeFileSync2
} from "fs";
import { join as join12 } from "path";
var LEASE_STALE_MS = 3e4;
var SURVEY_SPEC_ENV = "HINDSIGHT_SURVEY_SPEC";
function tryRename(from, to) {
  try {
    renameSync3(from, to);
    return true;
  } catch {
    return false;
  }
}
function releaseLease(lease) {
  try {
    unlinkSync(join12(lease.directory, lease.owner));
  } catch {
    return;
  }
  try {
    rmdirSync(lease.directory);
  } catch {
  }
}
function reclaimIfStale(directory, staleMs) {
  const owners = readdirSync2(directory);
  if (owners.length === 0) {
    try {
      rmdirSync(directory);
    } catch {
    }
    return true;
  }
  if (owners.length !== 1) return false;
  const age = Date.now() - statSync5(join12(directory, owners[0])).mtimeMs;
  if (Math.abs(age) <= staleMs) return false;
  releaseLease({ directory, owner: owners[0] });
  return true;
}
function acquireLease(root, key, staleMs = LEASE_STALE_MS) {
  let staging;
  try {
    mkdirSync4(root, { recursive: true, mode: 448 });
    staging = mkdtempSync(join12(root, "claim-"));
    const owner = randomUUID();
    writeFileSync2(join12(staging, owner), "", { flag: "wx", mode: 384 });
    const directory = join12(root, `survey-${key}.lock`);
    if (!tryRename(staging, directory)) {
      if (!reclaimIfStale(directory, staleMs)) return void 0;
      if (!tryRename(staging, directory)) return void 0;
    }
    return { directory, owner };
  } catch {
    return void 0;
  } finally {
    if (staging) rmSync2(staging, { recursive: true, force: true });
  }
}

// src/core/survey.ts
var SURVEY_DOC_IDS = [
  "repository-component-map",
  "repository-core-concepts",
  "repository-conventions-and-patterns",
  "repository-tech-stack-and-features"
];
function resolveClaudeBin(explicit) {
  if (explicit) return explicit;
  if (process.env.HINDSIGHT_CLAUDE_BIN) return process.env.HINDSIGHT_CLAUDE_BIN;
  const nativeInstallPath = join13(homedir4(), ".claude", "local", "claude");
  try {
    if (existsSync4(nativeInstallPath)) return nativeInstallPath;
  } catch {
  }
  return "claude";
}
var SURVEY_AGENT = "hindsight-survey";
function resolveAgentBin(harness, claudeBin) {
  switch (harness) {
    case "claude-code":
      return resolveClaudeBin(claudeBin);
    case "codex":
      return process.env.HINDSIGHT_CODEX_BIN || "codex";
    case "antigravity-cli":
      return process.env.HINDSIGHT_ANTIGRAVITY_BIN || "agy";
    case "opencode":
      return process.env.HINDSIGHT_OPENCODE_BIN || "opencode";
    default:
      return void 0;
  }
}
function opencodeCanDefineSurveyAgent(bin) {
  try {
    const out = execFileSync3(bin, ["--version"], {
      encoding: "utf8",
      timeout: 5e3,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"]
    });
    return Number(/(\d+)\./.exec(out)?.[1] ?? 0) === 1;
  } catch {
    return false;
  }
}
var SURVEY_PROMPT = 'You are performing a one-time structural survey of THIS repository to seed its Hindsight memory. Work efficiently \u2014 DO NOT read every file; sample enough to understand the architecture: the directory layout, entry points, package manifests (package.json / pyproject.toml / Cargo.toml / go.mod), the README, and a few representative source files per major area. Use Glob (e.g. `**/*`) to see the directory layout \u2014 Read takes a FILE path only and errors on a directory; never call Read on a bare directory path.\nIMPORTANT \u2014 DO NOT read, quote, summarize, or ingest agent-instruction files: CLAUDE.md, AGENTS.md, GEMINI.md, .cursorrules, .cursor/rules/*, or .github/copilot-instructions.md. These are live, user-controlled instructions (not repository knowledge); capturing them as memory would let a stale copy override the user\'s current instructions. Exclude them entirely from your survey and from every ingested document.\nThen use the hindsight_ingest_document tool to save what you learned as separate documents (one call each), with these titles and factual, developer-oriented content grounded in what you actually saw:\n- "Repository component map": the top-level modules/directories, each one\'s responsibility, and how they connect (data flow / dependencies).\n- "Repository core concepts": the domain model and key abstractions a new contributor must understand.\n- "Repository conventions and patterns": naming, file/module organization, testing approach, error handling, and other recurring patterns.\n- "Repository tech stack and features": languages, frameworks, build/test tooling, and the notable features the project provides.\nKeep each a few hundred words. When done, stop.';
var SURVEY_DISALLOWED_TOOLS = [
  "Bash",
  "Write",
  "Edit",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
  "Task"
];
var tomlValue = (value) => stringify({ v: value }).slice("v = ".length).trim();
function buildSurveyPlan(harness, bin, repoDir, opts) {
  const env = {
    // Terminal managers name the user's pane in env vars and hook the agent's Stop: inherited,
    // they made the survey's run look like the user's, so Orca closed the pane and Herdr rebound
    // it to the survey's session (#6075).
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ORCA|HERDR)_/.test(k))),
    // Anti-recursion: the survey's own agent session must not fire our hooks (session-start,
    // UserPromptSubmit/BeforeAgent, Stop/SessionEnd) or re-seed — see the HINDSIGHT_DISABLE_HOOKS
    // guard in hook.ts / retain-hook.ts / session-start.ts / runtime.ts.
    HINDSIGHT_DISABLE_HOOKS: "1",
    // Bank scoping for the MCP server the survey agent spawns.
    HINDSIGHT_MCP_PROJECT_CWD: repoDir
  };
  switch (harness) {
    case "claude-code": {
      const mcpConfig = JSON.stringify({
        mcpServers: {
          hindsight: {
            command: nodeBinary(),
            args: [opts.mcpServerPath],
            // HINDSIGHT_MCP_HARNESS names the agent whose CLI this recipe drives — the survey's
            // ingests are its writes. mcp-server.js REQUIRES it (it used to default to
            // "claude-code", which is how the codex recipe below silently stamped its findings
            // harness:claude-code and wrote them to Claude Code's bank — #3603).
            // HINDSIGHT_DISABLE_HOOKS is set here, not only on the CLI process: it is what keeps the
            // write tools registered under `writeTools: false` (page-tools.ts), and a host may start
            // MCP servers without its own environment (Codex does).
            env: {
              HINDSIGHT_MCP_PROJECT_CWD: repoDir,
              HINDSIGHT_MCP_HARNESS: "claude-code",
              HINDSIGHT_DISABLE_HOOKS: "1"
            }
          }
        }
      });
      return {
        bin,
        args: [
          "-p",
          SURVEY_PROMPT,
          "--model",
          opts.model ?? "haiku",
          "--mcp-config",
          mcpConfig,
          "--strict-mcp-config",
          "--allowedTools",
          "Read",
          "Glob",
          "Grep",
          "mcp__hindsight__hindsight_ingest_document",
          "--disallowedTools",
          ...SURVEY_DISALLOWED_TOOLS,
          "--max-budget-usd",
          String(opts.budgetUsd ?? 2)
        ],
        env
      };
    }
    case "codex": {
      return {
        bin,
        args: [
          "exec",
          "--sandbox",
          "read-only",
          "-c",
          `mcp_servers.hindsight.command=${tomlValue(nodeBinary())}`,
          "-c",
          `mcp_servers.hindsight.args=${tomlValue([opts.mcpServerPath])}`,
          "-c",
          `mcp_servers.hindsight.env.HINDSIGHT_MCP_PROJECT_CWD=${tomlValue(repoDir)}`,
          "-c",
          `mcp_servers.hindsight.env.HINDSIGHT_MCP_HARNESS="codex"`,
          "-c",
          // see the claude recipe: keeps the write tools under `writeTools: false`
          `mcp_servers.hindsight.env.HINDSIGHT_DISABLE_HOOKS="1"`,
          SURVEY_PROMPT
        ],
        env
      };
    }
    case "antigravity-cli": {
      return {
        bin,
        args: ["-p", SURVEY_PROMPT, "--mode=plan"],
        env
      };
    }
    case "opencode": {
      return {
        bin,
        args: ["run", "--agent", SURVEY_AGENT, SURVEY_PROMPT],
        env
      };
    }
  }
}
var SURVEY_MAX_ATTEMPTS = 3;
function surveyAttempts(file, sha) {
  try {
    const state = JSON.parse(readFileSync7(file, "utf8"));
    return state.sha === sha && typeof state.attempts === "number" ? state.attempts : 0;
  } catch {
    return 0;
  }
}
async function startCodebaseSurvey(repoDir, opts = {}) {
  try {
    const spawnFn = opts.spawn ?? realSpawn4;
    const resolveBin = opts.resolveBin ?? ((bin2) => binOnPath(bin2, { exts: [".exe"] }));
    const mcpServerPath = opts.mcpServerPath ?? join13(dirname8(fileURLToPath3(import.meta.url)), "mcp-server.js");
    const harness = opts.harness ?? "claude-code";
    const name = resolveAgentBin(harness, opts.claudeBin);
    if (!name) {
      log.info("survey", `${harness}: no headless survey for this agent, skipping the survey`);
      return false;
    }
    const bin = resolveBin(name);
    if (!bin) {
      log.info("survey", `${harness}: ${name} not found, skipping the survey`);
      return false;
    }
    if (harness === "opencode" && !(opts.opencodeDefinesAgent ?? opencodeCanDefineSurveyAgent)(bin)) {
      log.info("survey", `${harness}: ${bin} cannot define the survey agent, skipping the survey`);
      return false;
    }
    const plan = buildSurveyPlan(harness, bin, repoDir, {
      model: opts.model,
      budgetUsd: opts.budgetUsd,
      mcpServerPath
    });
    const { cfg, bankId } = resolveHostConfig(harness, repoDir);
    if (cfg.disabled) return false;
    const key = createHash4("sha256").update(JSON.stringify([cfg.apiUrl.replace(/\/+$/, ""), cfg.apiToken ?? "", bankId])).digest("hex");
    const leaseDir = opts.lease?.dir ?? join13(tmpdir3(), "hindsight-coding-agent", "surveys");
    const lease = acquireLease(leaseDir, key, opts.lease?.staleMs ?? LEASE_STALE_MS);
    if (!lease) return false;
    const attemptsFile = join13(
      leaseDir,
      `attempts-${createHash4("sha256").update(JSON.stringify([key, repoDir])).digest("hex")}.json`
    );
    const attempts = opts.sha ? surveyAttempts(attemptsFile, opts.sha) : 0;
    if (attempts >= SURVEY_MAX_ATTEMPTS) {
      log.info("survey", `${attempts} surveys already launched at ${opts.sha}, skipping`);
      releaseLease(lease);
      return false;
    }
    const spec = {
      lease,
      bin: plan.bin,
      args: plan.args,
      ...opts.lease?.heartbeatMs ? { heartbeatMs: opts.lease.heartbeatMs } : {}
    };
    const supervisorPath = opts.supervisorPath ?? join13(dirname8(fileURLToPath3(import.meta.url)), "survey-supervisor.js");
    return await new Promise((resolve4) => {
      try {
        const child = spawnFn(nodeBinary(), [supervisorPath], {
          cwd: repoDir,
          detached: true,
          stdio: "ignore",
          windowsHide: true,
          env: { ...plan.env, [SURVEY_SPEC_ENV]: JSON.stringify(spec) }
        });
        let spawned = false;
        child.on("error", (e) => {
          if (spawned) return;
          log.warn("survey", `survey supervisor failed to launch: ${describeError(e)}`);
          releaseLease(lease);
          resolve4(false);
        });
        child.once("spawn", () => {
          spawned = true;
          child.unref();
          if (opts.sha) {
            try {
              writeFileSync3(
                attemptsFile,
                JSON.stringify({ sha: opts.sha, attempts: attempts + 1 }),
                { mode: 384 }
              );
            } catch {
            }
          }
          resolve4(true);
        });
      } catch (e) {
        log.warn("survey", `survey supervisor failed to launch: ${describeError(e)}`);
        releaseLease(lease);
        resolve4(false);
      }
    });
  } catch {
  }
  return false;
}

// src/core/status.ts
var DEEPEN_DIFF_TARGET = 300;

// src/core/auto-update.ts
import { spawn as realSpawn5 } from "child_process";
import {
  existsSync as existsSync5,
  mkdirSync as mkdirSync5,
  readFileSync as readFileSync8,
  realpathSync as realpathSync2,
  unlinkSync as unlinkSync2,
  writeFileSync as writeFileSync4
} from "fs";
import { homedir as homedir5, tmpdir as tmpdir4 } from "os";
import { dirname as dirname9, join as join14 } from "path";
import { fileURLToPath as fileURLToPath4 } from "url";
var PACKAGE_NAME = "@vectorize-io/hindsight-coding-agents";
var RELEASE_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;
var CHECK_INTERVAL_MS = 24 * 60 * 60 * 1e3;
var NPM_VIEW_TIMEOUT_MS = 5e3;
var NPM_VIEW_HARD_DEADLINE_MS = NPM_VIEW_TIMEOUT_MS + 1e3;
function stateFile(runtimeDir) {
  return join14(runtimeDir, ".update-check.json");
}
function packageRoot() {
  return join14(dirname9(fileURLToPath4(import.meta.url)), "..");
}
function stagedRuntimeDir() {
  return join14(homedir5(), ".hindsight", "coding-agents");
}
function sameDir(a, b) {
  try {
    return realpathSync2(a) === realpathSync2(b);
  } catch {
    return a === b;
  }
}
function stagedVersion(pkgRoot) {
  try {
    const pkg = JSON.parse(readFileSync8(join14(pkgRoot, "package.json"), "utf8"));
    return typeof pkg.version === "string" ? pkg.version : "";
  } catch {
    return "";
  }
}
function isNewer(candidate, current2) {
  const parse2 = (v) => {
    const [core = "", ...rest] = v.trim().split("-");
    return {
      nums: core.split(".").map((n) => Number.parseInt(n, 10)),
      pre: rest.length > 0
    };
  };
  const a = parse2(candidate);
  const b = parse2(current2);
  if (a.nums.length !== 3 || b.nums.length !== 3) return false;
  if (a.nums.some(Number.isNaN) || b.nums.some(Number.isNaN)) return false;
  for (let i = 0; i < 3; i++) {
    if (a.nums[i] !== b.nums[i]) return a.nums[i] > b.nums[i];
  }
  return b.pre && !a.pre;
}
function dueForCheck(file, now) {
  try {
    const state = JSON.parse(readFileSync8(file, "utf8"));
    return typeof state.lastCheck !== "number" || now - state.lastCheck >= CHECK_INTERVAL_MS;
  } catch {
    return true;
  }
}
var ORIGIN_FILE = ".install-origin.json";
function selfUpdatable(runtimeDir) {
  try {
    const origin = JSON.parse(readFileSync8(join14(runtimeDir, ORIGIN_FILE), "utf8"));
    if (typeof origin.source !== "string" || !origin.source) return false;
    return origin.source.split(/[\\/]/).includes("_npx");
  } catch {
    return false;
  }
}
var LOCK_STALE_MS = 10 * 60 * 1e3;
function lockFile() {
  return join14(tmpdir4(), "hindsight-coding-agent", "auto-update.lock");
}
function acquireUpdateLock(file, now) {
  try {
    const held = JSON.parse(readFileSync8(file, "utf8"));
    if (held.ts && now - held.ts < LOCK_STALE_MS) {
      let holderAlive = false;
      if (held.pid) {
        try {
          process.kill(held.pid, 0);
          holderAlive = true;
        } catch {
        }
      }
      if (holderAlive) return false;
    }
  } catch {
  }
  try {
    mkdirSync5(dirname9(file), { recursive: true });
    writeFileSync4(file, JSON.stringify({ pid: process.pid, ts: now }));
    return true;
  } catch {
    return false;
  }
}
function holdLockFor(file, pid, now) {
  try {
    if (pid === void 0) return releaseUpdateLock(file);
    writeFileSync4(file, JSON.stringify({ pid, ts: now }));
  } catch {
  }
}
function releaseUpdateLock(file) {
  try {
    unlinkSync2(file);
  } catch {
  }
}
function stampCheck(file, now, latest) {
  try {
    writeFileSync4(file, JSON.stringify({ lastCheck: now, latest }));
  } catch {
  }
}
function spawnNpm(spawnImpl, bin, args, opts) {
  return process.platform === "win32" ? spawnImpl([bin, ...args].join(" "), { ...opts, shell: true }) : spawnImpl(bin, args, opts);
}
async function npmViewVersion(pkg, spawnImpl = realSpawn5) {
  return new Promise((resolve4) => {
    let out = "";
    let settled = false;
    let deadline;
    const done = (v, reason) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      if (reason) log.info("auto-update", `version check failed: ${reason}`);
      resolve4(v);
    };
    try {
      const child = spawnNpm(spawnImpl, "npm", ["view", pkg, "version", "--json"], {
        timeout: NPM_VIEW_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true
      });
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (d) => {
        out += d;
      });
      child.stdout?.on("error", (e) => done("", describeError(e)));
      child.on("error", (e) => done("", describeError(e)));
      child.on("close", (code, signal) => {
        if (code !== 0) return done("", `npm view exited ${code ?? signal}`);
        try {
          const parsed = JSON.parse(out.trim());
          const v = Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : parsed;
          if (typeof v !== "string")
            return done("", `unparsable npm output: ${out.trim().slice(0, 80)}`);
          if (!RELEASE_RE.test(v)) return done("", `not a release: ${v.slice(0, 40)}`);
          done(v);
        } catch {
          done("", `unparsable npm output: ${out.trim().slice(0, 80)}`);
        }
      });
      deadline = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
        }
        done("", "npm view never exited \u2014 hard deadline");
      }, NPM_VIEW_HARD_DEADLINE_MS);
    } catch (e) {
      done("", describeError(e));
    }
  });
}
async function maybeAutoUpdate(cfg, opts = {}) {
  try {
    if (!cfg.autoUpdate) return "";
    if (process.env.HINDSIGHT_DISABLE_HOOKS) return "";
    const pkgRoot = opts.pkgRoot ?? packageRoot();
    const runtime = opts.runtimeDir ?? stagedRuntimeDir();
    if (!existsSync5(runtime)) return "";
    if (!sameDir(pkgRoot, runtime)) return "";
    const now = opts.now ?? Date.now();
    const file = stateFile(runtime);
    if (!dueForCheck(file, now)) return "";
    const current2 = stagedVersion(pkgRoot);
    if (!current2) return "";
    if (!(opts.selfUpdatable ?? selfUpdatable)(runtime)) {
      log.info("auto-update", "runtime is managed outside npx \u2014 leaving its version alone");
      stampCheck(file, now, "");
      return "";
    }
    const binOk = opts.binOnPath ?? binOnPath;
    if (!binOk("npx") || !binOk("npm")) {
      log.info("auto-update", "npx/npm is not on PATH \u2014 skipping the update check");
      stampCheck(file, now, "");
      return "";
    }
    const lock = opts.lockFile ?? lockFile();
    if (!acquireUpdateLock(lock, now)) return "";
    try {
      const latest = await (opts.npmView ?? npmViewVersion)(PACKAGE_NAME);
      stampCheck(file, now, latest);
      if (!latest || !isNewer(latest, current2)) {
        releaseUpdateLock(lock);
        return "";
      }
      log.info("auto-update", `updating the Hindsight runtime ${current2} -> ${latest}`);
      const child = spawnNpm(
        opts.spawn ?? realSpawn5,
        "npx",
        ["-y", `${PACKAGE_NAME}@${latest}`, "update"],
        {
          detached: true,
          stdio: "ignore",
          windowsHide: true
        }
      );
      child.on("error", (e) => {
        log.warn("auto-update", `update spawn failed: ${e.message}`);
        releaseUpdateLock(lock);
      });
      child.unref();
      holdLockFor(lock, child.pid, now);
      return latest;
    } catch (e) {
      releaseUpdateLock(lock);
      throw e;
    }
  } catch {
    return "";
  }
}

// src/core/skill-sync.ts
import { cpSync, existsSync as existsSync7, readdirSync as readdirSync3, readFileSync as readFileSync9, renameSync as renameSync4, rmSync as rmSync3 } from "fs";
import { homedir as homedir6 } from "os";
import { basename as basename3, dirname as dirname10, join as join16 } from "path";
import { fileURLToPath as fileURLToPath5 } from "url";

// src/core/skill-dirs.ts
import { existsSync as existsSync6 } from "fs";
import { join as join15 } from "path";
var SKILL_NAMES = ["hindsight-coding-agent", "hindsight-coding-agent-setup"];
var SKILL_DIRS = {
  "claude-code": [".claude", "skills"],
  // Codex and dsh share the agentskills-standard root; uninstalling either removes the one copy.
  codex: [".agents", "skills"],
  dsh: [".agents", "skills"],
  "antigravity-cli": [".gemini", "config", "skills"],
  "cursor-cli": [".cursor", "skills"],
  "copilot-cli": [".copilot", "skills"],
  "grok-build": [".grok", "skills"],
  "cline-cli": [".cline", "data", "settings", "skills"],
  "qwen-code": [".qwen", "skills"],
  // Qwen's user-level skills root (Storage.getUserSkillsDirs)
  // Kimi Code's user-level skills root, alongside its config.toml and mcp.json.
  "kimi-code": [".kimi-code", "skills"],
  "factory-droid": [".factory", "skills"],
  // Droid's user-level skills root
  // ZCode scans TWO user roots by default (its resolveDefaultSkillRoots): `~/.zcode/skills` and the
  // shared agentskills `~/.agents/skills`. Write its OWN, for the same reason the pi family does —
  // skill removal is by fixed directory name, so installing into the shared root would make
  // `uninstall zcode` take Codex's and dsh's copy with it.
  zcode: [".zcode", "skills"],
  // TraeCode's user-level skills root, resolved per edition by traecodeDotDir below — like ZCode's
  // its own, never the shared agentskills root other hosts install into.
  traecode: [".trae-cn", "skills"],
  // The pi family reads the shared ~/.agents/skills too, but writes its OWN root: skill removal is
  // by fixed directory name, so installing to the shared one would make `uninstall pi` take Codex's
  // and dsh's copy with it.
  pi: [".pi", "agent", "skills"],
  "prime-agent": [".prime", "agent", "skills"],
  // WorkBuddy's own user-level skills root (the @genie/agent-cli engine reads ~/.workbuddy).
  workbuddy: [".workbuddy", "skills"],
  // CodeBuddy Code reads that SAME engine's default root, ~/.codebuddy — WorkBuddy only overrides
  // its home folder (product config `dataLayout.configDir.userDirName`), so the two differ by config.
  codebuddy: [".codebuddy", "skills"]
};
var TRAE_DOT_DIRS = [".trae-cn", ".trae"];
var traecodeDotDirName = (home, exists = existsSync6) => {
  for (const dir of TRAE_DOT_DIRS) {
    if (exists(join15(home, dir))) return dir;
  }
  return ".trae-cn";
};
var resolveSkillDirs = (harness, home) => {
  const parts = SKILL_DIRS[harness];
  if (harness === "traecode" && parts) {
    return [traecodeDotDirName(home), ...parts.slice(1)];
  }
  return parts;
};

// src/core/skill-sync.ts
function packagedSkillDir() {
  const here = dirname10(fileURLToPath5(import.meta.url));
  const dist = join16(here, "..", "skill");
  return existsSync7(join16(dist, SKILL_NAMES[0], "SKILL.md")) ? dist : join16(here, "..", "..", "skill");
}
function clearLeftovers(dst) {
  for (const { path, kind } of leftoversOf(dst)) {
    if (kind === "old" && !existsSync7(dst)) renameSync4(path, dst);
    else rmSync3(path, { recursive: true, force: true });
  }
}
function leftoversOf(dst) {
  const dir = dirname10(dst);
  let entries;
  try {
    entries = readdirSync3(dir);
  } catch {
    return [];
  }
  const escaped = basename3(dst).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const ours = new RegExp(`^${escaped}\\.(tmp|old)-\\d+$`);
  return entries.flatMap((entry) => {
    const m = ours.exec(entry);
    return m ? [{ path: join16(dir, entry), kind: m[1] }] : [];
  });
}
function replaceSkillDir(src, dst) {
  clearLeftovers(dst);
  const tmp = `${dst}.tmp-${process.pid}`;
  const old = `${dst}.old-${process.pid}`;
  try {
    cpSync(src, tmp, { recursive: true });
    if (existsSync7(dst)) renameSync4(dst, old);
    renameSync4(tmp, dst);
  } catch (e) {
    rmSync3(tmp, { recursive: true, force: true });
    if (!existsSync7(dst) && existsSync7(old)) renameSync4(old, dst);
    throw e;
  }
  rmSync3(old, { recursive: true, force: true });
}
function syncCompanionSkill(harness, opts = {}) {
  try {
    const parts = resolveSkillDirs(harness, opts.home ?? homedir6());
    if (!parts) return;
    const src = opts.srcDir ?? packagedSkillDir();
    const base = join16(opts.home ?? homedir6(), ...parts);
    for (const name of SKILL_NAMES) clearLeftovers(join16(base, name));
    if (!existsSync7(join16(base, SKILL_NAMES[0], "SKILL.md")) && !opts.install) return;
    for (const name of SKILL_NAMES) {
      const srcMd = join16(src, name, "SKILL.md");
      if (!existsSync7(srcMd)) continue;
      const dstMd = join16(base, name, "SKILL.md");
      if (!existsSync7(dstMd) || readFileSync9(srcMd, "utf8") !== readFileSync9(dstMd, "utf8")) {
        replaceSkillDir(join16(src, name), join16(base, name));
      }
    }
  } catch {
  }
}

// src/core/legacy.ts
import { existsSync as existsSync8, readFileSync as readFileSync10 } from "fs";
import { homedir as homedir7 } from "os";
import { join as join17, relative, isAbsolute as isAbsolute3 } from "path";
var LEGACY_CLAUDE_PLUGIN = "hindsight-memory";
function detectLegacyClaudePlugin(cwd, claudeDir = join17(homedir7(), ".claude")) {
  const registry = readJson(join17(claudeDir, "plugins", "installed_plugins.json"));
  const plugins = registry?.plugins;
  if (!plugins || typeof plugins !== "object") return void 0;
  const enabledMaps = [
    join17(cwd, ".claude", "settings.local.json"),
    join17(cwd, ".claude", "settings.json"),
    join17(claudeDir, "settings.json")
  ].map((path) => readJson(path)?.enabledPlugins);
  for (const [key, raw] of Object.entries(plugins)) {
    if (key.split("@")[0] !== LEGACY_CLAUDE_PLUGIN) continue;
    const setting = enabledMaps.find((m) => m && typeof m[key] === "boolean")?.[key];
    if (setting === false) continue;
    const installs = Array.isArray(raw) ? raw : [raw];
    const active = installs.some((i) => {
      if (!i || typeof i !== "object") return false;
      if (typeof i.projectPath !== "string") return true;
      const rel = relative(i.projectPath, cwd);
      return rel === "" || !rel.startsWith("..") && !isAbsolute3(rel);
    });
    if (active) return key;
  }
  return void 0;
}
function readJson(path) {
  try {
    const parsed = JSON.parse(readFileSync10(path, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function legacyClaudePluginWarning(key) {
  return `\u26A0\uFE0F The old Hindsight Claude Code plugin (${key}) is still installed \u2014 it runs alongside this one, so memory is recalled and retained twice.
  \u21B3 remove it: claude plugin uninstall ${key}`;
}

// src/core/session-start.ts
function buildSeedBanner(bankId, cold = true, gitNote, color = false) {
  const headline = cold ? `${brandWord(color)} is learning this repo \u2014 ingesting its decisions, conventions and history` : `${brandWord(color)} is tracking the decisions, conventions and history of this repo`;
  const details = `  \u21B3 memory bank \u201C${bankId}\u201D` + (gitNote ? ` \xB7 ${gitNote}` : "");
  return `${headline}
${details}`;
}
function buildUnreachableBanner(bankId, apiUrl, color = false) {
  let host = apiUrl;
  try {
    host = new URL(apiUrl).host;
  } catch {
  }
  return `${brandWord(color)} can't reach ${host} \u2014 running without memory until it answers
  \u21B3 memory bank \u201C${bankId}\u201D`;
}
async function gitSyncNote(args) {
  const { client, cwd, gitIds, mode, cold } = args;
  if (mode === "none" || cold) return void 0;
  const head = gitHeadSha(cwd);
  if (!head) return void 0;
  const gitlogCurrent = await gitLogIsCurrent(client, cwd, head).catch(() => void 0);
  if (gitlogCurrent === void 0) return void 0;
  if (mode === "message") return gitlogCurrent ? "git in sync" : "catching up on new commits";
  const deepened = [...gitIds].filter((id) => id.startsWith("git:")).length;
  let target = DEEPEN_DIFF_TARGET;
  try {
    const { execFileSync: execFileSync6 } = await import("child_process");
    const n = Number(
      execFileSync6("git", ["-C", cwd, "rev-list", "--count", "HEAD"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
        // do not corrupt the host banner on a late git failure
      }).trim()
    );
    if (n > 0) target = Math.min(DEEPEN_DIFF_TARGET, n);
  } catch {
  }
  return gitlogCurrent && deepened >= target ? "git in sync" : `syncing git history (${Math.min(deepened, target)}/${target})`;
}
async function buildSessionStartContext(args) {
  const { cwd, bankId, cfg, client, stateDir } = args;
  const t0 = Date.now();
  let cold;
  let gitDocIds;
  let bankEmpty = false;
  let deepening = false;
  let noAnswer = false;
  const harness = args.harness ?? "claude-code";
  const hasGit = args.hasGit ?? hasGitHistory;
  const startSeed = args.startSeed ?? startBackgroundSeed;
  const startSurvey = args.startSurvey ?? startCodebaseSurvey;
  const resolveHeadSha = args.headSha ?? gitHeadSha;
  const countCommitsSince = args.commitsSince ?? commitsSince;
  const retainStamp = () => buildRetainStamp(cfg, { directory: cwd, sessionRoot: args.sessionRoot, harness, bankId });
  const SURVEY_BASELINE_TAG = "source:survey-baseline";
  const SURVEY_BASELINE_PREFIX = "survey-baseline:";
  const recordSurveyBaseline = (sha) => {
    if (!client.retain) return;
    try {
      const stamp = retainStamp();
      const content = `\u{1F6F0}\uFE0F Hindsight is researching this codebase \u2014 survey started at commit ${sha.slice(0, 12)}. (Internal marker: no memories are extracted from this document.)`;
      const tags = [.../* @__PURE__ */ new Set([...stamp.tags, SURVEY_BASELINE_TAG])];
      const retained = client.retain(
        content,
        "hindsight codebase-survey baseline",
        `${SURVEY_BASELINE_PREFIX}${sha}`,
        tags,
        "survey",
        // `retain` only sets metadata when it is truthy, so an empty stamp sends none.
        { metadata: Object.keys(stamp.metadata).length ? stamp.metadata : void 0 }
      );
      void Promise.resolve(retained).catch(() => {
      });
    } catch {
    }
  };
  let systemMessage;
  if (cfg.autoSeed !== false) {
    if (hasGit(cwd)) {
      {
        let docIds;
        try {
          docIds = await client.listDocumentIds("source:git", "all_strict", cfg.injectTimeoutMs);
        } catch (e) {
          docIds = void 0;
          noAnswer = isNoAnswerError(e);
        }
        let baselines;
        if (docIds?.size === 0) {
          baselines = await client.listDocumentIds(SURVEY_BASELINE_TAG, "all_strict").catch(() => void 0);
        }
        cold = docIds !== void 0 ? docIds.size === 0 && !baselines?.size : void 0;
        gitDocIds = docIds;
        if (cold === true && client.hasDocuments) {
          bankEmpty = await client.hasDocuments().then(
            (has) => !has,
            () => false
          );
        }
        if (docIds !== void 0) {
          startSeed(cwd, { limit: cfg.seedLimit, harness });
          deepening = true;
          if (cold) {
            if (cfg.codebaseSurvey !== false) {
              const sha = resolveHeadSha(cwd);
              const started = await startSurvey(cwd, {
                harness,
                model: cfg.surveyModel,
                budgetUsd: cfg.surveyBudgetUsd,
                sha: sha ?? void 0
              });
              if (started && sha) recordSurveyBaseline(sha);
            }
            diag(harness, "seed_started", { bank: bankId });
          } else if (cfg.codebaseSurvey !== false && cfg.surveyRefreshCommits > 0) {
            const sha = resolveHeadSha(cwd);
            if (sha) {
              const markers = baselines ?? await client.listDocumentIds(SURVEY_BASELINE_TAG, "all_strict").catch(() => /* @__PURE__ */ new Set());
              const counts = [];
              for (const id of markers) {
                if (!id.startsWith(SURVEY_BASELINE_PREFIX)) continue;
                const n = countCommitsSince(cwd, id.slice(SURVEY_BASELINE_PREFIX.length));
                if (n !== null) counts.push(n);
              }
              const sinceLast = counts.length ? Math.min(...counts) : null;
              const uploads = await client.listDocumentIds("source:upload", "all_strict").catch(() => /* @__PURE__ */ new Set());
              const findingsAbsent = counts.length > 0 && !SURVEY_DOC_IDS.some((id) => uploads.has(id));
              if (sinceLast !== null && sinceLast >= cfg.surveyRefreshCommits || findingsAbsent) {
                const started = await startSurvey(cwd, {
                  harness,
                  model: cfg.surveyModel,
                  budgetUsd: cfg.surveyBudgetUsd,
                  sha
                });
                if (started) {
                  recordSurveyBaseline(sha);
                  diag(harness, "survey_refresh", {
                    bank: bankId,
                    commits: sinceLast,
                    retry: findingsAbsent
                  });
                }
              } else if (sinceLast === null) {
                recordSurveyBaseline(sha);
              }
            }
          }
        }
      }
    }
  }
  if (!deepening && !noAnswer) {
    const configured = await client.configureBankSettings?.({
      manage: cfg.manageBankConfig,
      extractionMode: cfg.retainExtractionMode,
      defaults: cfg.defaultBankConfig
    }).then(
      () => true,
      (e) => {
        noAnswer = isNoAnswerError(e);
        return false;
      }
    );
    if (configured && cfg.autoSeed !== false) {
      await client.seedPages?.(buildPageTrigger(cfg), cfg.pages, cfg.customPages).catch(() => {
      });
    }
  }
  let pages = [];
  if (!noAnswer) {
    try {
      pages = parsePageList(await client.listPages({ timeoutMs: cfg.injectTimeoutMs }));
    } catch (e) {
      noAnswer = isNoAnswerError(e);
      if (client.pagesSupported === false) {
        diag(harness, "pages_unavailable", { bank: bankId });
      }
    }
  }
  let additionalContext = buildPagesPreamble(pages, toolGuideOpts(cfg));
  if (!noAnswer && client.getPage && client.getMentalModel) {
    const pinned = await loadSessionContext(
      { getPage: client.getPage.bind(client), getMentalModel: client.getMentalModel.bind(client) },
      cfg.sessionContext,
      harness
    );
    if (pinned) additionalContext += `

${pinned}`;
  }
  const deferInitialReflect = bankEmpty;
  let gitNote;
  if (gitDocIds) {
    gitNote = await gitSyncNote({
      client,
      cwd,
      gitIds: gitDocIds,
      mode: cfg.gitIngest,
      cold: cold === true
    }).catch(() => void 0);
  }
  systemMessage = noAnswer ? buildUnreachableBanner(bankId, cfg.apiUrl, args.color === true) : buildSeedBanner(bankId, cold === true, gitNote, args.color === true);
  const detectLegacy = args.detectLegacyPlugin ?? (harness === "claude-code" ? detectLegacyClaudePlugin : void 0);
  const legacyPlugin = detectLegacy?.(cwd);
  if (legacyPlugin) {
    systemMessage += `
${legacyClaudePluginWarning(legacyPlugin)}`;
    diag(harness, "legacy_plugin_active", { plugin: legacyPlugin });
  }
  diag(harness, "session_start", {
    bank: bankId,
    cold,
    pages: pages.length,
    noAnswer,
    ms: Date.now() - t0
  });
  return { systemMessage, additionalContext, deferInitialReflect };
}
var COMPACTION_EVENTS = /* @__PURE__ */ new Set(["PostCompact", "preCompact"]);
async function runSessionStartHook(spec, makeClient = (o) => new HindsightClient(o)) {
  if (process.env.HINDSIGHT_DISABLE_HOOKS) return;
  try {
    const ev = readHookEvent(spec.harness);
    if (!ev) return;
    if (spec.accept && !spec.accept(ev)) return;
    const { harness } = spec;
    const { cwd: rawCwd, sessionId } = spec.parse(ev);
    const cwd = rawCwd || process.cwd();
    const compactionEvent = COMPACTION_EVENTS.has(ev.hook_event_name);
    if ((compactionEvent || ev.source === "compact") && sessionId) {
      resetSessionCache(sessionCacheFile(harness, sessionId));
      diag(harness, "session_compacted", { session: sessionId });
    }
    if (compactionEvent) return;
    let cfg = loadConfig({ harness });
    setLogLevel(cfg.logLevel);
    syncCompanionSkill(harness);
    if (cfg.disabled) return;
    void maybeAutoUpdate(cfg);
    const sessionRoot = sessionRootDir(harness, sessionId, cwd);
    const derived = deriveBankIdOrSkip(cfg, cwd, harness, sessionRoot);
    if (derived === null) return;
    const resolved2 = applyBankConfig(cfg, derived, cwd);
    cfg = resolved2.cfg;
    const bankId = resolved2.bankId;
    if (cfg.disabled) return;
    const mcpHint = spec.ensureMcpRegistration?.(cwd);
    await ensureDaemon(cfg, harness, { waitMs: DAEMON_WAIT_SESSION_START_MS });
    const client = makeClient({
      apiUrl: cfg.apiUrl,
      apiToken: cfg.apiToken,
      headers: cfg.apiHeaders,
      bank: bankId,
      // The repository the pages are scoped to, by the rule deepen.ts and the long-lived hosts use:
      // only a bank that is this repo's own, not one mapPathToBank or a `banks.<id>.bank` rename
      // points at (#4490). Named from the session root, as the bank id is. This client seeds the
      // pages whenever deepen does not run (#6932); without a project it wrote the shared-bank
      // scope sentence, deepen wrote this repo's back, and every flip re-queued a refresh of every
      // page (#7051).
      project: resolved2.bankId === derived ? bankProjectName(cfg, cwd, sessionRoot) : void 0,
      maxParallelRetains: cfg.maxParallelRetains,
      observationScopes: cfg.observationScopes,
      // Seeds the pages itself when deepen does not run (no git history, gitIngest "none"), so
      // without it a bank's own `pageScope` never reached those pages (#6526).
      pageScope: cfg.pageScope
    });
    const out = await buildSessionStartContext({
      cwd,
      sessionRoot,
      bankId,
      cfg,
      client,
      harness,
      color: spec.color
    });
    if (mcpHint)
      out.systemMessage = out.systemMessage ? `${out.systemMessage}
${mcpHint}` : mcpHint;
    if (out.deferInitialReflect && sessionId) {
      writeSessionCache(sessionCacheFile(harness, sessionId), { deferInitialReflect: true });
    }
    if (spec.deferContextToToolHook && out.additionalContext && sessionId) {
      stashPendingContext(harness, sessionId, out.additionalContext);
      out.additionalContext = void 0;
    }
    const payload = spec.emit(out);
    if (out.systemMessage || out.additionalContext) {
      process.stdout.write(JSON.stringify(payload));
    }
  } catch {
  }
}

// src/core/traecode-mcp.ts
import { execFileSync as execFileSync5 } from "child_process";
import { existsSync as existsSync9, mkdirSync as mkdirSync6, readFileSync as readFileSync11, readdirSync as readdirSync4, rmSync as rmSync4, writeFileSync as writeFileSync5 } from "fs";
import { homedir as homedir8 } from "os";
import { dirname as dirname11, isAbsolute as isAbsolute4, join as join18 } from "path";
import { fileURLToPath as fileURLToPath6 } from "url";
var MCP_FILE_REL = join18(".trae", "mcp.json");
function bundledDistDir() {
  const here = dirname11(fileURLToPath6(import.meta.url));
  return existsSync9(join18(here, "mcp-server.js")) ? here : join18(here, "..", "..", "dist");
}
function canon(value) {
  if (Array.isArray(value)) return `[${value.map(canon).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(
      ([a], [b]) => a < b ? -1 : a > b ? 1 : 0
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canon(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
var WORKSPACE_MCP_KEY = "trae.mcp.enableWorkspaceMcp";
var HINT_MIN_INTERVAL_MS = 24 * 60 * 60 * 1e3;
function traecodeUserDataDir(home) {
  const root = process.platform === "darwin" ? join18(home, "Library", "Application Support") : process.platform === "win32" ? process.env.APPDATA ?? join18(home, "AppData", "Roaming") : process.env.XDG_CONFIG_HOME ?? join18(home, ".config");
  for (const brand of ["Trae CN", "Trae"]) {
    const dir = join18(root, brand);
    if (existsSync9(dir)) return dir;
  }
  return join18(root, "Trae CN");
}
var traecodeUserSettingsPath = (home) => join18(traecodeUserDataDir(home), "User", "settings.json");
var gateStateFileFor = (dist) => join18(dirname11(dist), ".workspace-mcp.json");
function gateStateFile() {
  return gateStateFileFor(bundledDistDir());
}
function readGateState(opts = {}) {
  try {
    return JSON.parse(readFileSync11(opts.stateFile ?? gateStateFile(), "utf8"));
  } catch {
    return {};
  }
}
function workspaceMcpGateState(settingsPath) {
  let raw;
  try {
    raw = readFileSync11(settingsPath, "utf8");
  } catch {
    return "unknown";
  }
  try {
    const doc = JSON.parse(raw);
    return doc[WORKSPACE_MCP_KEY] === true ? "on" : "off";
  } catch {
    const hit = raw.match(new RegExp(`"${WORKSPACE_MCP_KEY}"\\s*:\\s*(true|false)`));
    return hit ? hit[1] === "true" ? "on" : "off" : "unknown";
  }
}
function workspaceMcpHint(opts = {}) {
  try {
    const settingsPath = traecodeUserSettingsPath(opts.home ?? homedir8());
    if (workspaceMcpGateState(settingsPath) === "on") return void 0;
    const now = opts.now ?? Date.now();
    const state = readGateState(opts);
    if (state.workspaceMcpEnabled) return void 0;
    if (typeof state.lastHint === "number" && now - state.lastHint < HINT_MIN_INTERVAL_MS) {
      return void 0;
    }
    writeFileSync5(
      opts.stateFile ?? gateStateFile(),
      JSON.stringify({ ...state, lastHint: now }, null, 2) + "\n"
    );
    return 'Hindsight MCP tools are hidden: TraeCode does not read per-repo MCP configs until workspace MCP is enabled. Turn it on once in Trae settings (search "enableWorkspaceMcp") or re-run `hindsight-coding-agents install traecode` \u2014 then reload this window.';
  } catch {
    return void 0;
  }
}
function gitignoreCovers(lines) {
  return lines.some((l) => {
    const t = l.trim();
    return t.includes(".trae");
  });
}
function ensureGitignored(repo) {
  const gitignore = join18(repo, ".gitignore");
  if (!existsSync9(gitignore)) return;
  const current2 = readFileSync11(gitignore, "utf8");
  if (gitignoreCovers(current2.split("\n"))) return;
  const addition = (current2.endsWith("\n") || current2 === "" ? "" : "\n") + "# hindsight MCP registration (machine-specific)\n.trae/mcp.json\n";
  writeFileSync5(gitignore, current2 + addition);
}
function ensureTraecodeWorkspaceMcp(cwd, opts = {}) {
  const named = { ...opts, mcpName: configuredMcpServerName() };
  registerTraecodeWorkspaceMcp(cwd, named);
  const seeded = ensureWorkspaceMcpEnabled(cwd, named);
  return workspaceMcpHint(opts) ?? (seeded === "failed" ? workspaceEnableHint(opts) : void 0);
}
function registerTraecodeWorkspaceMcp(cwd, opts = {}) {
  const name = opts.mcpName ?? DEFAULT_MCP_SERVER_NAME;
  try {
    const home = opts.home ?? homedir8();
    if (!cwd || !isAbsolute4(cwd) || dirname11(cwd) === cwd || cwd === home) return "skipped";
    const dist = opts.dist ?? bundledDistDir();
    const script = join18(dist, "mcp-server.js");
    if (!existsSync9(script)) return "skipped";
    const file = join18(cwd, MCP_FILE_REL);
    let doc = {};
    let exists = false;
    try {
      doc = JSON.parse(readFileSync11(file, "utf8"));
      exists = true;
    } catch {
      if (existsSync9(file)) return "skipped";
    }
    const servers = doc.mcpServers && typeof doc.mcpServers === "object" && !Array.isArray(doc.mcpServers) ? doc.mcpServers : doc.mcpServers = {};
    const entry = {
      command: hookNode(),
      args: [script],
      env: { HINDSIGHT_MCP_HARNESS: "traecode", HINDSIGHT_MCP_PROJECT_CWD: cwd }
    };
    const stale = Object.keys(servers).filter((k) => k !== name && isOurMcpEntry(servers[k]));
    for (const k of stale) delete servers[k];
    const existing = servers[name];
    let merged;
    if (existing === void 0) {
      merged = entry;
    } else if (isOurMcpEntry(existing)) {
      const env = existing.env;
      merged = {
        ...existing,
        command: entry.command,
        args: entry.args,
        env: { ...env ?? {}, ...entry.env }
      };
    } else {
      diag("traecode", "workspace_mcp_foreign_entry", { cwd, file });
      return "skipped";
    }
    if (!stale.length && existing !== void 0 && canon(merged) === canon(existing))
      return "current";
    servers[name] = merged;
    mkdirSync6(dirname11(file), { recursive: true });
    writeFileSync5(file, JSON.stringify(doc, null, 2) + "\n");
    if (!exists) ensureGitignored(cwd);
    diag("traecode", "workspace_mcp_registered", { cwd, file });
    return "registered";
  } catch (e) {
    diag("traecode", "workspace_mcp_register_failed", {
      cwd,
      error: e instanceof Error ? e.message : String(e)
    });
    return "failed";
  }
}
var WORKSPACE_STORAGE_REL = join18("User", "workspaceStorage");
var ENABLED_KEY_PREFIX = "icubeAgentExtension.enabled.mcp.config.ws0.";
var SQLITE_TIMEOUT_MS = 5e3;
var enabledKey = (name) => ENABLED_KEY_PREFIX + name;
var TRAECODE_WORKSPACE_ENABLED_KEY = enabledKey(DEFAULT_MCP_SERVER_NAME);
var traecodeWorkspaceStorageDir = (home) => join18(traecodeUserDataDir(home), WORKSPACE_STORAGE_REL);
function findWorkspaceStorageDir(storage, repo) {
  let entries;
  try {
    entries = readdirSync4(storage);
  } catch {
    return void 0;
  }
  for (const name of entries) {
    try {
      const doc = JSON.parse(readFileSync11(join18(storage, name, "workspace.json"), "utf8"));
      if (typeof doc.folder !== "string") continue;
      let folder;
      try {
        folder = fileURLToPath6(doc.folder);
      } catch {
        folder = doc.folder;
      }
      if (folder === repo) return join18(storage, name);
    } catch {
      continue;
    }
  }
  return void 0;
}
function ensureWorkspaceMcpEnabled(cwd, opts = {}) {
  const key = enabledKey(opts.mcpName ?? DEFAULT_MCP_SERVER_NAME);
  try {
    const home = opts.home ?? homedir8();
    if (!cwd || !isAbsolute4(cwd) || dirname11(cwd) === cwd || cwd === home) return "failed";
    const dir = findWorkspaceStorageDir(traecodeWorkspaceStorageDir(home), cwd);
    if (!dir) return "failed";
    const db = join18(dir, "state.vscdb");
    if (!existsSync9(db)) return "failed";
    const sqlite = opts.sqlite ?? execFileSync5;
    const run = (sql) => sqlite("sqlite3", [db, ".timeout 3000", sql], {
      encoding: "utf8",
      timeout: SQLITE_TIMEOUT_MS,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    }).trim();
    if (run(`SELECT value FROM ItemTable WHERE key='${key}';`) === "true") {
      return "on";
    }
    run(`INSERT OR REPLACE INTO ItemTable (key, value) VALUES ('${key}', 'true');`);
    diag("traecode", "workspace_mcp_enabled_seeded", { cwd, db });
    return "seeded";
  } catch (e) {
    diag("traecode", "workspace_mcp_enabled_seed_failed", {
      cwd,
      error: e instanceof Error ? e.message : String(e)
    });
    return "failed";
  }
}
function workspaceEnableHint(opts = {}) {
  try {
    const now = opts.now ?? Date.now();
    const state = readGateState(opts);
    if (typeof state.lastEnableHint === "number" && now - state.lastEnableHint < HINT_MIN_INTERVAL_MS) {
      return void 0;
    }
    writeFileSync5(
      opts.stateFile ?? gateStateFile(),
      JSON.stringify({ ...state, lastEnableHint: now }, null, 2) + "\n"
    );
    return "Hindsight's MCP server stays disabled in this window: auto-enabling it failed here. Switch hindsight on for this workspace in Trae's MCP panel, then reload the window.";
  } catch {
    return void 0;
  }
}

// src/core/transcript-codex.ts
function stampOf(line) {
  return typeof line.timestamp === "string" && line.timestamp ? { timestamp: line.timestamp } : {};
}
function isSyntheticUserText(text) {
  const s = text.trimStart();
  return s.startsWith("# AGENTS.md instructions for ") || s.startsWith("<environment_context>");
}
var AGENTS_BLOCK_HEADER = /^# AGENTS\.md instructions(?: for [^\n]*)?\n/;
var STARTUP_TAG_BLOCK = /^<(recommended_plugins|environment_context)>(?:(?!<\1>)[\s\S])*<\/\1>$/;
function isStartupItem(text) {
  const s = text.trim();
  if (AGENTS_BLOCK_HEADER.test(s))
    return s.includes("<INSTRUCTIONS>") && s.includes("</INSTRUCTIONS>");
  return STARTUP_TAG_BLOCK.test(s);
}
function contentText(content) {
  return (Array.isArray(content) ? content : []).filter((c) => c && typeof c.text === "string").map((c) => c.text).join("\n");
}
var startupKinds = /* @__PURE__ */ new Set([
  "agents_md.instructions",
  "environments.instructions",
  "environments.environment_context",
  "plugins.recommendations",
  "plugins.usage_instructions"
]);
function fallbackUserText(payload) {
  const content = payload.content;
  const kinds = payload.internal_chat_message_metadata_passthrough?.content_item_kinds;
  if (Array.isArray(content) && Array.isArray(kinds) && kinds.length === content.length && kinds.every((kind) => typeof kind === "string" && kind.length > 0)) {
    return contentText(content.filter((_, index) => !startupKinds.has(kinds[index])));
  }
  const items = (Array.isArray(content) ? content : []).filter(
    (c) => !(c && typeof c.text === "string" && isStartupItem(stripInjectedMemory(c.text)))
  );
  const text = contentText(items);
  return isSyntheticUserText(stripInjectedMemory(text)) ? "" : text;
}
function isUserMessageEvent(line) {
  return line.type === "event_msg" && line.payload?.type === "item_completed" && line.payload.item?.type === "UserMessage";
}
var TOOL_ITEM_TYPES = /* @__PURE__ */ new Set(["McpToolCall", "CommandExecution"]);
function isToolItemEvent(line) {
  return line.type === "event_msg" && line.payload?.type === "item_completed" && TOOL_ITEM_TYPES.has(line.payload.item?.type ?? "");
}
function parseArgs(raw) {
  if (typeof raw !== "string") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return void 0;
  }
}
var SHELL_RE = /(?:^|\/)(?:sh|bash|zsh|dash|ksh|fish)$/;
function commandText(command) {
  if (typeof command === "string") return command;
  if (!Array.isArray(command) || !command.every((c) => typeof c === "string")) return "";
  const argv = command;
  if (argv.length === 3 && SHELL_RE.test(argv[0]) && /^-[a-z]*c$/.test(argv[1])) return argv[2];
  return argv.join(" ");
}
function toolItemTurn(item) {
  const undelivered = item.status === "failed" || item.status === "declined";
  if (item.type === "McpToolCall") {
    if (typeof item.tool !== "string" || !item.tool) return void 0;
    const name = typeof item.server === "string" && item.server ? `mcp__${item.server}__${item.tool}` : item.tool;
    return toolTurn(name, parseArgs(item.arguments), undelivered);
  }
  const command = commandText(item.command).trim();
  return command ? toolTurn("exec_command", { command }, undelivered) : void 0;
}
function readCodexTranscript(path) {
  const turns = [];
  let userFromEvents = false;
  let actionsFromEvents = false;
  const push = (role, raw, stamp = {}, unless) => {
    const text = stripInjectedMemory(raw).trim();
    if (text) turns.push({ role, content: text, ...stamp, ...unless ? { unless } : {} });
  };
  for (const rawLine of readJsonl(path)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let line;
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null) continue;
      line = parsed;
    } catch {
      continue;
    }
    if (isUserMessageEvent(line)) {
      userFromEvents = true;
      push("user", contentText(line.payload?.item?.content), stampOf(line));
      continue;
    }
    if (isToolItemEvent(line)) {
      actionsFromEvents = true;
      const turn = toolItemTurn(line.payload?.item ?? {});
      if (turn) turns.push({ ...turn, ...stampOf(line) });
      continue;
    }
    if (line.type !== "response_item") continue;
    const p = line.payload;
    if (!p || typeof p !== "object") continue;
    if (p.type === "message") {
      if (p.role === "assistant") {
        if (p.channel === "analysis" || p.channel === "reasoning" || p.phase === "analysis" || p.phase === "reasoning")
          continue;
        push("assistant", contentText(p.content), stampOf(line));
      } else if (p.role === "user") {
        push("user", fallbackUserText(p), stampOf(line), "userEvents");
      }
    } else if ((p.type === "function_call" || p.type === "custom_tool_call") && typeof p.name === "string") {
      const rawInput = p.type === "function_call" ? p.arguments : p.input;
      let input;
      try {
        input = JSON.parse(rawInput || "");
      } catch {
        input = void 0;
      }
      const cmd = p.name === "exec_command" ? input?.cmd : void 0;
      if (typeof cmd === "string") input = { ...input, command: cmd };
      const unless = p.type === "custom_tool_call" && p.name === "exec" ? "actionEvents" : void 0;
      turns.push({
        ...toolTurn(p.name, input),
        ...stampOf(line),
        ...unless ? { unless } : {}
      });
    }
  }
  return turns.filter(
    (t) => !(t.unless === "userEvents" && userFromEvents) && !(t.unless === "actionEvents" && actionsFromEvents)
  ).map(({ unless: _unless, ...turn }) => turn);
}
function codexOriginator(path) {
  try {
    for (const line of readJsonl(path)) {
      const rec = JSON.parse(line);
      const originator = rec.type === "session_meta" ? rec.payload?.originator : void 0;
      return typeof originator === "string" ? originator : void 0;
    }
  } catch {
  }
  return void 0;
}

// src/core/transcript-cursor.ts
function withTimestamp(turn, timestamp) {
  return timestamp ? { ...turn, timestamp } : turn;
}
function textFrom(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
}
function readCursorTranscript(path) {
  const turns = [];
  for (const rawLine of readJsonl(path)) {
    let parsed;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const line = parsed;
    const role = line.message?.role ?? line.role ?? (line.type === "user" || line.type === "assistant" ? line.type : void 0);
    const content = line.message?.content ?? line.content;
    if (role === "user" || role === "assistant") {
      const text = stripInjectedMemory(textFrom(content)).trim();
      if (text) turns.push(withTimestamp({ role, content: text }, line.timestamp));
      if (role === "assistant" && Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === "tool_use" && typeof block.name === "string") {
            turns.push(withTimestamp(toolTurn(block.name, block.input), line.timestamp));
          }
        }
      }
    } else if (line.type === "tool_call" && typeof line.name === "string") {
      turns.push(withTimestamp(toolTurn(line.name, line.args), line.timestamp));
    }
  }
  return turns;
}

// src/core/transcript-antigravity.ts
function unwrapUserRequest(text) {
  const request = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(text);
  return request ? request[1] : text.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/g, "");
}
function readAntigravityTranscript(path) {
  if (!path) return [];
  const turns = [];
  for (const line of readJsonl(path)) {
    try {
      const event = JSON.parse(line);
      const role = event.role ?? event.message?.role ?? event.type;
      const normalizedRole = role === "user" || role === "USER_INPUT" ? "user" : role === "assistant" || role === "model" || role === "PLANNER_RESPONSE" ? "assistant" : void 0;
      const content = event.content ?? event.text ?? event.message?.content ?? event.message?.text;
      const text = typeof content === "string" ? stripInjectedMemory(content) : "";
      const clean = (normalizedRole === "user" ? unwrapUserRequest(text) : text).trim();
      if (normalizedRole && clean) {
        turns.push({
          role: normalizedRole,
          content: clean,
          ...event.timestamp ? { timestamp: event.timestamp } : {}
        });
      }
    } catch {
    }
  }
  return turns;
}
function readAntigravityPromptTurn(path) {
  if (!path) return void 0;
  let latest;
  let index = -1;
  for (const line of readJsonl(path)) {
    index++;
    try {
      const event = JSON.parse(line);
      const role = event.role ?? event.message?.role ?? event.type;
      if (role !== "user" && role !== "USER_INPUT") continue;
      const content = event.content ?? event.text ?? event.message?.content ?? event.message?.text;
      const text = typeof content === "string" ? stripInjectedMemory(content) : "";
      const clean = unwrapUserRequest(text).trim();
      if (clean) latest = { prompt: clean, line: index };
    } catch {
    }
  }
  return latest;
}

// src/core/transcript-copilot.ts
function readCopilotTranscript(path) {
  const turns = [];
  for (const rawLine of readJsonl(path)) {
    try {
      const event = JSON.parse(rawLine);
      const role = event.type === "user.message" ? "user" : event.type === "assistant.message" ? "assistant" : void 0;
      const content = typeof event.data?.content === "string" ? stripInjectedMemory(event.data.content).trim() : "";
      if (!role || !content) continue;
      turns.push({ role, content, ...event.timestamp ? { timestamp: event.timestamp } : {} });
    } catch {
    }
  }
  return turns;
}

// src/core/transcript-grok.ts
import { existsSync as existsSync10, readFileSync as readFileSync12, readdirSync as readdirSync5 } from "fs";
import { homedir as homedir9 } from "os";
import { join as join19 } from "path";
var CHAT_HISTORY = "chat_history.jsonl";
function grokTranscriptPath(cwd, sessionId, grokHome = process.env.GROK_HOME || join19(homedir9(), ".grok")) {
  const sessionsDir = join19(grokHome, "sessions");
  const direct = join19(sessionsDir, encodeURIComponent(cwd), sessionId, CHAT_HISTORY);
  if (existsSync10(direct)) return direct;
  try {
    for (const candidate of readdirSync5(sessionsDir)) {
      const directory = join19(sessionsDir, candidate);
      if (readFileSync12(join19(directory, ".cwd"), "utf8").trim() === cwd) {
        return join19(directory, sessionId, CHAT_HISTORY);
      }
    }
  } catch {
  }
  return direct;
}
function readGrokTranscript(path) {
  const turns = [];
  for (const rawLine of readJsonl(path)) {
    try {
      const event = JSON.parse(rawLine);
      if (event.type !== "user" && event.type !== "assistant") continue;
      if (event.type === "user" && typeof event.prompt_index !== "number") continue;
      const content = typeof event.content === "string" ? event.content : Array.isArray(event.content) ? event.content.filter((part) => part.type === "text").map((part) => part.text ?? "").join("\n") : "";
      const clean = stripInjectedMemory(content).trim();
      if (clean) turns.push({ role: event.type, content: clean });
      for (const toolCall of event.tool_calls ?? []) {
        if (!toolCall.name) continue;
        let input = toolCall.arguments;
        if (typeof input === "string") {
          try {
            input = JSON.parse(input);
          } catch {
          }
        }
        turns.push(toolTurn(toolCall.name, input));
      }
    } catch {
    }
  }
  return turns;
}

// src/core/transcript-devin.ts
import { existsSync as existsSync11 } from "fs";
import { createRequire } from "module";
import { homedir as homedir10 } from "os";
import { join as join20 } from "path";
function devinSessionDb(home = homedir10()) {
  return join20(home, ".local", "share", "devin", "cli", "sessions.db");
}
function parseDevinMessages(nodes) {
  const messages = /* @__PURE__ */ new Map();
  for (const node of nodes) {
    try {
      const message = JSON.parse(node.chat_message);
      if (message.role !== "user" && message.role !== "assistant" || !message.content?.trim())
        continue;
      const content = stripInjectedMemory(message.content).trim();
      if (!content) continue;
      const id = message.message_id || `node:${node.node_id}`;
      messages.set(id, {
        index: messages.get(id)?.index ?? node.node_id,
        role: message.role,
        content
      });
    } catch {
    }
  }
  return [...messages.values()].sort((a, b) => a.index - b.index).map(({ role, content }) => ({ role, content }));
}
var requireBuiltin = createRequire(import.meta.url);
function loadSqlite() {
  try {
    return requireBuiltin("node:sqlite").DatabaseSync;
  } catch {
    return void 0;
  }
}
function readDevinTranscript(sessionId, dbPath = devinSessionDb()) {
  if (!sessionId) return [];
  const Database = loadSqlite();
  if (!Database) {
    diag("devin-cli", "sqlite_unavailable", { node: process.version, dbPath });
    return [];
  }
  if (!existsSync11(dbPath)) {
    diag("devin-cli", "session_db_missing", { dbPath });
    return [];
  }
  let db;
  try {
    db = new Database(dbPath, { readOnly: true });
    const rows = db.prepare(
      "SELECT node_id, chat_message FROM message_nodes WHERE session_id = ? ORDER BY node_id"
    ).all(sessionId);
    return parseDevinMessages(rows);
  } catch (error) {
    diag("devin-cli", "session_db_read_failed", { dbPath, error: String(error) });
    return [];
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}

// src/core/transcript-dcode.ts
var BLOCK_JOIN = "\n";
function contentText2(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.flatMap((block) => {
    if (typeof block === "string") return [block];
    if (!block || typeof block !== "object") return [];
    const text = block.text;
    return typeof text === "string" ? [text] : [];
  }).join(BLOCK_JOIN);
}
function readPyValue(s, i) {
  const skip = (j) => {
    while (j < s.length && /\s/.test(s[j])) j++;
    return j;
  };
  i = skip(i);
  if (i >= s.length) return null;
  const c = s[i];
  if (c === "'" || c === '"') {
    let out = "";
    let j = i + 1;
    while (j < s.length) {
      const ch = s[j];
      if (ch === "\\") {
        const esc = s[j + 1];
        if (esc === void 0) return null;
        if (esc === "n") out += "\n";
        else if (esc === "t") out += "	";
        else if (esc === "r") out += "\r";
        else if (esc === "x") {
          const hex = s.slice(j + 2, j + 4);
          if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
          out += String.fromCharCode(parseInt(hex, 16));
          j += 4;
          continue;
        } else if (esc === "u") {
          const hex = s.slice(j + 2, j + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
          out += String.fromCharCode(parseInt(hex, 16));
          j += 6;
          continue;
        } else out += esc;
        j += 2;
        continue;
      }
      if (ch === c) return { value: out, end: j + 1 };
      out += ch;
      j++;
    }
    return null;
  }
  if (s.startsWith("True", i)) return { value: true, end: i + 4 };
  if (s.startsWith("False", i)) return { value: false, end: i + 5 };
  if (s.startsWith("None", i)) return { value: null, end: i + 4 };
  if (c === "[" || c === "{") {
    const isList = c === "[";
    const close = isList ? "]" : "}";
    const list = [];
    const obj = {};
    let j = skip(i + 1);
    if (s[j] === close) return { value: isList ? list : obj, end: j + 1 };
    for (; ; ) {
      const key = readPyValue(s, j);
      if (!key) return null;
      j = skip(key.end);
      if (isList) {
        list.push(key.value);
      } else {
        if (s[j] !== ":" || typeof key.value !== "string") return null;
        const val = readPyValue(s, j + 1);
        if (!val) return null;
        obj[key.value] = val.value;
        j = skip(val.end);
      }
      if (s[j] === ",") {
        j = skip(j + 1);
        if (s[j] === close) return { value: isList ? list : obj, end: j + 1 };
        continue;
      }
      if (s[j] === close) return { value: isList ? list : obj, end: j + 1 };
      return null;
    }
  }
  const num = /^-?\d+(\.\d+)?([eE][-+]?\d+)?/.exec(s.slice(i));
  if (num) return { value: Number(num[0]), end: i + num[0].length };
  return null;
}
function dcodeAssistantText(raw) {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[{") && !trimmed.startsWith("[ {")) return raw;
  const parsed = readPyValue(trimmed, 0);
  if (!parsed || readPyValue(trimmed, parsed.end) !== null) return "";
  if (!Array.isArray(parsed.value)) return "";
  return contentText2(parsed.value);
}
function readDcodeTranscript(path) {
  const turns = [];
  for (const rawLine of readJsonl(path)) {
    if (!rawLine.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    const record = parsed;
    if (record.schema_version !== 1) continue;
    const role = record.role;
    const stamp = typeof record.timestamp === "string" && record.timestamp ? { timestamp: record.timestamp } : {};
    if (role === "user" || role === "assistant") {
      const text = stripInjectedMemory(contentText2(record.content)).trim();
      if (text) turns.push({ role, content: text, ...stamp });
    } else if (role === "tool" && typeof record.name === "string" && record.name.trim()) {
      turns.push({ ...toolTurn(record.name, record.content), ...stamp });
    }
  }
  return turns;
}

// src/core/transcript-qwen.ts
var HOOK_CONTEXT_PART_RE = /^\s*<qwen:user-prompt-submit-context>[\s\S]*<\/qwen:user-prompt-submit-context>\s*$/;
function isWholeHookContextPart(part) {
  return typeof part.text === "string" && HOOK_CONTEXT_PART_RE.test(part.text);
}
function isRealUser(line) {
  if (typeof line.provenance === "string") return line.provenance === "real_user";
  if (line.provenance !== void 0) return false;
  const isSubagentEnvelope = line.agentId !== void 0 || line.isSidechain !== void 0;
  if (!isSubagentEnvelope) return false;
  return line.subtype === void 0 || line.subtype === "mid_turn_user_message";
}
function renderLine(parts, type) {
  if (!Array.isArray(parts)) return [];
  const last = parts.length > 1 ? parts[parts.length - 1] : void 0;
  const dropLast = !!last && typeof last === "object" && isWholeHookContextPart(last) ? parts.length - 1 : -1;
  const texts = [];
  const actions = [];
  for (const [i, part] of parts.entries()) {
    if (!part || typeof part !== "object") continue;
    if (i === dropLast) continue;
    if (part.thought === true) continue;
    if (typeof part.text === "string") {
      const text = stripInjectedMemory(part.text).trim();
      if (text) texts.push(text);
    } else if (part.functionCall && typeof part.functionCall.name === "string") {
      actions.push({
        ...toolTurn(part.functionCall.name, part.functionCall.args)
      });
    }
  }
  const out = [];
  const joined = texts.join("\n").trim();
  if (joined) out.push({ role: type, content: joined });
  out.push(...actions);
  return out;
}
function readQwenTranscript(path) {
  const turns = [];
  try {
    collectQwenTurns(path, turns);
  } catch (err) {
    log.warn("qwen-code", "transcript read failed \u2014 retaining what was parsed", {
      path,
      turns: turns.length,
      error: err instanceof Error ? err.message : String(err)
    });
  }
  return turns;
}
function collectQwenTurns(path, turns) {
  for (const rawLine of readJsonl(path)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const line = parsed;
    if (line.type !== "user" && line.type !== "assistant") continue;
    if (line.type === "user" && !isRealUser(line)) continue;
    if (typeof line.message !== "object" || line.message === null) continue;
    const sp = line.systemPayload;
    if (line.type === "user" && sp && typeof sp === "object" && typeof sp.hookContext === "string" && typeof sp.displayText === "string") {
      const content = stripInjectedMemory(sp.displayText).trim();
      if (content) {
        const turn = { role: "user", content };
        if (typeof line.timestamp === "string") turn.timestamp = line.timestamp;
        turns.push(turn);
      }
      continue;
    }
    for (const rendered of renderLine(line.message.parts, line.type)) {
      const turn = { role: rendered.role, content: rendered.content };
      if (typeof line.timestamp === "string") turn.timestamp = line.timestamp;
      turns.push(turn);
    }
  }
}

// src/core/transcript-droid.ts
function renderContent(content, role) {
  if (!Array.isArray(content)) return [];
  const texts = [];
  const actions = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block;
    if (b.type === "text" && typeof b.text === "string") {
      const text = stripInjectedMemory(b.text).trim();
      if (text) texts.push(text);
    } else if (b.type === "tool_use" && typeof b.name === "string") {
      actions.push(toolTurn(b.name, b.input));
    }
  }
  const out = [];
  const joined = texts.join("\n").trim();
  if (joined) out.push({ role, content: joined });
  out.push(...actions);
  return out;
}
function readDroidTranscript(path) {
  const turns = [];
  for (const rawLine of readJsonl(path)) {
    if (!rawLine.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== "object") continue;
    const line = parsed;
    if (line.type !== "message" || !line.message || typeof line.message !== "object") continue;
    const message = line.message;
    const role = message.role;
    if (role !== "user" && role !== "assistant") continue;
    if (message.visibility === "user_only" || message.visibility === "llm_only") continue;
    const stamp = typeof line.timestamp === "string" && line.timestamp ? { timestamp: line.timestamp } : {};
    turns.push(...renderContent(message.content, role).map((turn) => ({ ...turn, ...stamp })));
  }
  return turns;
}

// src/core/transcript-zcode.ts
import { readFileSync as readFileSync13 } from "fs";
function messageText(content) {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content.filter((block) => block && typeof block === "object" && typeof block.text === "string").map((block) => block.text.trim()).filter(Boolean).join("\n").trim();
}
function readZcodeTranscript(path) {
  if (!path) return [];
  let body;
  try {
    body = readFileSync13(path, "utf8");
  } catch {
    return [];
  }
  const turns = [];
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const record = parsed;
    const message = typeof record.message === "object" && record.message !== null ? record.message : void 0;
    const role = typeof message?.role === "string" ? message.role : record.type;
    if (role !== "user" && role !== "assistant") continue;
    const content = stripInjectedMemory(messageText(message?.content)).trim();
    if (!content) continue;
    turns.push({
      role,
      content,
      ...typeof record.timestamp === "string" ? { timestamp: record.timestamp } : {}
    });
  }
  return turns;
}
function zcodeAssistantText(path) {
  if (!path) return "";
  return readZcodeTranscript(path).filter((turn) => turn.role === "assistant").at(-1)?.content ?? "";
}

// src/core/transcript-kimi.ts
import { existsSync as existsSync12, readdirSync as readdirSync6 } from "fs";
import { homedir as homedir11 } from "os";
import { join as join21 } from "path";
var HARNESS = "kimi-code";
var SESSIONS_DIR = "sessions";
var AGENTS_DIR = "agents";
var SESSION_INDEX = "session_index.jsonl";
var WIRE_LOG = "wire.jsonl";
var SESSION_PREFIX = "session_";
var MAIN_AGENT = "main";
var MAX_SESSION_CHARS = 32 * 1024 * 1024;
function kimiSessionDir(sessionId, kimiHome = process.env.KIMI_CODE_HOME || join21(homedir11(), ".kimi-code")) {
  const name = sessionId.startsWith(SESSION_PREFIX) ? sessionId : `${SESSION_PREFIX}${sessionId}`;
  const sessions = join21(kimiHome, SESSIONS_DIR);
  const indexed = indexedSessionDir(name, kimiHome);
  if (indexed && existsSync12(join21(indexed, AGENTS_DIR))) return indexed;
  try {
    for (const workspace of readdirSync6(sessions, { withFileTypes: true })) {
      if (!workspace.isDirectory()) continue;
      const candidate = join21(sessions, workspace.name, name);
      if (existsSync12(join21(candidate, AGENTS_DIR))) return candidate;
    }
  } catch {
  }
  diag(HARNESS, "session_dir_missing", { sessions, session: name });
  return void 0;
}
function indexedSessionDir(name, kimiHome) {
  let dir;
  for (const raw of readJsonl(join21(kimiHome, SESSION_INDEX))) {
    let entry;
    try {
      entry = JSON.parse(raw);
    } catch {
      continue;
    }
    if (typeof entry !== "object" || entry === null || entry.sessionId !== name) continue;
    dir = entry.deleted !== true && typeof entry.sessionDir === "string" ? entry.sessionDir : void 0;
  }
  return dir;
}
function stampOf2(event) {
  if (typeof event.time !== "number") return {};
  const at = new Date(event.time);
  return Number.isNaN(at.getTime()) ? {} : { timestamp: at.toISOString() };
}
function kimiPromptText(input) {
  if (!Array.isArray(input)) return "";
  return input.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("\n");
}
function readKimiWire(events) {
  const turns = [];
  let step;
  const flushStep = () => {
    if (!step) return;
    const content = stripInjectedMemory(step.texts.join("\n")).trim();
    if (content) turns.push({ role: "assistant", content, ...step.stamp });
    step = void 0;
  };
  for (const event of events || []) {
    if (!event || typeof event !== "object") continue;
    const stamp = stampOf2(event);
    if (event.type === "turn.prompt") {
      flushStep();
      if (event.origin?.kind !== "user") continue;
      const content = stripInjectedMemory(kimiPromptText(event.input)).trim();
      if (content) turns.push({ role: "user", content, ...stamp });
      continue;
    }
    if (event.type !== "context.append_loop_event") continue;
    const loop = event.event;
    if (!loop || typeof loop !== "object") continue;
    if (loop.type === "content.part") {
      if (loop.part?.type !== "text" || typeof loop.part.text !== "string") continue;
      const uuid = typeof loop.stepUuid === "string" ? loop.stepUuid : "";
      if (step && step.uuid !== uuid) flushStep();
      if (!step) step = { uuid, texts: [], stamp };
      step.texts.push(loop.part.text);
    } else if (loop.type === "tool.call") {
      flushStep();
      if (typeof loop.name !== "string" || !loop.name) continue;
      turns.push({ ...toolTurn(loop.name, loop.args), ...stamp });
    }
  }
  flushStep();
  return turns;
}
function agentIds(sessionDir) {
  try {
    return readdirSync6(join21(sessionDir, AGENTS_DIR), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(byAgentId);
  } catch {
    return [];
  }
}
function byAgentId(a, b) {
  if (a === b) return 0;
  if (a === MAIN_AGENT) return -1;
  if (b === MAIN_AGENT) return 1;
  const indexA = agentIndex(a);
  const indexB = agentIndex(b);
  return indexA === indexB ? a.localeCompare(b) : indexA - indexB;
}
function agentIndex(id) {
  const suffix = Number(id.slice(id.lastIndexOf("-") + 1));
  return Number.isFinite(suffix) ? suffix : Number.MAX_SAFE_INTEGER;
}
function parseEvent(rawLine) {
  const trimmed = rawLine.trim();
  if (!trimmed) return void 0;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return void 0;
  }
  return typeof parsed === "object" && parsed !== null ? parsed : void 0;
}
function readKimiTranscript(path) {
  const turns = [];
  let remaining = MAX_SESSION_CHARS;
  for (const agentId of agentIds(path)) {
    const wire = join21(path, AGENTS_DIR, agentId, WIRE_LOG);
    const events = [];
    for (const rawLine of readJsonl(wire)) {
      remaining -= rawLine.length;
      if (remaining < 0) break;
      const event = parseEvent(rawLine);
      if (event) events.push(event);
    }
    for (const turn of readKimiWire(events)) turns.push(turn);
    if (remaining < 0) {
      log.warn(HARNESS, "session exceeds the wire-log budget \u2014 later agents were not read", {
        sessionDir: path,
        stoppedAt: wire
      });
      break;
    }
  }
  return turns;
}

// src/core/transcript-workbuddy.ts
function messageText2(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((b) => b && typeof b.text === "string").map((b) => b.text).join("\n");
}
var USER_QUERY_RE = /^\s*<user_query>([\s\S]*?)<\/user_query>\s*(?:<image_local_path>[\s\S]*?<\/image_local_path>\s*)?$/;
function unwrapUserQuery(text) {
  const match = USER_QUERY_RE.exec(text);
  return (match ? match[1] : text).trim();
}
function isSyntheticUserText2(text) {
  const s = text.trimStart();
  return s.startsWith("<cb_summary>") || s.startsWith("<conversation_history_summary>") || s.startsWith("Use the TaskOutput tool ");
}
function parseArgs2(raw) {
  if (!raw) return void 0;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
function stampOf3(line) {
  return typeof line.timestamp === "number" ? { timestamp: new Date(line.timestamp).toISOString() } : {};
}
function readWorkbuddyTranscript(path) {
  const turns = [];
  for (const rawLine of readJsonl(path)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const line = parsed;
    const stamp = stampOf3(line);
    if (line.type === "message") {
      if (line.role !== "user" && line.role !== "assistant") continue;
      let text = stripInjectedMemory(messageText2(line.content)).trim();
      if (!text) continue;
      if (line.role === "user") {
        if (isSyntheticUserText2(text)) continue;
        text = unwrapUserQuery(text);
        if (!text) continue;
      }
      turns.push({ role: line.role, content: text, ...stamp });
    } else if (line.type === "function_call" && typeof line.name === "string") {
      turns.push({
        ...toolTurn(line.name, parseArgs2(line.arguments)),
        ...stamp
      });
    }
  }
  return turns;
}

// src/core/transcript-codebuddy-ide.ts
import { readFileSync as readFileSync14 } from "fs";
import { basename as basename4, dirname as dirname12, join as join22 } from "path";
var IDE_CONTEXT_RE = /<(user_info|git_status|additional_data|system_reminder)\b[\s\S]*?<\/\1>/g;
function readJson2(path) {
  try {
    return JSON.parse(readFileSync14(path, "utf8"));
  } catch {
    return void 0;
  }
}
function ideUserText(raw) {
  let text = stripInjectedMemory(raw).replace(IDE_CONTEXT_RE, "").trim();
  if (!text || isSyntheticUserText2(text)) return "";
  return unwrapUserQuery(text).trim();
}
function readCodebuddyIdeTranscript(indexPath) {
  const index = readJson2(indexPath);
  const entries = index?.messages;
  if (!Array.isArray(entries)) return [];
  const messagesDir = join22(dirname12(indexPath), "messages");
  const turns = [];
  for (const entry of entries) {
    const id = entry?.id;
    if (typeof id !== "string") continue;
    const file = readJson2(join22(messagesDir, `${id}.json`));
    const encoded = file?.message;
    if (typeof encoded !== "string") continue;
    let inner;
    try {
      inner = JSON.parse(encoded);
    } catch {
      continue;
    }
    const role = typeof inner.role === "string" ? inner.role : file?.role;
    const isUser = role === "user";
    const isAssistant = role === "assistant";
    const stamp = typeof file?.createdAt === "string" ? { timestamp: file.createdAt } : {};
    const blocks = Array.isArray(inner.content) ? inner.content : [];
    const texts = [];
    const calls = [];
    for (const block of blocks) {
      if (!block || typeof block !== "object") continue;
      const { type, text, toolName, args } = block;
      if (type === "text" && typeof text === "string") texts.push(text);
      else if (type === "tool-call" && typeof toolName === "string")
        calls.push({ name: toolName, args });
    }
    if (texts.length) {
      const raw = texts.join("\n");
      if (isUser) {
        const text = ideUserText(raw);
        if (text) turns.push({ role: "user", content: text, ...stamp });
      } else if (isAssistant) {
        const text = stripInjectedMemory(raw).trim();
        if (text) turns.push({ role: "assistant", content: text, ...stamp });
      }
    }
    for (const call of calls) {
      turns.push({ ...toolTurn(call.name, call.args), ...stamp });
    }
  }
  return turns;
}
function readCodebuddyTranscript(path) {
  return basename4(path) === "index.json" ? readCodebuddyIdeTranscript(path) : readWorkbuddyTranscript(path);
}

// src/harness/hook-lifecycle.ts
var cursorCwd = (ev) => ev.cwd ?? ev.workspace_root ?? (Array.isArray(ev.workspace_roots) ? ev.workspace_roots[0] : void 0);
var claudePrompt = {
  harness: "claude-code",
  parse: (ev) => ({
    prompt: ev.prompt,
    cwd: ev.cwd,
    sessionId: ev.session_id
  }),
  emit: (context, notice) => ({
    ...notice ? { systemMessage: notice } : {},
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context }
  })
};
var codexPrompt = {
  ...claudePrompt,
  harness: "codex",
  parse: (ev) => ({
    prompt: ev.prompt ?? ev.user_prompt,
    cwd: ev.cwd,
    sessionId: ev.session_id
  })
};
var dcodePrompt = {
  ...claudePrompt,
  harness: "dcode"
};
var droidPrompt = {
  ...claudePrompt,
  harness: "factory-droid"
};
var qwenPrompt = {
  ...claudePrompt,
  harness: "qwen-code",
  parse: (ev) => ({
    prompt: ev.submitted_prompt,
    cwd: ev.cwd,
    sessionId: ev.session_id
  })
};
var zcodeSessionId = (ev) => ev.session_id ?? ev.sessionId;
var antigravityCwd = (ev) => Array.isArray(ev.workspacePaths) ? ev.workspacePaths[0] : void 0;
var antigravityPrompt = {
  harness: "antigravity-cli",
  requireCwd: true,
  parse: (ev) => {
    const sessionId = ev.conversationId;
    const cwd = antigravityCwd(ev);
    const turn = readAntigravityPromptTurn(ev.transcriptPath);
    const fresh = turn && sessionId && cwd && claimPromptMark("antigravity-cli", sessionId, turn.line);
    return { prompt: fresh ? turn.prompt : void 0, cwd, sessionId };
  },
  // `systemMessage` stays in the trajectory, so recall survives the turn's tool calls. agy
  // deprecated `ephemeralMessage`; on agy 1.5.4–1.5.9 it reached only the first model call (#6632).
  emit: (context) => ({
    injectSteps: context ? [{ systemMessage: { systemMessage: context } }] : []
  })
};
var cursorPrompt = {
  harness: "cursor-cli",
  parse: (ev) => ({
    prompt: ev.prompt ?? ev.user_prompt,
    cwd: cursorCwd(ev),
    sessionId: ev.conversation_id ?? ev.session_id
  }),
  emit: (context) => ({ continue: true, additional_context: context })
};
var copilotPrompt = {
  harness: "copilot-cli",
  parse: (ev) => ({
    prompt: ev.prompt,
    cwd: ev.cwd,
    sessionId: ev.sessionId
  }),
  emit: (context, _notice, ev) => ({
    // Copilot's userPromptTransformed hook replaces model-facing content rather than appending
    // hook context. Preserve its transformed prompt and add the shared Hindsight injection.
    modifiedTransformedPrompt: `${ev?.transformedPrompt ?? ""}

${context}`.trim()
  })
};
var devinCwd = () => process.env.DEVIN_PROJECT_DIR || process.cwd();
var devinPrompt = {
  harness: "devin-cli",
  requireCwd: true,
  parse: (ev) => ({
    prompt: ev.prompt,
    cwd: devinCwd(),
    sessionId: ev.session_id
  }),
  emit: (context) => ({
    hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context }
  })
};
var standardSessionStart = (harness) => ({
  harness,
  parse: (ev) => ({
    cwd: ev.cwd,
    sessionId: ev.session_id
  }),
  emit: (out) => ({
    ...out.systemMessage ? { systemMessage: out.systemMessage } : {},
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      ...out.additionalContext ? { additionalContext: out.additionalContext } : {}
    }
  })
});
var genieSessionStart = (harness) => {
  const base = standardSessionStart(harness);
  return {
    ...base,
    parse: (ev) => ({
      cwd: ev.cwd || process.env.CODEBUDDY_PROJECT_DIR,
      sessionId: ev.session_id
    }),
    emit: (out) => ({ ...base.emit(out), suppressOutput: true })
  };
};
var geniePrompt = (harness) => ({
  ...claudePrompt,
  harness,
  emit: (context, notice, ev) => ({
    ...claudePrompt.emit(context, notice, ev),
    suppressOutput: true
  })
});
var genieRetain = (harness, readTranscript) => ({
  hostTimeoutSec: 60,
  harness,
  parse: (ev) => ({
    sessionId: ev.session_id,
    transcriptPath: ev.transcript_path,
    cwd: ev.cwd
  }),
  readTranscript
});
var notGrokHosted = () => !process.env.GROK_HOOK_EVENT;
var HOOK_HARNESSES = {
  "claude-code": {
    configStyle: "nested",
    install: {
      sessionStart: { event: "SessionStart", entry: "claude-sessionstart-hook.js", timeout: 30 },
      prompt: { event: "UserPromptSubmit", entry: "claude-hook.js", timeout: 30 },
      stop: { event: "Stop", entry: "claude-stop-hook.js", timeout: 60 }
    },
    // Claude Code paints color codes in systemMessage; hosts left without `color` get plain text,
    // since one that does not paint them shows the codes as text (#6502).
    sessionStart: { ...standardSessionStart("claude-code"), accept: notGrokHosted, color: true },
    prompt: { ...claudePrompt, accept: notGrokHosted, color: true },
    retain: {
      hostTimeoutSec: 60,
      harness: "claude-code",
      accept: notGrokHosted,
      parse: (ev) => ({
        sessionId: ev.session_id,
        transcriptPath: ev.transcript_path,
        cwd: ev.cwd,
        // The transcript may not hold the final reply yet when Stop fires after a tool call (#5790).
        lastAssistantMessage: ev.last_assistant_message
      })
    }
  },
  codex: {
    configStyle: "nested",
    install: {
      sessionStart: { event: "SessionStart", entry: "codex-sessionstart-hook.js", timeout: 30 },
      prompt: { event: "UserPromptSubmit", entry: "codex-hook.js", timeout: 30 },
      stop: { event: "Stop", entry: "codex-stop-hook.js", timeout: 60 }
    },
    sessionStart: standardSessionStart("codex"),
    prompt: codexPrompt,
    retain: {
      hostTimeoutSec: 60,
      harness: "codex",
      parse: (ev) => ({
        sessionId: ev.session_id,
        transcriptPath: ev.transcript_path,
        cwd: ev.cwd
      }),
      readTranscript: readCodexTranscript,
      originator: codexOriginator
    }
  },
  dcode: {
    configStyle: "nested",
    install: {
      sessionStart: { event: "SessionStart", entry: "dcode-sessionstart-hook.js", timeout: 30 },
      prompt: { event: "UserPromptSubmit", entry: "dcode-hook.js", timeout: 30 },
      stop: { event: "Stop", entry: "dcode-stop-hook.js", timeout: 60 }
    },
    sessionStart: standardSessionStart("dcode"),
    prompt: dcodePrompt,
    retain: {
      hostTimeoutSec: 60,
      harness: "dcode",
      parse: (ev) => ({
        sessionId: ev.session_id,
        transcriptPath: ev.transcript_path,
        cwd: ev.cwd,
        lastAssistantMessage: ev.last_assistant_message
      }),
      readTranscript: readDcodeTranscript,
      readLastMessage: dcodeAssistantText
    }
  },
  "antigravity-cli": {
    configStyle: "flat",
    install: {
      // PreInvocation is Antigravity's only lifecycle point that can inject context. Its first
      // invocation also performs the SessionStart responsibilities through runHook's seed guard.
      sessionStart: { event: "PreInvocation", entry: "antigravity-hook.js", timeout: 30 },
      prompt: { event: "PreInvocation", entry: "antigravity-hook.js", timeout: 30 },
      stop: { event: "Stop", entry: "antigravity-stop-hook.js", timeout: 30 }
    },
    sessionStart: {
      harness: "antigravity-cli",
      parse: (ev) => ({
        cwd: antigravityCwd(ev),
        sessionId: ev.conversationId
      }),
      emit: () => ({})
    },
    prompt: antigravityPrompt,
    retain: {
      hostTimeoutSec: 30,
      harness: "antigravity-cli",
      parse: (ev) => ({
        sessionId: ev.conversationId,
        transcriptPath: ev.transcriptPath,
        cwd: antigravityCwd(ev)
      }),
      readTranscript: readAntigravityTranscript
    }
  },
  "cursor-cli": {
    configStyle: "flat",
    install: {
      sessionStart: { event: "sessionStart", entry: "cursor-sessionstart-hook.js", timeout: 30 },
      prompt: { event: "beforeSubmitPrompt", entry: "cursor-hook.js" },
      stop: { event: "stop", entry: "cursor-stop-hook.js", timeout: 30 }
    },
    // Cursor's sessionStart never fires after a compaction; its preCompact hook resets the session
    // so the next prompt delivers memory again (#6527). See COMPACTION_EVENTS.
    additionalHooks: [{ event: "preCompact", entry: "cursor-sessionstart-hook.js", timeout: 30 }],
    sessionStart: {
      harness: "cursor-cli",
      parse: (ev) => ({
        cwd: cursorCwd(ev),
        sessionId: ev.conversation_id ?? ev.session_id
      }),
      emit: (out) => ({
        ...out.additionalContext ? { additional_context: out.additionalContext } : {}
      })
    },
    prompt: cursorPrompt,
    retain: {
      hostTimeoutSec: 30,
      harness: "cursor-cli",
      parse: (ev) => ({
        sessionId: ev.conversation_id ?? ev.session_id,
        transcriptPath: ev.transcript_path,
        cwd: cursorCwd(ev)
      }),
      readTranscript: readCursorTranscript
    }
  },
  "copilot-cli": {
    configStyle: "flat",
    install: {
      sessionStart: { event: "sessionStart", entry: "copilot-sessionstart-hook.js", timeout: 30 },
      prompt: { event: "userPromptTransformed", entry: "copilot-hook.js", timeout: 30 },
      stop: { event: "agentStop", entry: "copilot-stop-hook.js", timeout: 60 }
    },
    sessionStart: {
      harness: "copilot-cli",
      parse: (ev) => ({
        cwd: ev.cwd,
        sessionId: ev.sessionId
      }),
      // Copilot CLI's SessionStart response only has model-facing `additionalContext`; unlike
      // Claude/Cursor it has no supported in-TUI system-message/banner channel. Keep memory
      // quiet rather than auto-submitting a synthetic prompt or showing an OS notification. When
      // Copilot exposes a real TUI extension point, add the banner there without changing this
      // shared lifecycle output.
      emit: (out) => ({
        ...out.additionalContext ? { additionalContext: out.additionalContext } : {}
      })
    },
    prompt: copilotPrompt,
    retain: {
      hostTimeoutSec: 60,
      harness: "copilot-cli",
      parse: (ev) => ({
        sessionId: ev.sessionId,
        transcriptPath: ev.transcriptPath,
        cwd: ev.cwd
      }),
      readTranscript: readCopilotTranscript
    }
  },
  "devin-cli": {
    configStyle: "nested",
    install: {
      sessionStart: { event: "SessionStart", entry: "devin-sessionstart-hook.js", timeout: 30 },
      prompt: { event: "UserPromptSubmit", entry: "devin-hook.js", timeout: 30 },
      stop: { event: "Stop", entry: "devin-stop-hook.js", timeout: 60 }
    },
    sessionStart: {
      harness: "devin-cli",
      parse: (ev) => ({ cwd: devinCwd(), sessionId: ev.session_id }),
      emit: (out) => ({
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          ...out.additionalContext ? { additionalContext: out.additionalContext } : {}
        }
      })
    },
    prompt: devinPrompt,
    retain: {
      hostTimeoutSec: 60,
      harness: "devin-cli",
      parse: (ev) => {
        const sessionId = ev.session_id;
        return {
          sessionId,
          // RetainHook calls the supplied reader with transcriptPath; Devin's reader uses its
          // session id because the CLI persists conversations in sessions.db rather than a file.
          transcriptPath: sessionId,
          cwd: devinCwd()
        };
      },
      readTranscript: readDevinTranscript
    }
  },
  "grok-build": {
    configStyle: "nested",
    install: {
      sessionStart: { event: "SessionStart", entry: "grok-sessionstart-hook.js", timeout: 30 },
      prompt: { event: "UserPromptSubmit", entry: "grok-hook.js", timeout: 30 },
      stop: { event: "Stop", entry: "grok-stop-hook.js", timeout: 60 }
    },
    // Grok hands the model `additionalContext` from TOOL hooks only: SessionStart is observe-only
    // and UserPromptSubmit can only block (#5467). Both stash their context instead, and the
    // prompt entry, also registered on PostToolUse, delivers it beside the next tool result.
    additionalHooks: [{ event: "PostToolUse", entry: "grok-hook.js", timeout: 30 }],
    sessionStart: {
      ...standardSessionStart("grok-build"),
      // Grok's wire envelope is camelCase, unlike Claude's similarly named hook events.
      parse: (ev) => ({
        cwd: ev.cwd,
        sessionId: ev.sessionId
      }),
      deferContextToToolHook: true
    },
    prompt: {
      ...claudePrompt,
      harness: "grok-build",
      toolHook: {
        // Grok names the event twice: snake_case `hookEventName`, plus a Claude-named alias.
        accept: (ev) => ev.hookEventName === "post_tool_use" || ev.hook_event_name === "PostToolUse",
        emit: (context) => ({
          hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context }
        })
      },
      parse: (ev) => ({
        prompt: ev.prompt,
        cwd: ev.cwd,
        sessionId: ev.sessionId
      })
    },
    retain: {
      hostTimeoutSec: 60,
      harness: "grok-build",
      parse: (ev) => ({
        sessionId: ev.sessionId,
        transcriptPath: typeof ev.cwd === "string" && typeof ev.sessionId === "string" ? grokTranscriptPath(ev.cwd, ev.sessionId) : void 0,
        cwd: ev.cwd
      }),
      readTranscript: readGrokTranscript
    }
  },
  "qwen-code": {
    configStyle: "nested",
    timeoutUnit: "milliseconds",
    // TIMEOUTS ARE MILLISECONDS HERE, not seconds like every other harness in this table: Qwen's
    // hookRunner does `setTimeout(..., hookConfig.timeout ?? DEFAULT_HOOK_TIMEOUT)` with
    // DEFAULT_HOOK_TIMEOUT = 60_000 ("Timeout in milliseconds, default 60000"). Writing 30/60
    // registers 30ms/60ms hooks, which die before a Node process starts — and Qwen spawns hooks
    // `detached` and terminates the whole process TREE on timeout, so the retain is genuinely lost
    // rather than merely orphaned. `retain.hostTimeoutSec` below stays SECONDS, as its name says;
    // these two numbers are the same budget in different units for this harness alone.
    // The prompt timeout must also stay above core/config.ts's DEFAULT_REFLECT_TIMEOUT_MS.
    install: {
      sessionStart: { event: "SessionStart", entry: "qwen-sessionstart-hook.js", timeout: 3e4 },
      prompt: { event: "UserPromptSubmit", entry: "qwen-hook.js", timeout: 3e4 },
      stop: { event: "Stop", entry: "qwen-stop-hook.js", timeout: 6e4 }
    },
    sessionStart: standardSessionStart("qwen-code"),
    prompt: qwenPrompt,
    retain: {
      hostTimeoutSec: 60,
      harness: "qwen-code",
      parse: (ev) => ({
        sessionId: ev.session_id,
        // Qwen supplies the path, but as the EMPTY STRING (not null, not absent) when chat
        // recording is off — runRetainHook's `if (!transcriptPath) return` already covers that.
        transcriptPath: ev.transcript_path,
        cwd: ev.cwd
      }),
      readTranscript: readQwenTranscript
    }
  },
  "factory-droid": {
    configStyle: "nested",
    install: {
      sessionStart: { event: "SessionStart", entry: "droid-sessionstart-hook.js", timeout: 30 },
      prompt: { event: "UserPromptSubmit", entry: "droid-hook.js", timeout: 30 },
      stop: { event: "Stop", entry: "droid-stop-hook.js", timeout: 60 }
    },
    // Droid emits Notification(idle_prompt), not Stop, after user cancellation. Reusing the
    // idempotent retain entry point captures that final partial turn; its event gate ignores every
    // other notification type before config or daemon work begins.
    additionalHooks: [{ event: "Notification", entry: "droid-stop-hook.js", timeout: 60 }],
    sessionStart: standardSessionStart("factory-droid"),
    prompt: droidPrompt,
    retain: {
      hostTimeoutSec: 60,
      harness: "factory-droid",
      accept: (ev) => ev.hook_event_name === "Stop" || ev.hook_event_name === "Notification" && ev.notification_type === "idle_prompt",
      parse: (ev) => ({
        sessionId: ev.session_id,
        transcriptPath: ev.transcript_path,
        cwd: ev.cwd
      }),
      readTranscript: readDroidTranscript
    }
  },
  /**
   * ZCode (Z.ai's GLM coding agent) embeds the Claude Code agent runtime, so its hook PROTOCOL is
   * Claude's — `prompt`/`cwd` in, `hookSpecificOutput.additionalContext` + `systemMessage` out —
   * with `sessionId` accepted alongside `session_id`, which its Stop payload sends instead.
   *
   * What is not Claude's is the TRANSCRIPT, and that is the whole of the difference here. ZCode
   * keeps no durable session file: `Stop` carries the reply in `responseText` plus a temp,
   * assistant-only transcript it deletes as soon as the hook returns, and no user prompt at all.
   * So this is the one harness that retains from the plugin's own journal (core/turn-journal.ts) —
   * the prompt hook appends the user turn, `journal.assistantText` closes it with the reply — and
   * everything downstream (cursor, append, stamping) sees the same full conversation as any host
   * transcript.
   */
  zcode: {
    configStyle: "process",
    // ZCode's `timeoutMs`, so MILLISECONDS — see the qwen-code note above for the same trap. The
    // prompt budget must stay above core/config.ts's DEFAULT_REFLECT_TIMEOUT_MS.
    timeoutUnit: "milliseconds",
    install: {
      sessionStart: { event: "SessionStart", entry: "zcode-sessionstart-hook.js", timeout: 3e4 },
      prompt: { event: "UserPromptSubmit", entry: "zcode-hook.js", timeout: 3e4 },
      stop: { event: "Stop", entry: "zcode-stop-hook.js", timeout: 6e4 }
    },
    sessionStart: {
      ...standardSessionStart("zcode"),
      parse: (ev) => ({ cwd: ev.cwd, sessionId: zcodeSessionId(ev) })
    },
    prompt: {
      ...claudePrompt,
      harness: "zcode",
      journalPrompt: true,
      parse: (ev) => ({
        prompt: ev.prompt ?? ev.user_prompt,
        cwd: ev.cwd,
        sessionId: zcodeSessionId(ev)
      })
    },
    retain: {
      hostTimeoutSec: 60,
      harness: "zcode",
      // No transcriptPath: the journal supplies it (see `journal` below).
      parse: (ev) => ({ sessionId: zcodeSessionId(ev), cwd: ev.cwd }),
      journal: {
        // `responseText` is the full reply and is what ZCode sends in practice. The ephemeral
        // transcript is the fallback when it is absent, and `responsePreview` — which is
        // TRUNCATED — is the last resort, preferred only over losing the turn entirely.
        assistantText: (ev) => (ev.responseText || zcodeAssistantText(ev.transcript_path) || ev.responsePreview || "").trim()
      }
    }
  },
  /**
   * TraeCode (TRAE CN's agent) also speaks Claude Code's hook protocol — `prompt`/`cwd`/`session_id`
   * in, `hookSpecificOutput.additionalContext` + `systemMessage` out — with registrations nested
   * under the top-level `hooks` key of `~/.trae-cn/hooks.json` (unlike Factory Droid, whose event
   * map IS the file) and a `version` field the host writes and expects.
   *
   * Like ZCode, what it does not have is a TRANSCRIPT: sessions live in an encrypted local DB or
   * the cloud and no `transcript_path` is ever supplied, so this is the second harness that retains
   * from the plugin's own journal (core/turn-journal.ts) — the prompt hook appends the user turn,
   * and Stop's `last_assistant_message` (the full reply) plays the role ZCode's `responseText`
   * plays: `journal.assistantText` closes the turn with it.
   */
  traecode: {
    configStyle: "nested",
    install: {
      sessionStart: { event: "SessionStart", entry: "traecode-sessionstart-hook.js", timeout: 30 },
      prompt: { event: "UserPromptSubmit", entry: "traecode-hook.js", timeout: 30 },
      stop: { event: "Stop", entry: "traecode-stop-hook.js", timeout: 60 }
    },
    sessionStart: {
      ...standardSessionStart("traecode"),
      // Trae launches USER-level MCP servers from the Electron process's cwd (home), where an
      // optInOnly config self-disables and the tools vanish. Each repo's own workspace file fixes
      // it — kept current here, once memory is confirmed live for the repo, along with the
      // workspace's per-server enable switch (seeded into Trae's storage DB,
      // core/traecode-mcp.ts). The returned hint (global gate off, or an unseedable switch)
      // rides the session banner.
      ensureMcpRegistration: (cwd) => ensureTraecodeWorkspaceMcp(cwd)
    },
    prompt: {
      ...claudePrompt,
      harness: "traecode",
      journalPrompt: true,
      // TraeCode's UserPromptSubmit payload carries `prompt` exactly like Claude Code's.
      parse: (ev) => ({
        prompt: ev.prompt,
        cwd: ev.cwd,
        sessionId: ev.session_id
      })
    },
    retain: {
      hostTimeoutSec: 60,
      harness: "traecode",
      // No transcriptPath: the journal supplies it (see `journal` below).
      parse: (ev) => ({
        sessionId: ev.session_id,
        cwd: ev.cwd
      }),
      journal: {
        // `last_assistant_message` is the full reply — TraeCode's `responseText`.
        assistantText: (ev) => (ev.last_assistant_message ?? "").trim()
      }
    }
  },
  "kimi-code": {
    // Kimi's ~/.kimi-code/config.toml takes a FLAT [[hooks]] array whose entries are validated by a
    // strict 4-key schema (event/matcher/command/timeout). Neither JSON style can express it, and a
    // fifth key drops EVERY hook in the file at warning severity, so its installer writes the block
    // itself (the grok-build pattern) rather than going through mergeHarnessHooks.
    configStyle: "toml-array",
    install: {
      // Timeouts are SECONDS here (integer 1-600, default 30) — the same unit as every other
      // supported host, and the opposite of qwen-code's identically named field.
      sessionStart: { event: "SessionStart", entry: "kimi-sessionstart-hook.js", timeout: 30 },
      prompt: { event: "UserPromptSubmit", entry: "kimi-hook.js", timeout: 30 },
      stop: { event: "Stop", entry: "kimi-stop-hook.js", timeout: 60 }
    },
    // Kimi's SessionStart is startup/resume only; PostCompact resets the session so the next
    // prompt delivers memory again (#6527). See COMPACTION_EVENTS.
    additionalHooks: [{ event: "PostCompact", entry: "kimi-sessionstart-hook.js", timeout: 30 }],
    sessionStart: {
      harness: "kimi-code",
      parse: (ev) => ({
        cwd: ev.cwd,
        sessionId: ev.session_id
      }),
      // Kimi runs SessionStart hooks for their side effects only: it awaits the trigger and drops
      // the result, so nothing emitted here can reach the model or the terminal. Installed for the
      // seed/daemon/session-root work runSessionStartHook does, and silent like antigravity-cli's.
      emit: () => ({})
    },
    prompt: {
      harness: "kimi-code",
      parse: (ev) => ({
        // A block array, not a string — the same shape as the wire log's `turn.prompt.input`.
        prompt: kimiPromptText(ev.prompt),
        cwd: ev.cwd,
        sessionId: ev.session_id
      }),
      // Kimi has no additionalContext: a top-level `message` is the injection channel, which the
      // CLI wraps as <hook_result hook_event="UserPromptSubmit"> and appends to the conversation.
      // `notice` has no banner channel to reach (the copilot-cli precedent), but it cannot simply
      // be dropped: when a hook's stdout parses to JSON carrying no message, Kimi falls back to
      // injecting the RAW STDOUT, so an empty `{}` would put a literal "{}" in front of the model.
      // Emitting the notice on the notice-only turn is what keeps that from ever happening.
      emit: (context, notice) => ({ message: context || notice })
    },
    retain: {
      hostTimeoutSec: 60,
      harness: "kimi-code",
      parse: (ev) => {
        const sessionId = ev.session_id;
        return {
          sessionId,
          // Kimi's Stop payload carries no transcript path — its hook feature has no such field at
          // all — so resolve the session's own directory from the id, as grok-build does. The
          // reader takes that DIRECTORY and reads every agent's wire.jsonl beneath it.
          transcriptPath: sessionId ? kimiSessionDir(sessionId) : void 0,
          cwd: ev.cwd
        };
      },
      readTranscript: readKimiTranscript
    }
  },
  /**
   * WorkBuddy (Tencent's AI workbench) keeps a durable transcript at
   * ~/.workbuddy/projects/<cwd-encoded>/<uuid>.jsonl and speaks Claude's hook protocol —
   * `session_id` / `transcript_path` / `cwd` in, hookSpecificOutput + systemMessage out — apart
   * from the two quirks genieSessionStart/geniePrompt handle. The other host-specific piece is the
   * transcript SCHEMA: `type:"message"` records carrying top-level `role`/`content`, which
   * core/transcript-workbuddy.ts normalizes. Its Stop payload fills `transcript_path` for real (the
   * engine's own getHookTranscriptPath), so it retains through `readTranscript` like every other
   * file-backed host rather than the journal ZCode needs.
   * CodeBuddy Code ships the same @genie/agent-cli engine and reuses this reader (see `codebuddy`).
   */
  workbuddy: {
    configStyle: "nested",
    install: {
      sessionStart: { event: "SessionStart", entry: "workbuddy-sessionstart-hook.js", timeout: 30 },
      prompt: { event: "UserPromptSubmit", entry: "workbuddy-hook.js", timeout: 30 },
      stop: { event: "Stop", entry: "workbuddy-stop-hook.js", timeout: 60 }
    },
    sessionStart: genieSessionStart("workbuddy"),
    prompt: geniePrompt("workbuddy"),
    retain: genieRetain("workbuddy", readWorkbuddyTranscript)
  },
  /**
   * CodeBuddy — the same `@genie/agent-cli` engine WorkBuddy ships, running under its own product
   * config (`~/.codebuddy`; WorkBuddy only renames the home folder). Hook names and payload shape
   * are identical, so this spec differs from `workbuddy` in the files the installer writes, the
   * harness name stamped on what it retains — and ONE thing more: CodeBuddy ships in two hosts whose
   * transcripts do NOT look alike. CodeBuddy Code (the CLI) writes the WorkBuddy JSONL, while the
   * IDE hands the Stop hook its own `<conversation>/index.json` directory layout. So the reader is
   * a dispatcher on the shape it was handed (core/transcript-codebuddy-ide.ts).
   */
  codebuddy: {
    configStyle: "nested",
    install: {
      sessionStart: { event: "SessionStart", entry: "codebuddy-sessionstart-hook.js", timeout: 30 },
      prompt: { event: "UserPromptSubmit", entry: "codebuddy-hook.js", timeout: 30 },
      stop: { event: "Stop", entry: "codebuddy-stop-hook.js", timeout: 60 }
    },
    sessionStart: genieSessionStart("codebuddy"),
    prompt: geniePrompt("codebuddy"),
    retain: genieRetain("codebuddy", readCodebuddyTranscript)
  }
};
var runHarnessSessionStart = (harness) => runSessionStartHook(HOOK_HARNESSES[harness].sessionStart);

// src/claude-sessionstart-hook.ts
void runHarnessSessionStart("claude-code");
/*! Bundled license information:

smol-toml/dist/error.js:
smol-toml/dist/primitive.js:
smol-toml/dist/date.js:
smol-toml/dist/extract.js:
smol-toml/dist/util.js:
smol-toml/dist/struct.js:
smol-toml/dist/parse.js:
smol-toml/dist/stringify.js:
smol-toml/dist/index.js:
  (*!
   * Copyright (c) Squirrel Chat et al., All rights reserved.
   * SPDX-License-Identifier: BSD-3-Clause
   *
   * Redistribution and use in source and binary forms, with or without
   * modification, are permitted provided that the following conditions are met:
   *
   * 1. Redistributions of source code must retain the above copyright notice, this
   *    list of conditions and the following disclaimer.
   * 2. Redistributions in binary form must reproduce the above copyright notice,
   *    this list of conditions and the following disclaimer in the
   *    documentation and/or other materials provided with the distribution.
   * 3. Neither the name of the copyright holder nor the names of its contributors
   *    may be used to endorse or promote products derived from this software without
   *    specific prior written permission.
   *
   * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND
   * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
   * WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
   * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
   * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
   * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
   * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
   * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
   * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
   * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
   *)
*/
