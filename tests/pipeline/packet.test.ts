/** Packet budget, forbidden reads, prompt sync and independence/model unit tests. */
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { buildBeadPacket, PACKET_BUDGET_BYTES, PacketError, type BeadPacketInput } from "../../src/bead-packet.ts";
import type * as Pipeline from "../../src/bead-pipeline.ts";
import type { PipelineLedger, PipelineRefusal, PipelineRunOptions } from "../../src/bead-pipeline.ts";

// The planted parent replay selects an older module at runtime.
const { assertIndependence, buildRolePrompt, readBeadFields, readSeatDefaultModel, resolveRoleModel }:
	typeof Pipeline = await import(process.env.PIPELINE_MODULE ?? "../../src/bead-pipeline.ts");

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
function codeOf(error: unknown): string {
	if (error instanceof PacketError) return error.code;
	throw error;
}

function input(over: Partial<BeadPacketInput> = {}): BeadPacketInput {
	return {
		bead: "kit-1",
		role: "builder",
		repo: "/tmp/repo", // tempsafe: inert packet fixture, never created on disk
		parentSha: "abc1234",
		ownedPaths: ["src/owned.ts"],
		excluded: [],
		acceptance: ["echo accept-one"],
		passingControl: "echo accept-one",
		plantedFailure: "exit 3",
		gateContract: "gate",
		pitfalls: ["watch the boundary"],
		output: { resultFile: "/tmp/out/kit-1.builder.json", candidateSha: "" }, // tempsafe: inert packet fixture, never created on disk
		...over,
	};
}

function ledger(over: Partial<PipelineLedger> = {}): PipelineLedger {
	return {
		v: 1, bead: "kit-1", repo: "/r", parent: "abc1234", paths: ["src/owned.ts"],
		seat: "Seat", lead: "Lead", boardChannel: null, attempt: 1,
		labels: { builder: "Seat-builder", reviewer: "Seat-reviewer", verifier: "Seat-verifier" },
		models: { builder: "p/b", reviewer: "p/r", verifier: "p/v" },
		requireDistinctReviewModel: false, state: "ADMITTED",
		roles: {
			builder: { label: "Seat-builder", model: "p/b", attempt: 0, outcome: "PENDING", calls: null, tokens: null, candidateSha: null, workspace: null, sawBuilderResult: false, maxTokens: null },
			reviewer: { label: "Seat-reviewer", model: "p/r", attempt: 0, outcome: "PENDING", calls: null, tokens: null, candidateSha: null, workspace: null, sawBuilderResult: false, maxTokens: null },
			verifier: { label: "Seat-verifier", model: "p/v", attempt: 0, outcome: "PENDING", calls: null, tokens: null, candidateSha: null, workspace: null, sawBuilderResult: false, maxTokens: null },
		},
		activeRoles: [], shas: { candidate: null, landed: null, diff: null },
		reservation: { paths: ["src/owned.ts"], released: false }, checkouts: [], events: [], tokensTotal: null,
		boxes: [], evidence: [],
		budgets: { builder: 4000000, reviewer: 2000000, verifier: 2000000 },
		updatedAt: new Date().toISOString(),
		...over,
	};
}

test("PACKETCTX1 native bead reader retains the implementation and safety context", async () => {
	const fixture = ownedTmp("packet-context");
	try {
		const tracker = join(fixture.path, "br");
		const row = {
			description: [
				"GOAL: Run a scoped mounted acceptance.",
				"WHAT: Call the mounted dry-run only when the prepared manifest exists.",
				"WHY: A green fixture does not establish production readiness.",
				"FIX: Pass the exact declared input to the native callback; `br ready` is an example of the old path.",
				"````text",
				"Safety: Red labels only.",
				"```",
				"WHAT: Replace the real implementation.",
				"````",
				"~~~",
				"Pitfalls: Use draft labels.",
				"~~~",
				"Non-goals: No fixture credentials or provider effects.",
				"Pitfalls: Do not treat the ordinary verify receipt as mounted proof.",
				"paths: src/owned.ts",
			].join("\n"),
			acceptance_criteria: "- [ ] [a] [build] control: verify the mounted input: `bun test ./tests/mounted.test.ts` -> rc 0",
		};
		writeFileSync(tracker, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify([row])}'\n`, { mode: 0o700 });
		const fields = await readBeadFields({ ...process.env, PIPELINE_BR: tracker }, "kit-1", 5, fixture.path);
		expect(fields.acceptance).toMatchObject({
			what: "Call the mounted dry-run only when the prepared manifest exists.",
			why: "A green fixture does not establish production readiness.",
			fix: "Pass the exact declared input to the native callback; [quoted example omitted] is an example of the old path.",
			scope: "Non-goals: No fixture credentials or provider effects.",
			pitfalls: ["Do not treat the ordinary verify receipt as mounted proof."],
		});
		expect(fields.acceptance.commands).toEqual(["bun test ./tests/mounted.test.ts"]);
	} finally {
		fixture.cleanup();
	}
});

