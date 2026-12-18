import { afterAll, expect, test } from "bun:test";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { cachedOmpPackage, ensureOmpSource, ompSourceCacheRoot } from "../../src/omp-source-cache.ts";

const PRIMARY = "stencil/deepseek/deepseek-v4.1-flash";
const RESERVE = "reserve/deepseek-v4.1-flash";
const RESERVE_ID = "deepseek-v4.1-flash";
// 19.8 is the first release whose pi-ai ships the built-in stencil usage provider.
const STENCIL_MIN = [19, 8, 0] as const;
const PINNED_SOURCE = "19.8.2";

const tempDirs: string[] = [];
afterAll(() => {
	for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
	cleanupAllOwnedTmp();
});

// The omp modules are loaded from the runtime-selected version source (the kit cache, or OMP_SRC),
// so static imports cannot name them. The stencil provider first appeared in 19.8.
function compareVersion(a: readonly number[], b: readonly number[]): number {
	for (let i = 0; i < 3; i++) {
		const d = (a[i] ?? 0) - (b[i] ?? 0);
		if (d !== 0) return d;
	}
	return 0;
}

function hasStencilSource(src: string): boolean {
	return existsSync(join(src, "usage", "stencil.ts"));
}

function resolveOmpPackages(): { codingAgentSrc: string; piAiSrc: string } {
	const explicit = process.env.OMP_SRC;
	if (explicit && hasStencilSource(join(explicit, "..", "pi-ai", "src"))) {
		// OMP_SRC points at pi-coding-agent/src; pi-ai sits beside it.
		const pkgRoot = join(explicit, "..");
		return { codingAgentSrc: explicit, piAiSrc: join(pkgRoot, "..", "pi-ai", "src") };
	}
	const root = ompSourceCacheRoot(process.env);
	if (root && existsSync(root)) {
		const versions = readdirSync(root)
			.filter(name => /^\d+\.\d+\.\d+$/.test(name))
			.map(name => ({ name, parts: name.split(".").map(Number) }))
			.filter(entry => compareVersion(entry.parts, STENCIL_MIN) >= 0)
			.sort((a, b) => compareVersion(b.parts, a.parts));
		for (const entry of versions) {
			const pkg = cachedOmpPackage(entry.name, process.env);
			if (!pkg || !existsSync(join(pkg, "src", "usage", "stencil.ts"))) continue;
			const piAi = join(pkg, "..", "pi-ai", "src");
			if (!existsSync(join(piAi, "usage", "stencil.ts"))) continue;
			return { codingAgentSrc: join(pkg, "src"), piAiSrc: piAi };
		}
	}
	const pkg = ensureOmpSource(PINNED_SOURCE, process.env);
	return { codingAgentSrc: join(pkg, "src"), piAiSrc: join(pkg, "..", "pi-ai", "src") };
}

