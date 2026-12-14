import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
	NO_EVIDENCE, STEPBACK_KINDS, STEPBACK_SCHEMA, drawStepback, judgeAnswers, loadPool, parseAnswersFile,
	type Picker, type ResolvedEvidence, type StepbackAnswersFile, type StepbackDraw, type StepbackEvidence,
} from "../../src/stepback.ts";

// A deterministic picker so the "two draws differ" property is measured, not hoped for. The production picker is the
// injected OS one; nothing here is reachable from the CLI.
function seeded(seed: number): Picker {
	let state = seed >>> 0;
	const next = (): number => {
		state = (state * 1664525 + 1013904223) >>> 0;
		return state / 0x1_0000_0000;
	};
	return {
		pick(items) {
			return items[Math.floor(next() * items.length)]!;
		},
		nonce() {
			return String(seed);
		},
		now() {
			return new Date(1_767_000_000_000);
		},
	};
}

const resolveNone = (evidence: StepbackEvidence): ResolvedEvidence => ({ evidence, ok: false, detail: "fixture: nothing resolves" });
const resolveAll = (evidence: StepbackEvidence): ResolvedEvidence => ({ evidence, ok: true, detail: "fixture: resolves" });

const answersFor = (draw: StepbackDraw, evidence: StepbackEvidence[]): StepbackAnswersFile => ({
	answers: draw.questions.map((question) => ({ kind: question.kind, answer: `because ${question.kind}`, evidence })),
	plan_changed: { yes: false, note: "nothing changed in the fixture" },
});

describe("stepback pool", () => {
	test("the versioned pool is data with 6 kinds of at least 5 questions", () => {
		const pool = loadPool();
		expect(pool.pool_version).toBe(1);
		expect(Object.keys(pool.kinds).sort()).toEqual([...STEPBACK_KINDS].sort());
		for (const kind of STEPBACK_KINDS) expect(pool.kinds[kind].length).toBeGreaterThanOrEqual(5);
	});
});

describe("stepback draw", () => {
	test("a draw takes every question from a different kind and clamps the count to 2..6", () => {
		const draw = drawStepback({ actor: "a", count: 3, picker: seeded(7) });
		expect(draw.questions).toHaveLength(3);
		expect(new Set(draw.questions.map((q) => q.kind)).size).toBe(3);
		expect(drawStepback({ actor: "a", count: 1, picker: seeded(7) }).questions).toHaveLength(2);
		expect(drawStepback({ actor: "a", count: 99, picker: seeded(7) }).questions).toHaveLength(STEPBACK_KINDS.length);
	});

	test("100 seeded draws give at least 95 distinct question sets, so a caller cannot predict or pick them", () => {
		const seen = new Set<string>();
		for (let seed = 0; seed < 100; seed++) {
			seen.add(drawStepback({ actor: "a", picker: seeded(seed) }).questions.map((q) => `${q.kind}:${q.text}`).join("|"));
		}
		expect(seen.size).toBeGreaterThanOrEqual(95);
	});

	test("a caller-supplied questions or kinds list is ignored", () => {
		const smuggled = drawStepback({ actor: "a", picker: seeded(11), questions: [{ kind: "goal", text: "mine" }], kinds: ["goal"] } as unknown as Parameters<typeof drawStepback>[0]);
		expect(smuggled.questions.some((q) => q.text === "mine")).toBe(false);
		expect(smuggled.questions.every((q) => STEPBACK_KINDS.includes(q.kind))).toBe(true);
	});
});

describe("stepback answers", () => {
	test("an answer with no resolvable evidence is refused NO_EVIDENCE and names the kind", () => {
		const draw = drawStepback({ actor: "a", bead: "b-1", picker: seeded(3) });
		const result = judgeAnswers(draw, answersFor(draw, [{ kind: "board", id: "999999" }]), resolveNone);
		expect(result.ok).toBe(false);
		if (result.ok) throw new Error("expected a refusal");
		expect(result.code).toBe(NO_EVIDENCE);
		expect(result.missing.length).toBe(draw.questions.length);
		expect(result.missing[0]).toContain("no evidence item resolved");
	});

	test("an answer with no evidence array at all is refused, and so is an unanswered drawn kind", () => {
		const draw = drawStepback({ actor: "a", picker: seeded(5) });
		const empty = answersFor(draw, []);
		const first = judgeAnswers(draw, empty, resolveAll);
		expect(first.ok).toBe(false);
		const partial = answersFor(draw, [{ kind: "bead", id: "x" }]);
		partial.answers.pop();
		const second = judgeAnswers(draw, partial, resolveAll);
		expect(second.ok).toBe(false);
		if (!second.ok) expect(second.missing.some((line) => line.endsWith("unanswered"))).toBe(true);
	});

	test("a control with one resolving item per answer yields a receipt bound to bead, actor, draw and pool version", () => {
		const draw = drawStepback({ actor: "gapgrill", bead: "ompkit-qwcho.1", picker: seeded(9) });
		const result = judgeAnswers(draw, answersFor(draw, [{ kind: "file", path: "src/stepback.ts", line: 1, sha: "a".repeat(40) }]), resolveAll,
			() => new Date("2026-12-14T07:00:00.000Z"));
		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error("expected a receipt");
		expect(result.receipt.schema).toBe(STEPBACK_SCHEMA);
		expect(result.receipt.bead).toBe("ompkit-qwcho.1");
		expect(result.receipt.actor).toBe("gapgrill");
		expect(result.receipt.draw_id).toBe(draw.draw_id);
		expect(result.receipt.pool_version).toBe(1);
		expect(result.receipt.time).toBe("2026-12-14T07:00:00.000Z");
		expect(result.receipt.answers.every((answer) => answer.evidence.every((item) => item.ok))).toBe(true);
		expect(result.receipt.plan_changed).toEqual({ yes: false, note: "nothing changed in the fixture" });
	});

	test("the answers file parser refuses a missing plan_changed", () => {
		expect(() => parseAnswersFile('{"answers":[{"kind":"goal","answer":"x","evidence":[]}]}')).toThrow(/plan_changed/);
		const ok = parseAnswersFile(readFileSync(new URL("../../rules/stepback/pool.v1.json", import.meta.url), "utf8").length > 0
			? JSON.stringify({ answers: [{ kind: "goal", answer: "x", evidence: [{ kind: "bead", id: "b" }] }], plan_changed: { yes: true, note: "n" } })
			: "");
		expect(ok.plan_changed.yes).toBe(true);
	});
});