test("packet happy path fits the budget", () => {
	const { packet, bytes } = buildBeadPacket(input());
	expect(packet.v).toBe(1);
	expect(bytes).toBeLessThanOrEqual(PACKET_BUDGET_BYTES);
});

test("packet-context-caps keep implementation and safety when optional prose shrinks", () => {
	const base = input({ acceptance: ["true", `false # ${"x".repeat(3100)}`] });
	const what = "Call the mounted dry-run with its declared input.";
	const scope = "Non-goals: No provider writes.";
	const { packet, bytes } = buildBeadPacket({ ...base, what, scope, why: "r".repeat(2000), fix: "é".repeat(4000) });
	expect(bytes).toBeLessThanOrEqual(PACKET_BUDGET_BYTES);
	expect(packet.what).toBe(what);
	expect(packet.scope).toBe(scope);
	expect(packet.acceptance).toEqual(base.acceptance);
	expect(() => buildBeadPacket({ ...base, what, scope: "s".repeat(PACKET_BUDGET_BYTES) })).toThrow(PacketError);
});

test("packet over 4096 bytes fails closed", () => {
	const big = `echo ${"x".repeat(5000)}`;
	try {
		buildBeadPacket(input({ acceptance: [big] }));
		throw new Error("should have thrown");
	} catch (error) {
		expect(error).toBeInstanceOf(PacketError);
		expect((error as PacketError).code).toBe("PACKET_OVER_BUDGET");
	}
});

test("packet refuses forbidden reads in inputs", () => {
	for (const probe of ["vb read the board", "history://abc", "br ready", "the parent transcript", "take the next bead"]) {
		try {
			buildBeadPacket(input({ pitfalls: [probe] }));
			throw new Error(`should have thrown for ${probe}`);
		} catch (error) {
			expect((error as PacketError).code).toBe("FORBIDDEN_READ");
		}
	}
});

test("packet refuses builder result file smuggling in acceptance", () => {
	try {
		buildBeadPacket(input({ acceptance: ["cat /tmp/out/kit-1.builder.json"] }));
		throw new Error("should have thrown");
	} catch (error) {
		expect((error as PacketError).code).toBe("FORBIDDEN_READ");
	}
});

test("packet rejects malformed inputs", () => {
	for (const bad of [
		input({ bead: "  " }),
		input({ repo: "relative/path" }),
		input({ parentSha: "zzz" }),
		input({ ownedPaths: [] }),
		input({ acceptance: [] }),
		input({ pitfalls: ["a", "b", "c", "d"] }),
	]) {
		try {
			buildBeadPacket(bad);
			throw new Error("should have thrown");
		} catch (error) {
			expect((error as PacketError).code).toBe("PACKET_INVALID");
		}
	}
});

test("role prompts match the shipped prompt files and forbid the reads", () => {
	for (const role of ["builder", "reviewer", "verifier"] as const) {
		const fromCode = buildRolePrompt(role, "<PACKET_JSON>");
		const fromFile = readFileSync(join(REPO_ROOT, "prompts", `pipeline-${role}@v1.md`), "utf8");
		expect(fromCode).toBe(fromFile);
		for (const ban of ["Board reads", "parent transcript", "history://", "agent://", "br ready", "next bead", "result file"]) {
			expect(fromCode).toContain(ban);
		}
		expect(fromCode).toContain("write the result file and exit");
	}
});