interface UsageLimitLike {
	status?: string;
	amount?: { usedFraction?: number; remainingFraction?: number };
}
interface UsageReportLike {
	limits: UsageLimitLike[];
}
interface UsageProviderLike {
	id: string;
	fetchUsage(params: unknown, ctx: unknown): Promise<UsageReportLike | null>;
}
interface SettingsLike {
	getStorage(): unknown;
}
interface ModelLike {
	provider: string;
	id: string;
	api: string;
	baseUrl: string;
}
interface ModelRegistryLike {
	find(provider: string, modelId: string): ModelLike | undefined;
	getError(): unknown;
}
interface AuthStorageLike {
	credentials: { set(provider: string, credential: Record<string, unknown>): Promise<void> };
	health: { model(provider: string, options: Record<string, unknown>): Promise<{ state: string }> };
	close(): void;
}
interface SessionEventLike {
	type: string;
	from?: string;
	to?: string;
	role?: string;
	reason?: string;
	model?: string;
}
interface ModelChangeRecord {
	selector: string;
	role: string;
	fallback?: { from: string; trigger: string; reason: string };
}
interface AssistantMessageLike {
	role: "assistant";
	content: { type: "text"; text: string }[];
	api: string;
	provider: string;
	model: string;
	usage: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		totalTokens: number;
		cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
	};
	stopReason: "stop" | "error";
	errorStatus?: number;
	errorMessage?: string;
	errorId?: number;
	timestamp: number;
}
interface UsageConfirmationLike {
	from: string;
	to: string;
	remainingPercent: number | undefined;
}
type Confirmer = (confirmation: UsageConfirmationLike, signal: AbortSignal) => Promise<boolean>;
interface TurnRecoveryLike {
	maybeApplyUsageAwareFallback(signal: AbortSignal, confirmer?: Confirmer): Promise<boolean>;
	handleRetryableError(message: AssistantMessageLike): Promise<boolean>;
	onAssistantSettledSuccessfully(message: AssistantMessageLike): Promise<void>;
}
interface TurnRecoveryHostLike {
	agent: {
		state: { messages: unknown[]; systemPrompt: unknown[]; tools: unknown[] };
		wireTools: { tools: unknown[] };
		replaceMessages(messages: unknown[]): void;
		appendMessage(message: unknown): void;
	};
	sessionManager: {
		getLastModelChangeRole(): string | undefined;
		getBranch(): unknown[];
		getBranchView(): unknown[];
		getSessionId(): string;
		appendModelChange(selector: string, role: string, extra: { fallback: { from: string; trigger: string; reason: string } }): void;
	};
	persistedAssistantEntryId(): undefined;
	settings: SettingsLike;
	modelRegistry: ModelRegistryLike;
	configWarnings: string[];
	model(): ModelLike | undefined;
	contextFitsModel(model: ModelLike): boolean;
	textOutputCommitted(): boolean;
	thinkingLevel(): undefined;
	configuredThinkingLevel(): undefined;
	setThinkingLevel(level: undefined): void;
	thinkingLevelCeiling(model: ModelLike): undefined;
	isDisposed(): boolean;
	isStreaming(): boolean;
	isCompacting(): boolean;
	abortInProgress(): boolean;
	streamingEditAbortTriggered(): boolean;
	promptGeneration(): number;
	promptSequence(): number;
	sessionId(): string;
	emitSessionEvent(event: SessionEventLike): Promise<void>;
	scheduleAgentContinue(): void;
	waitForSessionMessagePersistence(message: unknown): Promise<void>;
	appendSessionMessage(message: unknown): void;
	sessionMessageAlreadyPersisted(message: unknown): boolean;
	setModelWithProviderSessionReset(model: ModelLike): Promise<void>;
	resolveActiveEditMode(): string;
	reconcileHead(): Promise<void>;
	forceHeadFold(): Promise<void>;
	resetCurrentResponsesProviderSession(): void;
	maybeAutoRedeemReset(): Promise<{ restored: boolean }>;
	runAutoCompaction(): Promise<{ continuationScheduled: boolean }>;
	shakeForRequestBodyReadTimeout(generation: number): Promise<boolean>;
	withBashBranchTransition<T>(operation: () => T): T;
}

const { codingAgentSrc, piAiSrc } = resolveOmpPackages();
const turnRecoveryMod = await import(join(codingAgentSrc, "session", "turn-recovery.ts"));
const authStorageMod = await import(join(codingAgentSrc, "session", "auth-storage.ts"));
const settingsMod = await import(join(codingAgentSrc, "config", "settings.ts"));
const modelRegistryMod = await import(join(codingAgentSrc, "config", "model-registry.ts"));
const registryMod = await import(join(piAiSrc, "usage", "registry.ts"));
const stencilMod = await import(join(piAiSrc, "usage", "stencil.ts"));
const flagsMod = await import(join(piAiSrc, "error", "flags.ts"));

const TurnRecovery = turnRecoveryMod.TurnRecovery as new (host: TurnRecoveryHostLike) => TurnRecoveryLike;
const AuthStorage = authStorageMod.AuthStorage as {
	create(dbPath: string, options?: Record<string, unknown>): Promise<AuthStorageLike>;
};
const Settings = settingsMod.Settings as { isolated(overrides: Record<string, unknown>): SettingsLike };
const ModelRegistry = modelRegistryMod.ModelRegistry as new (
	authStorage: AuthStorageLike,
	modelsPath?: string,
	options?: { settings?: SettingsLike },
) => ModelRegistryLike;
const defaultUsageProvider = registryMod.defaultUsageProvider as (provider: string) => UsageProviderLike | undefined;
const stencilUsageProvider = stencilMod.stencilUsageProvider as UsageProviderLike;
const classifyMessage = flagsMod.classifyMessage as (message: Record<string, unknown>) => number;
const Flag = flagsMod.Flag as { UsageLimit: number };
const hasFlag = flagsMod.is as (id: number, flag: number) => boolean;

