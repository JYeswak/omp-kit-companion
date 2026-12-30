import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { verifyPriorArtComment } from "../../src/grader-next.ts";
import {
	createPriorArtReceipt,
	evaluatePriorArtClaim,
	formatPriorArtReceiptComment,
	parsePriorArtReceipts,
	type PriorArtCommentInput,
	type PriorArtReceipt,
} from "../../src/prior-art-proof.ts";
import { preflightBead } from "../../src/preflight.ts";

afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const cliPath = join(repoRoot, "src", "cli.ts");

function writeExecutable(path: string, body: string): void {
	writeFileSync(path, body);
	chmodSync(path, 0o755);
}

function searchReceipt(bead: string, author: string, now: Date, overrides: Partial<PriorArtReceipt> = {}): PriorArtReceipt {
	return createPriorArtReceipt({
		kind: "search",
		bead,
		author,
		now,
		queries: ["demo prior art bead"],
		sources: [{
			source: "beads", query: "demo prior art bead", status: "ok", hits: 1,
			top_hits: ["old-1 — Existing prior art tool"], command: "br search demo prior art bead --json --limit 5",
		}],
		...overrides,
	});
}

test("PRIORARTPROOF1-receipt: prior-art search posts a sha256-sealed receipt and claims must cite a fresh one", async () => {
	const dir = ownedTmp("priorartproof-receipt").path;
	const bin = join(dir, "bin");
	const work = join(dir, "project");
	mkdirSync(bin, { recursive: true });
	mkdirSync(work, { recursive: true });
	const beadJson = join(dir, "bead.json");
	writeFileSync(beadJson, JSON.stringify([{
		id: "demo-1",
		title: "Demo prior art bead",
		description: "WHAT: find whether an existing search tool already does this. WHY: avoid rebuilding prior art.",
		status: "open",
		labels: [],
		acceptance_criteria: "- [ ] [a] [build] `true` -> rc 0",
		comments: [],
	}]));
	const log = join(dir, "br-comments.log");
	writeExecutable(join(bin, "br"), `#!/bin/sh
if [ "$1" = "--db" ]; then shift 2; fi
if [ "$1" = "show" ]; then cat ${JSON.stringify(beadJson)}; exit 0; fi
if [ "$1" = "comments" ] && [ "$2" = "add" ]; then printf '%s\\n' "$@" >> ${JSON.stringify(log)}; printf '{}\\n'; exit 0; fi
if [ "$1" = "search" ]; then printf '[{"id":"old-1","title":"Existing prior art tool"}]\\n'; exit 0; fi
exit 1
`);
	writeExecutable(join(bin, "rg"), "#!/bin/sh\nprintf 'src/old.ts\\n'\nexit 0\n");
	for (const tool of ["cass", "ripwire", "jsm", "man", "brew", "gh", "npm", "cargo", "curl"]) {
		writeExecutable(join(bin, tool), "#!/bin/sh\nexit 1\n");
	}
	const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, AGENT_NAME: "" };
	const ran = await runFixtureAsync([process.execPath, cliPath, "prior-art", "search", "demo-1", "--actor", "Builder", "--project", work, "--term", "extra term", "--json"], {
		cwd: work, env, deadline_s: fixtureDeadlineS(30),
	});
	expect(ran.rc, new TextDecoder().decode(ran.stderr)).toBe(0);
	const envelope = JSON.parse(new TextDecoder().decode(ran.stdout)) as { data: { kind: string; receipt_id: string; sha256: string; queries: string[]; sources: { source: string; status: string; hits: number; top_hits: string[]; command?: string }[]; comment: string } };
	expect(envelope.data.kind).toBe("prior-art-receipt");
	expect(envelope.data.receipt_id).toMatch(/^par-[0-9a-f]{12}$/);
	expect(envelope.data.sha256).toMatch(/^[0-9a-f]{64}$/);
	expect(envelope.data.queries).toContain("extra term");
	expect(envelope.data.sources.some(source => source.source === "code" && source.status === "ok" && source.hits > 0 && source.top_hits.includes("src/old.ts"))).toBe(true);
	expect(envelope.data.sources.every(source => typeof source.source === "string" && typeof source.status === "string" && typeof source.hits === "number" && Array.isArray(source.top_hits))).toBe(true);
	const logged = readFileSync(log, "utf8");
	expect(logged).toContain("comments");
	expect(logged).toContain("demo-1");
	expect(logged).toContain("PRIORARTPROOF1-RECEIPT");
	const parsed = parsePriorArtReceipts([{ text: envelope.data.comment }]);
	expect(parsed).toHaveLength(1);
	expect(parsed[0]!.receipt.receipt_id).toBe(envelope.data.receipt_id);
	const receipt = parsed[0]!.receipt;
	const now = new Date();
	const codeCommand = envelope.data.sources.find(source => source.source === "code")!.command!;

	// planted negative: a hand-typed NATIVE with no receipt is refused.
	const noReceipt = evaluatePriorArtClaim({
		beadId: "demo-1", actor: "Builder", now,
		description: "GOAL: x\nNATIVE: rg -l prior .\nEXISTING: none\nDECISION: EXTEND under 300 lines\nBEST: reuse",
		comments: [],
	});
	expect(noReceipt.map(finding => finding.code)).toContain("PRIORARTPROOF_RECEIPT_REQUIRED");

	// planted negative: a hand-typed NATIVE quoting a fake command is refused even when it cites a receipt.
	const fakeCommand = evaluatePriorArtClaim({
		beadId: "demo-1", actor: "Builder", now,
		description: `GOAL: x\nNATIVE: \`fake-prior-tool --search ghosts\` (${receipt.receipt_id})\nEXISTING: none\nDECISION: EXTEND under 300 lines\nBEST: reuse`,
		comments: [{ text: formatPriorArtReceiptComment(receipt), author: "Builder", created_at: receipt.created_at }],
	});
	expect(fakeCommand.map(finding => finding.code)).toContain("PRIORARTPROOF_COMMAND_UNVERIFIED");

	// citing the fresh receipt and a command that appears in it admits the block.
	const honestDescription = `GOAL: x\nNATIVE: \`${codeCommand}\` (${receipt.receipt_id})\nEXISTING: receipt ${receipt.receipt_id}\nDECISION: EXTEND under 300 lines\nBEST: reuse`;
	expect(evaluatePriorArtClaim({
		beadId: "demo-1", actor: "Builder", now, description: honestDescription,
		comments: [{ text: formatPriorArtReceiptComment(receipt), author: "Builder", created_at: receipt.created_at }],
	})).toEqual([]);

	// tampering with a receipt field breaks its sha256 and is refused.
	const tampered = { ...receipt, sources: [{ ...receipt.sources[0]!, hits: 99 }] };
	expect(parsePriorArtReceipts([{ text: formatPriorArtReceiptComment(tampered) }])).toHaveLength(0);

	// stale receipt (>14 days) is refused.
	const staleNow = new Date(now.getTime() + 15 * 86_400_000);
	expect(evaluatePriorArtClaim({
		beadId: "demo-1", actor: "Builder", now: staleNow, description: honestDescription,
		comments: [{ text: formatPriorArtReceiptComment(receipt), author: "Builder", created_at: receipt.created_at }],
	}).map(finding => finding.code)).toContain("PRIORARTPROOF_RECEIPT_REQUIRED");

	// preflight claim enforces the same refusal and admits a cited receipt.
	const beadRow = {
		id: "demo-1", status: "open", assignee: null, updated_at: "2026-12-30T00:00:00Z", labels: [],
		acceptance_criteria: "- [ ] [a] [build] `true` -> rc 0",
		description: "GOAL: x\nNATIVE: rg -l prior .\nEXISTING: none\nDECISION: EXTEND under 300 lines\nBEST: reuse",
		comments: [] as unknown[],
	};
	const read = async (args: string[]): Promise<unknown> => {
		if (args[0] === "show") return [beadRow];
		if (args[0] === "list") return [];
		throw new Error(`unexpected tracker read: ${args.join(" ")}`);
	};
	const refused = await preflightBead("claim", work, "demo-1", { actor: "Builder", env: {}, read, now });
	expect(refused.findings.map(finding => finding.code)).toContain("PRIORARTPROOF_RECEIPT_REQUIRED");
	beadRow.description = honestDescription;
	beadRow.comments = [{ text: formatPriorArtReceiptComment(receipt), author: "Builder", created_at: receipt.created_at }];
	const admitted = await preflightBead("claim", work, "demo-1", { actor: "Builder", env: {}, read, now });
	expect(admitted.findings.map(finding => finding.code)).not.toContain("PRIORARTPROOF_RECEIPT_REQUIRED");
});