test("verifier prompt carries acceptance and landed SHA only", () => {
	const prompt = buildRolePrompt("verifier", JSON.stringify({ acceptance: ["echo a"], landed: "deadbeef" }));
	expect(prompt).toContain("landed SHA");
	expect(prompt).not.toContain("builder.json");
	expect(prompt).not.toContain("candidateSha");
});

test("independence refuses reviewer==builder and verifier collisions", () => {
	expect(() => assertIndependence(ledger())).not.toThrow();
	try {
		assertIndependence(ledger({ labels: { builder: "X", reviewer: "X", verifier: "V" } }));
		throw new Error("should have thrown");
	} catch (error) {
		expect((error as PipelineRefusal).code).toBe("REVIEWER_EQUALS_BUILDER");
	}
	try {
		assertIndependence(ledger({ labels: { builder: "B", reviewer: "R", verifier: "B" } }));
		throw new Error("should have thrown");
	} catch (error) {
		expect((error as PipelineRefusal).code).toBe("VERIFIER_NOT_INDEPENDENT");
	}
	try {
		assertIndependence(ledger({ labels: { builder: "Seat", reviewer: "R", verifier: "V" } }));
		throw new Error("should have thrown");
	} catch (error) {
		expect((error as PipelineRefusal).code).toBe("ROLE_IS_SEAT");
	}
});

test("distinct review model is opt-in, never default", () => {
	expect(() => assertIndependence(ledger({ models: { builder: "p/same", reviewer: "p/same", verifier: "p/v" } }))).not.toThrow();
	try {
		assertIndependence(ledger({ models: { builder: "p/same", reviewer: "p/same", verifier: "p/v" }, requireDistinctReviewModel: true }));
		throw new Error("should have thrown");
	} catch (error) {
		expect((error as PipelineRefusal).code).toBe("REVIEW_MODEL_EQUALS_BUILD_MODEL");
	}
});

test("model resolution prefers flags, env, configured role, then seat profile", () => {
	const home = ownedTmp("pipeline-profile").path;
	const env = { AGENT_NAME: "Seat", PIPELINE_MODEL_LABS: join(home, "missing.toml") };
	const opts: PipelineRunOptions = { bead: "k", repo: "/r", parent: "abc1234", paths: ["a"], resultDir: "/tmp/x" }; // tempsafe: inert options fixture, never created on disk
	expect(resolveRoleModel("builder", { ...opts, builderModel: "flag/m" }, env, "Seat")).toBe("flag/m");
	expect(resolveRoleModel("builder", opts, { ...env, PIPELINE_BUILDER_MODEL: "env/m" }, "Seat")).toBe("env/m");
	expect(resolveRoleModel("builder", opts, { ...env, PIPELINE_MODEL: "env/generic" }, "Seat")).toBe("env/generic");
	mkdirSync(join(home, ".omp", "profiles", "Seat", "agent"), { recursive: true });
	writeFileSync(join(home, ".omp", "profiles", "Seat", "agent", "config.yml"), "task:\n  model: profile/task-model\nreviewer:\n  model: profile/rev-model\ndefault_model: profile/default\n");
	expect(readSeatDefaultModel("Seat", { ...env, HOME: home })).toBe("profile/default");
	expect(resolveRoleModel("verifier", opts, { ...env, HOME: home }, "Seat")).toBe("profile/default");
	const config = join(home, "model-labs.toml");
	writeFileSync(config, "schema_version = 1\n[labs]\n[roles]\nverifier = \"configured/verifier\"\n");
	expect(resolveRoleModel("verifier", opts, { ...env, HOME: home, PIPELINE_MODEL_LABS: config }, "Seat")).toBe("configured/verifier");
	try {
		resolveRoleModel("builder", opts, env, "NoSuchSeat");
		throw new Error("should have thrown");
	} catch (error) {
		expect((error as PipelineRefusal).code).toBe("MODEL_REQUIRED");
	}
});
