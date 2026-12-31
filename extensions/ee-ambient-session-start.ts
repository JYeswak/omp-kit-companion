export * from "./ee-ambient-core.ts";

import {
  EE_BIN, SURFACE, DEFAULT_BUDGET, VERBOSE_BUDGET, EE_TIMEOUT_MS, STATE_TIMEOUT_MS, FIRST_EDIT_BUDGET_MS,
  MIN_RECALL_INTERVAL_MS, HOOK_MEMORY_BYTES, DISABLED_VALUES, HOOK_ARGS, HOOK_BUDGET, VERBOSE_HOOK_BUDGET,
  ENVELOPE_RESERVE, CONTENTLESS_STUB, UNTRUSTED_NOTICE, CASS_BIN, HOOK_MEMORY_TOKENS, HOOK_MEMORY_LIMIT,
  HOOK_SURFACES, withTimeout, object, text, explicitBudget, workspaceArgs, defaultStateStore, digest,
  statePath, alreadySeen, ambientText, taskPackArgv, hookStateLocks, defaultHookState, sessionHookStatePath,
  readHookState, updateHookState, contentText, uniqueStrings, isClientRepo, errorType, isSubstantiveAgentMessage,
  writeTargetPaths, findRepoRoot, repoRelativePath, directoryOfFile, hookWorkspaceArgs, buildHookHeader,
  packItems, recallItems, searchItems, cassSearchItems, cassArchiveMissing, utf8Encoder, utf8Bytes, truncateUtf8,
  buildHookMemoryBlock, learningReminder, resolveAmbientSettings as resolveCoreAmbientSettings, resolveHookSettings,
  buildEeAmbientArgv, buildAmbientHeader, redactSensitive, hasSecretResidue, cleanForSearch, sanitizeAgentMessage,
  errorCore, buildHookPackArgv, buildHookRecallArgv, buildHookSearchArgv, buildCassSearchArgv, defaultCassArchive,
  type JsonObject, type BeforeAgentStartEvent, type SpawnedChild, type SpawnProcess, type AdapterOptions,
  type OmpExtensionApi, type HookState, type MemoryItem, type BuiltBlock, type SessionStartEvent,
  type SessionStartContext, type ContextEvent, type ToolCallEvent, type ToolResultEvent,
  type AssistantMessageEvent, type EeRunResult, type CassArchive, type AdvisoryOptions, type StateStore,
  type AmbientSettings, type EeRunner,
} from "./ee-ambient-core.ts";
import { incarnationSync, probeIncarnationSync, safePid, type Incarnation } from "../src/kitlib/proc.ts";

// EE_WORKSPACE selects the shared store: ee's --workspace flag overrides it, so omit the flag when set.
export function resolveAmbientSettings(env: Record<string, string | undefined>): AmbientSettings {
  const settings = resolveCoreAmbientSettings(env);
  return text(env.EE_WORKSPACE) ? { ...settings, workspaceFromEnv: true } : settings;
}

function canonicalMemoryId(value: unknown): string | undefined {
  return typeof value === "string" && /^mem_[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(value) ? value : undefined;
}

function spawnEe(argv: string[], options: Parameters<typeof Bun.spawn>[1]): SpawnedChild {
  return Bun.spawn(argv, options) as unknown as SpawnedChild;
}

type GroupChild = SpawnedChild & { pid?: number; kill: (signal?: string) => void };

function readStream(stream: ReadableStream<Uint8Array>): { promise: Promise<void>; text: () => string; cancel: () => void } {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let body = "";
  const promise = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    } catch { /* closed or cancelled */ } finally {
      try { reader.releaseLock(); } catch { /* already released */ }
    }
  })();
  return {
    promise,
    text: () => body,
    cancel: () => {
      try { void reader.cancel().catch(() => undefined); } catch { /* already closed */ }
    },
  };
}

const KILL_DRAIN_MS = 200;