test("PRIORARTPROOF1-quote: a fetched line range must contain the quoted lines; one changed word is refused", async () => {
	const sourceLines = Array.from({ length: 25 }, (_, index) => `line ${index + 1}`);
	sourceLines[13] = "  const rows = [...candidates].sort(compare);";
	const fetchSource = async () => ({ ok: true, status: 200, text: async () => sourceLines.join("\n") });
	const good = "prior=https://github.com/acme/tool/blob/main/src/queue.ts#L12-L18 did=Sort eligible queue candidates applied=Reuse stable ordering quoted=const rows = [...candidates].sort(compare);";
	const goodVerdict = await verifyPriorArtComment(good, { fetch: fetchSource });
	expect(goodVerdict.status).toBe("CODE");
	const changed = good.replace("compare", "compareRows");
	const changedVerdict = await verifyPriorArtComment(changed, { fetch: fetchSource });
	expect(changedVerdict.status).toBe("REFUSED");
	expect(changedVerdict.reason).toContain("quoted source lines do not match");
	const wrongRange = "prior=https://github.com/acme/tool/blob/main/src/queue.ts#L1-L3 did=Sort eligible queue candidates applied=Reuse stable ordering quoted=const rows = [...candidates].sort(compare);";
	expect((await verifyPriorArtComment(wrongRange, { fetch: fetchSource })).status).toBe("REFUSED");
	const failedFetch = await verifyPriorArtComment(good, { fetch: async () => ({ ok: false, status: 404, text: async () => "" }) });
	expect(failedFetch.status).toBe("REFUSED");

	// preflight queued-fix admission fetches the source and refuses a quote that does not match.
	const bead = {
		id: "kit-fix", status: "in_progress", assignee: "Author", updated_at: "2026-12-30T02:00:00Z",
		labels: ["grader-next-step-3"], acceptance_criteria: "- [x] [a] [build] tested\n",
	};
	const read = async (args: string[]): Promise<unknown> => {
		if (args[0] === "show") return [bead];
		if (args[0] === "comments") return [{ id: 1, text: changed }];
		throw new Error(`unexpected tracker read: ${args.join(" ")}`);
	};
	const refused = await preflightBead("in-review", join(repoRoot, "var", "agent-tmp"), bead.id, { actor: "Peer", env: {}, read, fetch: fetchSource });
	expect(refused.findings.map(finding => finding.code)).toContain("PRIORART_REQUIRED");
});