interface GaugeWindow {
	usedFraction: number;
	resetsAt: number;
	state: "ok" | "warning" | "exhausted";
}

function usageBody(windows: { rolling5h: GaugeWindow; weekly7d: GaugeWindow }): unknown {
	const nowSec = Math.floor(Date.now() / 1000);
	return {
		workspaceId: "wrk_replay",
		plan: { status: "active", tier: "t3", name: "Max" },
		windows,
		planPeriodEnd: nowSec + 30 * 24 * 3600,
	};
}

const ASKED: string[] = [];

interface Fixture {
	dir: string;
	recovery: TurnRecoveryLike;
	authStorage: AuthStorageLike;
	model: ModelLike;
	events: SessionEventLike[];
	modelChanges: ModelChangeRecord[];
	urls: string[];
}

async function buildFixture(
	body: unknown,
	options: { fetchStatus?: number } = {},
): Promise<Fixture & { confirmations: UsageConfirmationLike[] }> {
	const dir = ownedTmp("passfallback-replay").path;
	tempDirs.push(dir);
	const modelsPath = join(dir, "models.yml");
	writeFileSync(
		modelsPath,
		[
			"providers:",
			"  stencil:",
			"    baseUrl: https://cloud.stencil.example/v1",
			"    api: openai-completions",
			"    models:",
			"      - id: deepseek/deepseek-v4.1-flash",
			"        cost: {input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0}",
			"  reserve:",
			"    baseUrl: https://reserve.example/v1",
			"    api: openai-completions",
			"    apiKey: reserve-replay-key",
			"    models:",
			"      - id: deepseek-v4.1-flash",
			"        cost: {input: 0.15, output: 0.6, cacheRead: 0, cacheWrite: 0}",
			"",
		].join("\n"),
	);

	const urls: string[] = [];
	const fakeFetch = async (input: string | URL | Request): Promise<Response> => {
		const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		urls.push(url);
		return new Response(JSON.stringify(body), {
			status: options.fetchStatus ?? 200,
			headers: { "content-type": "application/json", etag: '"replay-etag"' },
		});
	};

	// The plant replaces the injected usage-limit classifier (the stencil provider entry) with one
	// that never reports a limit. Without PLANT_CLASSIFIER_NOOP the resolver returns omp's own
	// provider unchanged, so product behavior is untouched.
	const plantNoop = process.env.PLANT_CLASSIFIER_NOOP === "1";
	const usageProviderResolver = (provider: string): UsageProviderLike | undefined => {
		const real = defaultUsageProvider(provider);
		if (provider !== "stencil" || !plantNoop) return real;
		return {
			...stencilUsageProvider,
			async fetchUsage(params, ctx) {
				const report = await stencilUsageProvider.fetchUsage(params, ctx);
				if (!report) return report;
				// Never report a usage limit: no windows means no exhausted verdict.
				return { ...report, limits: [] };
			},
		};
	};

	const authStorage = await AuthStorage.create(join(dir, "auth.db"), {
		usageFetch: fakeFetch,
		usageProviderResolver,
	});
	await authStorage.credentials.set("stencil", {
		type: "oauth",
		access: "replay-access-token",
		refresh: "replay-refresh-token",
		expires: Date.now() + 3_600_000,
		email: "pass@replay.invalid",
		accountId: "acct-replay",
	});

	const settings = Settings.isolated({
		"retry.modelFallback": true,
		"retry.fallbackOn": "usage-limit",
		"retry.usageAwareFallback": true,
		"retry.fallbackChains": { [PRIMARY]: [RESERVE] },
		"retry.baseDelayMs": 1,
	});
	const modelRegistry = new ModelRegistry(authStorage, modelsPath, { settings });
	const primary = modelRegistry.find("stencil", "deepseek/deepseek-v4.1-flash");
	if (!primary) throw new Error(`models.yml did not register ${PRIMARY}: ${JSON.stringify(modelRegistry.getError())}`);
	const model = primary;

	const events: SessionEventLike[] = [];
	const modelChanges: ModelChangeRecord[] = [];
	let current: ModelLike = model;

	const host: TurnRecoveryHostLike = {
		agent: {
			state: { messages: [], systemPrompt: [], tools: [] },
			wireTools: { tools: [] },
			replaceMessages() {},
			appendMessage() {},
		},
		sessionManager: {
			getLastModelChangeRole: () => undefined,
			getBranch: () => [],
			getBranchView: () => [],
			getSessionId: () => "replay-session",
			appendModelChange: (selector, role, extra) => {
				modelChanges.push({ selector, role, ...extra });
			},
		},
		persistedAssistantEntryId: () => undefined,
		settings,
		modelRegistry,
		configWarnings: [],
		model: () => current,
		contextFitsModel: () => true,
		textOutputCommitted: () => true,
		thinkingLevel: () => undefined,
		configuredThinkingLevel: () => undefined,
		setThinkingLevel: () => {},
		thinkingLevelCeiling: () => undefined,
		isDisposed: () => false,
		isStreaming: () => false,
		isCompacting: () => false,
		abortInProgress: () => false,
		streamingEditAbortTriggered: () => false,
		promptGeneration: () => 0,
		promptSequence: () => 0,
		sessionId: () => "replay-session",
		emitSessionEvent: async event => {
			ASKED.push(event.type);
			events.push(event);
		},
		scheduleAgentContinue: () => {},
		waitForSessionMessagePersistence: async () => {},
		appendSessionMessage: () => {},
		sessionMessageAlreadyPersisted: () => false,
		setModelWithProviderSessionReset: async next => {
			current = next;
		},
		resolveActiveEditMode: () => "hashline",
		reconcileHead: async () => {},
		forceHeadFold: async () => {},
		resetCurrentResponsesProviderSession: () => {},
		maybeAutoRedeemReset: async () => ({ restored: false }),
		runAutoCompaction: async () => ({ continuationScheduled: false }),
		shakeForRequestBodyReadTimeout: async () => false,
		withBashBranchTransition: operation => operation(),
	};

	const confirmations: UsageConfirmationLike[] = [];
	const recovery = new TurnRecovery(host);
	return {
		dir,
		recovery,
		authStorage,
		model,
		events,
		modelChanges,
		urls,
		confirmations,
	};
}