export function makeEeRunner(
  spawn: SpawnProcess = spawnEe,
  timeoutMs = EE_TIMEOUT_MS,
): EeRunner {
  return async (argv, cwd, overrideTimeoutMs) => {
    const budgetMs = overrideTimeoutMs && overrideTimeoutMs > 0 ? overrideTimeoutMs : timeoutMs;
    let child: GroupChild;
    try {
      const spawnOptions = { cwd, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, stdin: "ignore" as const, stdout: "pipe" as const, stderr: "pipe" as const, detached: process.platform !== "win32" };
      // Bun's Subprocess exposes pid and kill(signal); the narrow core type only declares kill().
      child = spawn(argv, spawnOptions) as GroupChild;
    } catch {
      return { exitCode: 1, stdout: "", stderr: "", timedOut: false };
    }
    const pid = typeof child.pid === "number" && child.pid > 1 ? child.pid : 0;
    let leader: Incarnation | null = null;
    if (pid > 1 && process.platform !== "win32") {
      try { leader = incarnationSync(pid); } catch { leader = null; }
    }
    const stdout = readStream(child.stdout);
    const stderr = readStream(child.stderr);
    let exitCode = 1;
    const finished = Promise.all([
      stdout.promise,
      stderr.promise,
      child.exited.then((code) => { exitCode = code; }).catch(() => undefined),
    ]).then(() => true);
    const timeout = Promise.withResolvers<false>();
    const timer = setTimeout(() => timeout.resolve(false), budgetMs);
    const completed = await Promise.race([finished, timeout.promise]);
    clearTimeout(timer);
    if (completed) {
      return { exitCode, stdout: stdout.text(), stderr: stderr.text(), timedOut: false };
    }
    // Timeout: only signal the process group when the recorded leader still exists with the same start identity.
    let groupState = "unknown";
    if (leader) {
      try { groupState = probeIncarnationSync(leader).state; } catch { groupState = "unknown"; }
    }
    if (leader && (groupState === "live" || groupState === "zombie")) {
      try { process.kill(-safePid(leader.pid), "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* fail-open */ } }
    } else {
      try { child.kill("SIGKILL"); } catch { /* fail-open */ }
    }
    const drain = Promise.withResolvers<false>();
    const drainTimer = setTimeout(() => drain.resolve(false), KILL_DRAIN_MS);
    const drained = await Promise.race([finished, drain.promise]);
    clearTimeout(drainTimer);
    if (!drained) {
      stdout.cancel();
      stderr.cancel();
      try { child.kill("SIGKILL"); } catch { /* fail-open */ }
    }
    return { exitCode, stdout: stdout.text(), stderr: stderr.text(), timedOut: true };
  };
}
export function createEeAmbientSessionStartAdapter(options: AdapterOptions = {}) {
  const env = options.env ?? process.env;
  const settings = resolveAmbientSettings(env);
  const hooks = resolveHookSettings(env);
  const runEe = options.runEe ?? (async (argv, cwd) => makeEeRunner()(argv, cwd));
  const runCass = options.runCass ?? (async (argv, cwd) => makeEeRunner()(argv, cwd));
  const now = options.now ?? (() => Date.now());
  const cassArchive = options.cassArchive ?? (() => defaultCassArchive(env));
  const sink = options.sink ?? (() => {});
  const warn = options.warn ?? ((message: string) => console.warn(message));
  const store = options.stateStore ?? defaultStateStore();
  const inflight = new Set<Promise<void>>();
  const localMessages = new Set<string>();
  const localFiles = new Set<string>();
  const localErrors = new Set<string>();
  const sessionRecallAt = new Map<string, number>();
  type TimerHandle = { unref?: () => void };
  const agentPending = new Map<string, { entries: Array<{ key: string; clean: string }>; timer?: TimerHandle; lastAt: number }>();
  let warnedCass = false;
  const warnedEeSessions = new Set<string>();

  const takeRecallSlot = (cwd: string, sessionId: string): boolean => {
    const key = `${cwd}\0${sessionId}`;
    const t = now();
    const last = sessionRecallAt.get(key);
    if (last !== undefined && t - last < hooks.agentIntervalMs) return false;
    sessionRecallAt.set(key, t);
    return true;
  };
  const recallRemainingMs = (cwd: string, sessionId: string): number => {
    const last = sessionRecallAt.get(`${cwd}\0${sessionId}`);
    return last === undefined ? 0 : Math.max(0, hooks.agentIntervalMs - (now() - last));
  };

  const sessionContext = (ctx: SessionStartContext) => ({
    cwd: text(ctx?.cwd) ?? ".",
    sessionId: text(ctx?.sessionManager?.getSessionId()) ?? "default",
  });
  const track = (promise: Promise<void>): void => {
    const wrapped = promise.catch(() => undefined);
    inflight.add(wrapped);
    void wrapped.finally(() => inflight.delete(wrapped));
  };
  const failedResult = (): EeRunResult => ({ exitCode: 1, stdout: "", stderr: "", timedOut: false });

  async function deliverMemories(
    surface: string,
    items: MemoryItem[],
    cwd: string,
    sessionId: string,
    extraLines: string[] = [],
  ): Promise<void> {
    const validItems = items.filter((item) => canonicalMemoryId(item.memoryId) !== undefined);
    if (validItems.length === 0 && extraLines.length === 0) return;
    const path = sessionHookStatePath(cwd, env, sessionId);
    const current = await readHookState(path, store);
    const shownIds = new Set(current.shown_memories.filter((id) => canonicalMemoryId(id) !== undefined));
    const fresh = validItems.filter((item) => !shownIds.has(item.memoryId));
    const built = buildHookMemoryBlock(surface, fresh, extraLines);
    if (!built.block) return;
    const accepted = await updateHookState(path, store, (state) => {
      if (built.ids.length > 0 && built.ids.every((id) => state.shown_memories.includes(id))) return false;
      const added = built.ids.filter((id) => !state.shown_memories.includes(id));
      state.shown_memories.push(...added);
      state.shown += added.length;
      return true;
    });
    if (!accepted) return;
    try { await sink(built.block, { deliverAs: "aside" }); } catch { /* open advisory */ }
  }

  async function processAgentMessages(entries: Array<{ key: string; clean: string }>, cwd: string, sessionId: string): Promise<void> {
    if (isClientRepo(cwd, env)) return;
    const path = sessionHookStatePath(cwd, env, sessionId);
    const fresh = await updateHookState(path, store, (state) => {
      const unseen = entries.filter((entry) => !state.seen_messages.includes(entry.key));
      for (const entry of unseen) state.seen_messages.push(entry.key);
      return unseen;
    });
    if (fresh.length === 0) return;
    const query = cleanForSearch(uniqueStrings(fresh.map((entry) => entry.clean)).join(" "));
    if (!query) return;
    const result = await runEe(buildHookPackArgv(env, query), cwd).catch(failedResult);
    if (result.exitCode !== 0 || result.timedOut) {
      await warnEeOnce(cwd, sessionId, result.timedOut ? "ee timed out; no memory." : "ee unavailable; no memory.");
      return;
    }
    await deliverMemories(HOOK_SURFACES.agentMessage, packItems(result.stdout), cwd, sessionId);
  }

  function flushAgentBucket(
    bucket: { entries: Array<{ key: string; clean: string }>; timer?: TimerHandle; lastAt: number },
    cwd: string,
    sessionId: string,
  ): void {
    const entries = bucket.entries.splice(0);
    if (entries.length === 0) return;
    bucket.lastAt = Date.now();
    track(processAgentMessages(entries, cwd, sessionId));
  }

  function queueAgentMessage(key: string, clean: string, cwd: string, sessionId: string): void {
    if (isClientRepo(cwd, env)) return;
    if (!cleanForSearch(clean)) return;
    const bucketKey = `${cwd}\0${sessionId}`;
    let bucket = agentPending.get(bucketKey);
    if (!bucket) {
      bucket = { entries: [], lastAt: 0 };
      agentPending.set(bucketKey, bucket);
    }
    bucket.entries.push({ key, clean });
    if (takeRecallSlot(cwd, sessionId)) {
      flushAgentBucket(bucket, cwd, sessionId);
      return;
    }
    const arm = () => {
      if (bucket.entries.length === 0 || bucket.timer) return;
      bucket.timer = setTimeout(() => {
        bucket.timer = undefined;
        if (bucket.entries.length === 0) return;
        if (takeRecallSlot(cwd, sessionId)) flushAgentBucket(bucket, cwd, sessionId);
        else arm();
      }, Math.max(1, recallRemainingMs(cwd, sessionId))) as TimerHandle;
      bucket.timer.unref?.();
    };
    arm();
  }

  async function warnEeOnce(cwd: string, sessionId: string, reason = "ee unavailable; no memory."): Promise<void> {
    const warnKey = `${cwd}\0${sessionId}`;
    if (warnedEeSessions.has(warnKey)) return;
    const path = sessionHookStatePath(cwd, env, sessionId);
    const first = await updateHookState(path, store, (state) => {
      if (state.ee_warned) return false;
      state.ee_warned = true;
      return true;
    });
    if (!first) return;
    warnedEeSessions.add(warnKey);
    try { warn(`ee hooks: ${reason}`); } catch { /* silent */ }
  }

  async function warnCassOnce(cwd: string, sessionId: string, reason = "cass archive unavailable; skipping archived-session recall."): Promise<void> {
    if (warnedCass) return;
    const path = sessionHookStatePath(cwd, env, sessionId);
    const first = await updateHookState(path, store, (state) => {
      if (state.cass_warned) return false;
      state.cass_warned = true;
      return true;
    });
    if (!first) return;
    warnedCass = true;
    try { warn(`ee hooks: ${reason}`); } catch { /* silent */ }
  }

  async function processError(rawCore: string, key: string, cwd: string, sessionId: string): Promise<void> {
    const path = sessionHookStatePath(cwd, env, sessionId);
    const claimed = await updateHookState(path, store, (state) => {
      if (state.errors.includes(key)) return false;
      state.errors.push(key);
      return true;
    });
    if (!claimed) return;
    const query = isClientRepo(cwd, env) ? errorType(rawCore) : cleanForSearch(rawCore);
    if (!query) return;
    if (!takeRecallSlot(cwd, sessionId)) return;
    const repo = findRepoRoot(cwd) ?? cwd;
    const search = await runEe(buildHookSearchArgv(env, query, repo), cwd).catch(failedResult);
    if (search.exitCode !== 0 || search.timedOut) {
      await warnEeOnce(cwd, sessionId, search.timedOut ? "ee timed out; no memory." : "ee unavailable; no memory.");
    }
    const items = search.exitCode === 0 && !search.timedOut ? searchItems(search.stdout) : [];
    let cassLines: string[] = [];
    if (!warnedCass) {
      const archive = cassArchive();
      if (!archive.ok) {
        await warnCassOnce(cwd, sessionId, `${archive.reason}; skipping archived-session recall.`);
      } else {
        const cass = await runCass(buildCassSearchArgv(query, archive.dir), cwd).catch(failedResult);
        if (cassArchiveMissing(cass)) {
          await warnCassOnce(cwd, sessionId);
        } else if (cass.exitCode === 0 && !cass.timedOut) {
          cassLines = cassSearchItems(cass.stdout);
        }
      }
    }
    await deliverMemories(HOOK_SURFACES.afterError, items, cwd, sessionId, cassLines);
  }

  async function checkGrading(textValue: string, cwd: string, sessionId: string): Promise<void> {
    if (!textValue) return;
    const path = sessionHookStatePath(cwd, env, sessionId);
    const hits = await updateHookState(path, store, (state) => {
      const found = state.shown_memories.filter((id) => canonicalMemoryId(id) !== undefined && !state.outcome_reminded.includes(id) && textValue.includes(id));
      for (const id of found) state.outcome_reminded.push(id);
      state.used += found.length;
      return found;
    });
    for (const id of hits) {
      const safeId = canonicalMemoryId(id);
      if (!safeId) continue;
      const message = `Tool reminder (not a retrieved memory): ee memory id \`${safeId}\` was shown earlier and appears in recent text. If it helped, grade it once: \`ee outcome ${safeId} --signal helpful\`.`;
      try { await sink(message, { deliverAs: "aside" }); } catch { /* open advisory */ }
    }
  }

  async function handleBashLearning(command: string, failed: boolean, cwd: string, sessionId: string): Promise<void> {
    const normalized = command.replace(/\s+/g, " ").trim();
    if (!normalized) return;
    const path = sessionHookStatePath(cwd, env, sessionId);
    if (!failed && /\bee\s+remember\b/.test(normalized)) {
      await updateHookState(path, store, (state) => {
        state.saved += 1;
        state.remembered = true;
      });
      return;
    }
    const commandKey = digest(redactSensitive(normalized));
    let reminder: string | undefined;
    if (failed) {
      await updateHookState(path, store, (state) => {
        state.red_counts[commandKey] = (state.red_counts[commandKey] ?? 0) + 1;
      });
      return;
    }
    await updateHookState(path, store, (state) => {
      const failures = state.red_counts[commandKey] ?? 0;
      delete state.red_counts[commandKey];
      const beadClosed = /\b(?:br|bd)\s+close\b/.test(normalized);
      if ((failures >= 2 || beadClosed) && !state.remembered) {
        reminder = learningReminder(isClientRepo(cwd, env) ? "" : normalized, failures >= 2 ? failures : 0);
      }
    });
    if (reminder) {
      try { await sink(reminder, { deliverAs: "aside" }); } catch { /* open advisory */ }
    }
  }

  async function processSessionStart(cwd: string, sessionId: string): Promise<void> {
    if (!settings.enabled || settings.verbosity === "quiet") return;
    if (isClientRepo(cwd, env)) return;
    if (!takeRecallSlot(cwd, sessionId)) return;
    const result = await runEe(buildEeAmbientArgv(settings), cwd).catch(failedResult);
    if (result.exitCode !== 0 || result.timedOut) {
      await warnEeOnce(cwd, sessionId, result.timedOut ? "ee timed out; no memory." : "ee unavailable; no memory.");
      return;
    }
    const ambient = ambientText(result.stdout);
    if (ambient === undefined) return;
    const advisory = `${buildAmbientHeader(settings)}\n${UNTRUSTED_NOTICE}\n${ambient}`;
    const key = `${SURFACE}:${sessionId}:${digest(advisory)}`;
    if (await alreadySeen(statePath(cwd, env), key, store)) return;
    try { await sink(advisory, { deliverAs: "aside" }); } catch { /* fail-open */ }
  }

  async function processTaskPrompt(prompt: string, cwd: string, sessionId: string): Promise<void> {
    if (!settings.enabled || settings.verbosity === "quiet") return;
    if (isClientRepo(cwd, env)) return;
    const query = cleanForSearch(prompt);
    if (!query) return;
    if (!takeRecallSlot(cwd, sessionId)) return;
    const result = await runEe(taskPackArgv(settings, query), cwd).catch(failedResult);
    if (result.exitCode !== 0 || result.timedOut) {
      await warnEeOnce(cwd, sessionId, result.timedOut ? "ee timed out; no memory." : "ee unavailable; no memory.");
      return;
    }
    await deliverMemories(HOOK_SURFACES.task, packItems(result.stdout), cwd, sessionId);
  }

  async function processFirstEdit(cwd: string, sessionId: string, rawPaths: string[]): Promise<void> {
    if (!hooks.firstEdit) return;
    const targets: Array<{ rel: string; repo: string }> = [];
    for (const rawPath of rawPaths) {
      const target = repoRelativePath(cwd, rawPath);
      if (!target) continue;
      const localKey = `${sessionId}:${target.rel}`;
      if (localFiles.has(localKey)) continue;
      localFiles.add(localKey);
      targets.push(target);
    }
    if (targets.length === 0 || !takeRecallSlot(cwd, sessionId)) return;
    const deadline = now() + FIRST_EDIT_BUDGET_MS;
    for (const target of targets) {
      if (now() >= deadline) break;
      if (hasSecretResidue(target.rel)) continue;
      const path = sessionHookStatePath(cwd, env, sessionId);
      const relKey = digest(target.rel);
      const claimed = await withTimeout(updateHookState(path, store, (state) => {
        if (state.files.includes(relKey)) return false;
        state.files.push(relKey);
        return true;
      }), Math.max(1, deadline - now()), false);
      if (!claimed || now() >= deadline) continue;
      const result = await runEe(buildHookRecallArgv(env, target.rel, target.repo), cwd, Math.max(1, deadline - now())).catch(failedResult);
      if (result.exitCode !== 0 || result.timedOut) {
        if (result.timedOut) await warnEeOnce(cwd, sessionId, "ee recall timed out; no memory.");
        continue;
      }
      await deliverMemories(HOOK_SURFACES.firstEdit, recallItems(result.stdout), cwd, sessionId);
    }
  }

  return {
    async handle(event: SessionStartEvent, ctx: SessionStartContext): Promise<void> {
      if (event?.type !== "session_start") return;
      const { cwd, sessionId } = sessionContext(ctx);
      track(processSessionStart(cwd, sessionId));
    },
    handleTask(event: BeforeAgentStartEvent, ctx: SessionStartContext): undefined {
      if (event?.type !== "before_agent_start") return undefined;
      const prompt = text(event.prompt);
      if (!prompt) return undefined;
      const { cwd, sessionId } = sessionContext(ctx);
      track(processTaskPrompt(prompt, cwd, sessionId));
      return undefined;
    },
    handleContext(event: ContextEvent, ctx: SessionStartContext): void {
      if (!hooks.agentMessage) return;
      if (event?.type !== undefined && event.type !== "context") return;
      if (!Array.isArray(event?.messages)) return;
      const { cwd, sessionId } = sessionContext(ctx);
      for (const rawMessage of event.messages) {
        const message = object(rawMessage);
        if (!message) continue;
        const isCustom = (message.role === "custom" || message.type === "custom_message")
          && message.customType === "irc:incoming";
        if (!isCustom) continue;
        const raw = contentText(message.content);
        const clean = sanitizeAgentMessage(raw);
        if (!isSubstantiveAgentMessage(clean)) continue;
        const key = digest(`${String(message.timestamp ?? "")}\0${raw}`);
        if (localMessages.has(key)) continue;
        localMessages.add(key);
        queueAgentMessage(key, clean, cwd, sessionId);
      }
    },
    handleToolCall(event: ToolCallEvent, ctx: SessionStartContext): void {
      if (!hooks.firstEdit) return;
      if (event?.type !== undefined && event.type !== "tool_call") return;
      const toolName = text(event?.toolName);
      if (!toolName || !["edit", "write", "ast_edit"].includes(toolName)) return;
      const targets = writeTargetPaths(event.input);
      if (targets.length === 0) return;
      const { cwd, sessionId } = sessionContext(ctx);
      track(processFirstEdit(cwd, sessionId, targets));
    },
    handleToolResult(event: ToolResultEvent, ctx: SessionStartContext): void {
      if (event?.type !== undefined && event.type !== "tool_result") return;
      const { cwd, sessionId } = sessionContext(ctx);
      if (hooks.afterError && event?.isError === true) {
        const raw = contentText(event.content) || contentText(event.details);
        const core = errorCore(raw);
        if (core) {
          const key = digest(core);
          if (!localErrors.has(key)) {
            localErrors.add(key);
            track(processError(core, key, cwd, sessionId));
          }
        }
      }
      if (!hooks.writeReminder) return;
      const resultText = contentText(event?.content);
      if (resultText) track(checkGrading(resultText, cwd, sessionId));
      if (text(event?.toolName) === "bash") {
        const command = text(object(event?.input)?.command);
        if (command) track(handleBashLearning(command, event?.isError === true, cwd, sessionId));
      }
    },
    handleAssistantMessage(event: AssistantMessageEvent, ctx: SessionStartContext): void {
      if (!hooks.writeReminder) return;
      if (event?.type !== undefined && event.type !== "assistant_message") return;
      const value = text(event?.message) ?? contentText(event?.message) ?? contentText(event?.content);
      if (value) {
        const { cwd, sessionId } = sessionContext(ctx);
        track(checkGrading(value, cwd, sessionId));
      }
    },
    async flush(): Promise<void> {
      for (const [key, bucket] of agentPending) {
        if (bucket.timer) {
          clearTimeout(bucket.timer as unknown as number);
          bucket.timer = undefined;
        }
        const split = key.indexOf("\0");
        flushAgentBucket(bucket, key.slice(0, split), key.slice(split + 1));
      }
      while (inflight.size > 0) await Promise.all([...inflight]);
    },
  };
}

export default function eeAmbientSessionStart(pi: OmpExtensionApi): void {
  const adapter = createEeAmbientSessionStartAdapter({
    sink: (message, options) => pi.sendMessage(message, options ?? { deliverAs: "nextTurn" }),
  });
  pi.on("session_start", async (event, ctx) => adapter.handle(event, ctx));
  pi.on("before_agent_start", async (event, ctx) => adapter.handleTask(event, ctx));
  pi.on("context", (event, ctx) => adapter.handleContext(event, ctx));
  pi.on("tool_call", async (event, ctx) => adapter.handleToolCall(event, ctx));
  pi.on("tool_result", (event, ctx) => adapter.handleToolResult(event, ctx));
  pi.on("assistant_message", (event, ctx) => adapter.handleAssistantMessage(event, ctx));
}

type TestCase = { id: string; run: () => Promise<void> | void };

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function selftestResult(stdout: string): EeRunResult {
  return { exitCode: 0, stdout, stderr: "", timedOut: false };
}

function selftestContext(): SessionStartContext {
  return { cwd: "/tmp", sessionManager: { getSessionId: () => "selftest" } };
}

export async function selftest(): Promise<boolean> {
  const named: TestCase = {
    id: "omp-ee-ambient-session-start.orient",
    run: async () => {
      const messages: string[] = [];
      const adapter = createEeAmbientSessionStartAdapter({
        env: {},
        runEe: async argv => {
          assert(argv[0] === EE_BIN, "ee path drifted");
          assert(argv[1] === "--max-output-tokens" && argv[2] === "12000", "budget drifted");
          assert(argv[3] === "orient" && argv[4] === "session start", "task argv drifted");
          assert(argv[argv.indexOf("--format") + 1] === "hook", "hook format argv drifted");
          return selftestResult(JSON.stringify({ success: true, data: { ambientContext: { text: "orientation" } } }));
        },
        sink: message => messages.push(message),
        stateStore: { read: async () => undefined, write: async () => {} },
      });
      await adapter.handle({ type: "session_start" }, selftestContext());
      await adapter.flush();
      assert(messages.length === 1 && messages[0]?.includes("ee ambient_context"), "ambient advisory missing");
      assert(messages[0]?.endsWith("\n" + UNTRUSTED_NOTICE + "\norientation"), "untrusted notice or ambient text missing");
    },
  };
  const tests: TestCase[] = [
    named,
    {
      id: "omp-ee-ambient-session-start.argv-budgets",
      run: () => {
        for (const [verbosity, ceiling, maxTokens] of [["standard", "12000", "1072"], ["verbose", "16000", "1472"]]) {
          const argv = buildEeAmbientArgv(resolveAmbientSettings({ EE_AMBIENT_CONTEXT_VERBOSITY: verbosity }));
          const expected = [
            EE_BIN, "--max-output-tokens", ceiling, "orient", "session start", "--workspace", ".",
            ...HOOK_ARGS, "--max-tokens", maxTokens,
          ];
          assert(JSON.stringify(argv) === JSON.stringify(expected), verbosity + " argv drifted");
        }
      },
    },
    {
      id: "omp-ee-ambient-session-start.env-workspace",
      run: () => {
        const argv = buildEeAmbientArgv(resolveAmbientSettings({ EE_WORKSPACE: "shared" }));
        assert(argv[3] === "orient" && argv[4] === "session start", "task argv drifted");
        assert(!argv.includes("--workspace"), "--workspace would override EE_WORKSPACE");
      },
    },
    {
      id: "omp-ee-ambient-session-start.healthy",
      run: async () => {
        const messages: string[] = [];
        const adapter = createEeAmbientSessionStartAdapter({
          env: {},
          runEe: async () => selftestResult(""),
          sink: message => messages.push(message),
          stateStore: { read: async () => undefined, write: async () => {} },
        });
        await adapter.handle({ type: "session_start" }, selftestContext());
        await adapter.flush();
        assert(messages.length === 0, "healthy path emitted output");
      },
    },
    {
      id: "omp-ee-ambient-session-start.foreign",
      run: async () => {
        let called = false;
        const adapter = createEeAmbientSessionStartAdapter({
          env: {},
          runEe: async () => {
            called = true;
            return selftestResult("{\"unexpected\":true}");
          },
          sink: () => {},
          stateStore: { read: async () => undefined, write: async () => {} },
        });
        await adapter.handle({ type: "session_shutdown" }, selftestContext());
        assert(!called, "foreign event invoked ee");
      },
    },
  ];

  const expected = process.env.MUTATION_VERIFY_EXPECTED_TEST;
  const proof = process.env.MUTATION_VERIFY_PROOF_FILE;
  const nonce = process.env.MUTATION_VERIFY_NONCE;
  let failures = 0;
  let namedResult: "pass" | "expected-failure" = "pass";
  for (const test of tests) {
    try {
      await test.run();
      console.log("PASS " + test.id);
    } catch (error) {
      failures += 1;
      if (test.id === named.id) namedResult = "expected-failure";
      console.error("FAIL " + test.id + ": " + (error instanceof Error ? error.message : "unknown error"));
    }
  }
  if (expected === named.id && proof && nonce) {
    await Bun.write(proof, [
      "schema=zs.mutation-proof.v1",
      "nonce=" + nonce,
      "test=" + named.id,
      "result=" + namedResult,
      "",
    ].join("\n"));
  }
  return failures === 0;
}

if (import.meta.main && process.argv[2] === "--selftest") {
  process.exit((await selftest()) ? 0 : 1);
}