test("PRIORARTPROOF1-blind: a BUILD claim needs a non-author blind second search and an answered ADOPT miss", async () => {
	const dir = ownedTmp("priorartproof-blind").path;
	const work = join(dir, "project");
	mkdirSync(work, { recursive: true });
	const now = new Date();
	const primary = searchReceipt("build-1", "Builder", now);
	const description = `GOAL: x\nNATIVE: \`br search demo prior art bead --json --limit 5\` (${primary.receipt_id})\nEXISTING: receipt ${primary.receipt_id}\nDECISION: BUILD a new prior-art guard\nBEST: build`;
	const baseComments: PriorArtCommentInput[] = [{ text: formatPriorArtReceiptComment(primary), author: "Builder", created_at: primary.created_at }];
	expect(evaluatePriorArtClaim({ beadId: "build-1", actor: "Builder", now, description, comments: baseComments }).map(f => f.code)).toContain("PRIORARTPROOF_BLIND_REQUIRED");

	const blindBody = {
		kind: "blind" as const, bead: "build-1", now, queries: ["Demo prior art bead"],
		sources: [{ source: "beads", query: "Demo prior art bead", status: "ok" as const, hits: 1, top_hits: ["ovnfs prune --idle"], command: "br search Demo prior art bead --json --limit 5" }],
		brief: "Title: Demo prior art bead\nWHAT: find whether an existing search tool already does this.\nWHY: avoid rebuilding prior art.",
		misses: [{ id: "miss-1", decision: "ADOPT" as const, candidate: "ovnfs prune --idle" }],
	};
	// planted negative: a blind receipt written by the claiming seat is refused.
	const selfBlind = createPriorArtReceipt({ ...blindBody, author: "Builder" });
	expect(evaluatePriorArtClaim({
		beadId: "build-1", actor: "Builder", now, description,
		comments: [...baseComments, { text: formatPriorArtReceiptComment(selfBlind), author: "Builder", created_at: selfBlind.created_at }],
	}).map(f => f.code)).toContain("PRIORARTPROOF_BLIND_AUTHOR");

	// non-author blind receipt with an unanswered ADOPT miss is refused.
	const blind = createPriorArtReceipt({ ...blindBody, author: "Reviewer" });
	const blindComment: PriorArtCommentInput = { text: formatPriorArtReceiptComment(blind), author: "Reviewer", created_at: blind.created_at };
	expect(evaluatePriorArtClaim({
		beadId: "build-1", actor: "Builder", now, description,
		comments: [...baseComments, blindComment],
	}).map(f => f.code)).toContain("PRIORARTPROOF_BLIND_MISS_UNANSWERED");

	// the author answers the miss on the bead; the claim is admitted.
	const answer: PriorArtCommentInput = {
		text: "PRIORARTPROOF1-ANSWER miss-1: checked ovnfs prune --idle; it prunes checkouts, not prior-art receipts, so BUILD stands.",
		author: "Builder", created_at: new Date(now.getTime() + 1000).toISOString(),
	};
	expect(evaluatePriorArtClaim({
		beadId: "build-1", actor: "Builder", now, description,
		comments: [...baseComments, blindComment, answer],
	})).toEqual([]);

	// an EXTEND budgeted over 300 lines needs the same blind receipt; a small EXTEND does not.
	const bigExtend = description.replace("BUILD a new prior-art guard", "EXTEND plan by 350 lines");
	expect(evaluatePriorArtClaim({ beadId: "build-1", actor: "Builder", now, description: bigExtend, comments: baseComments }).map(f => f.code)).toContain("PRIORARTPROOF_BLIND_REQUIRED");
	const smallExtend = description.replace("BUILD a new prior-art guard", "EXTEND plan by 120 lines");
	expect(evaluatePriorArtClaim({ beadId: "build-1", actor: "Builder", now, description: smallExtend, comments: baseComments })).toEqual([]);

	// preflight claim surfaces the blind refusal too.
	const beadRow = {
		id: "build-1", status: "open", assignee: null, updated_at: "2026-12-30T00:00:00Z", labels: [],
		acceptance_criteria: "- [ ] [a] [build] `true` -> rc 0", description, comments: baseComments,
	};
	const read = async (args: string[]): Promise<unknown> => {
		if (args[0] === "show") return [beadRow];
		if (args[0] === "list") return [];
		throw new Error(`unexpected tracker read: ${args.join(" ")}`);
	};
	const refused = await preflightBead("claim", work, "build-1", { actor: "Builder", env: {}, read, now });
	expect(refused.findings.map(f => f.code)).toContain("PRIORARTPROOF_BLIND_REQUIRED");
});