function happyText(model: ModelLike): AssistantMessageLike {
	return {
		role: "assistant",
		content: [{ type: "text", text: "reserve answered" }],
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

test("PASSFALLBACK-REPLAY: exhausted weekly7d gauge switches once to the reserve model", async () => {
	const nowSec = Math.floor(Date.now() / 1000);
	const fixture = await buildFixture(
		usageBody({
			rolling5h: { usedFraction: 0.1, resetsAt: nowSec + 3600, state: "ok" },
			weekly7d: { usedFraction: 1, resetsAt: nowSec + 86400, state: "exhausted" },
		}),
	);
	const signal = new AbortController().signal;

	const switched = await fixture.recovery.maybeApplyUsageAwareFallback(signal, async () => false);

	expect(switched).toBe(true);
	expect(fixture.urls.length).toBe(1);
	expect(fixture.urls[0].endsWith("/v1/usage")).toBe(true);

	const applied = fixture.events.filter(event => event.type === "retry_fallback_applied");
	expect(applied.length).toBe(1);
	expect(applied[0].from).toBe(PRIMARY);
	expect(applied[0].to).toBe(RESERVE);
	expect(applied[0].reason).toContain("Usage preflight");

	expect(fixture.modelChanges.length).toBe(1);
	const change = fixture.modelChanges[0];
	expect(change.selector).toBe(RESERVE);
	expect(change.role).toBe("fallback");
	expect(change.fallback?.from).toBe(PRIMARY);
	// omp records the preflight cause as `usage-preflight`; `fallbackOn: usage-limit` is the admission gate.
	expect(change.fallback?.trigger).toBe("usage-preflight");
	expect(change.fallback?.reason).toContain("Usage preflight");

	await fixture.recovery.onAssistantSettledSuccessfully(happyText(change.selector === RESERVE ? { ...fixture.model, provider: "reserve", id: RESERVE_ID } : fixture.model));
	const succeeded = fixture.events.filter(event => event.type === "retry_fallback_succeeded");
	expect(succeeded.length).toBe(1);
	expect(succeeded[0].model).toBe(RESERVE);
	fixture.authStorage.close();
});

test("PASSFALLBACK-NOSWITCH: ok weekly7d gauge is healthy and does not switch", async () => {
	const nowSec = Math.floor(Date.now() / 1000);
	const fixture = await buildFixture(
		usageBody({
			rolling5h: { usedFraction: 0.1, resetsAt: nowSec + 3600, state: "ok" },
			weekly7d: { usedFraction: 0.4, resetsAt: nowSec + 86400, state: "ok" },
		}),
	);
	const switched = await fixture.recovery.maybeApplyUsageAwareFallback(new AbortController().signal);

	expect(switched).toBe(false);
	expect(fixture.urls.length).toBe(1);
	expect(fixture.events.filter(event => event.type === "retry_fallback_applied").length).toBe(0);
	expect(fixture.modelChanges.length).toBe(0);
	expect(fixture.confirmations.length).toBe(0);
	fixture.authStorage.close();
});

test("PASSFALLBACK-NOSWITCH: a warning rolling5h gauge in the reserve asks the confirmer and does not switch unconfirmed", async () => {
	const nowSec = Math.floor(Date.now() / 1000);
	const fixture = await buildFixture(
		usageBody({
			rolling5h: { usedFraction: 0.92, resetsAt: nowSec + 3600, state: "warning" },
			weekly7d: { usedFraction: 0.4, resetsAt: nowSec + 86400, state: "ok" },
		}),
	);
	const switched = await fixture.recovery.maybeApplyUsageAwareFallback(
		new AbortController().signal,
		async confirmation => {
			fixture.confirmations.push(confirmation);
			return false;
		},
	);

	expect(switched).toBe(false);
	expect(fixture.confirmations.length).toBe(1);
	expect(fixture.confirmations[0].from).toBe(PRIMARY);
	expect(fixture.confirmations[0].to).toBe(RESERVE);
	expect(fixture.events.filter(event => event.type === "retry_fallback_applied").length).toBe(0);
	expect(fixture.modelChanges.length).toBe(0);
	fixture.authStorage.close();
});

test("PASSFALLBACK-NOSWITCH: a 429 carrying Flag.UsageLimit reaches the same reserve switch", async () => {
	const nowSec = Math.floor(Date.now() / 1000);
	const fixture = await buildFixture(
		usageBody({
			rolling5h: { usedFraction: 0.1, resetsAt: nowSec + 3600, state: "ok" },
			weekly7d: { usedFraction: 0.4, resetsAt: nowSec + 86400, state: "ok" },
		}),
	);
	const failed: AssistantMessageLike = {
		role: "assistant",
		content: [{ type: "text", text: "" }],
		api: fixture.model.api,
		provider: fixture.model.provider,
		model: fixture.model.id,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason: "error",
		errorStatus: 429,
		errorMessage: "429 usage limit reached for this account",
		timestamp: Date.now(),
	};

	const id = classifyMessage({
		api: failed.api,
		errorStatus: failed.errorStatus,
		errorMessage: failed.errorMessage,
	});
	expect(hasFlag(id, Flag.UsageLimit)).toBe(true);
	failed.errorId = id;

	const handled = await fixture.recovery.handleRetryableError(failed);

	expect(handled).toBe(true);
	const applied = fixture.events.filter(event => event.type === "retry_fallback_applied");
	expect(applied.length).toBe(1);
	expect(applied[0].from).toBe(PRIMARY);
	expect(applied[0].to).toBe(RESERVE);
	expect(applied[0].reason).toContain("429 usage limit reached for this account");
	expect(fixture.modelChanges.length).toBe(1);
	expect(fixture.modelChanges[0].fallback?.trigger).toBe("request-error");
	expect(fixture.modelChanges[0].fallback?.reason).toBe("429 usage limit reached for this account");
	fixture.authStorage.close();
});
