import { expect, test } from "bun:test";

// RELNOTES1 (ompkit-zum7i.275.1): a release-note claim is evidence only when
// it carries a cited proof target. The specifier is selected at runtime by
// scripts/plant-parent.sh (RELCLAIMS) so the parent module can be exercised.
type CitationKind = "link" | "reference" | "autolink" | "source" | "commit";
type ClaimCitation = { kind: CitationKind; target: string; raw: string };
type ReleaseClaim = { index: number; line: number; text: string; raw: string; citations: ClaimCitation[]; cited: boolean };
type ReleaseClaimExtraction = { claims: ReleaseClaim[]; uncited: ReleaseClaim[]; links: Map<string, string> };
type ReleaseClaimValidation = { status: "ACCEPTED" | "REFUSED"; accepted: boolean; reasons: string[]; claim: ReleaseClaim | null };
type ReleaseClaimsModule = {
	extractReleaseClaims?: (markdown: string, source?: string) => ReleaseClaimExtraction;
	validateReleaseClaim?: (candidate: string | { text: string; citations?: Array<string | ClaimCitation>; line?: number }, evidence?: string | ReleaseClaimExtraction) => ReleaseClaimValidation;
};
const MODULE = process.env.RELCLAIMS ?? "../../src/release-claims.ts";
const mod = (await import(MODULE)) as ReleaseClaimsModule;
function extract(markdown: string): ReleaseClaimExtraction {
	if (!mod.extractReleaseClaims) throw new Error(`RELNOTES1: ${MODULE} exposes no extractReleaseClaims (the parent module)`);
	return mod.extractReleaseClaims(markdown);
}
function validate(candidate: Parameters<NonNullable<ReleaseClaimsModule["validateReleaseClaim"]>>[0], evidence?: string | ReleaseClaimExtraction): ReleaseClaimValidation {
	if (!mod.validateReleaseClaim) throw new Error(`RELNOTES1: ${MODULE} exposes no validateReleaseClaim (the parent module)`);
	return mod.validateReleaseClaim(candidate, evidence);
}

const NOTES = `# Release 0.9.6

The update adds native window-key addressing.

- Native window keys resolve after daemon restart ([commit](https://example.test/commit/abc1234)).
- Agent state survives a budget pause [see run][run].
- Release notes never prove receiver delivery <https://example.test/receipts/42>.
- Uncited claim about recovered goal continuity.
  1. Restored goals retain their budget (source: https://example.test/budget/7).
  2. Placeholder-only claim ([proof](#)).
  3. Malformed claim (source: TODO).

[run]: https://example.test/runs/99
`;

test("EXTRACT: list claims carry their citations and uncited claims stay visible", () => {
	const result = extract(NOTES);
	expect(result.claims.map(c => c.cited)).toEqual([true, true, true, false, true, false, false]);
	expect(result.uncited.map(c => c.text)).toEqual([
		"Uncited claim about recovered goal continuity.",
		"Placeholder-only claim ([proof](#)).",
		"Malformed claim (source: TODO).",
	]);
	const first = result.claims[0]!;
	expect(first.index).toBe(1);
	expect(first.line).toBe(5);
	expect(first.text).toBe("Native window keys resolve after daemon restart ([commit](https://example.test/commit/abc1234)).");
	expect(first.citations).toContainEqual({ kind: "link", target: "https://example.test/commit/abc1234", raw: "[commit](https://example.test/commit/abc1234)" });
	const reference = result.claims[1]!;
	expect(reference.citations.map(c => c.target)).toEqual(["https://example.test/runs/99"]);
	expect(result.links.get("run")).toBe("https://example.test/runs/99");
	expect(result.claims[2]!.citations).toContainEqual({ kind: "autolink", target: "https://example.test/receipts/42", raw: "<https://example.test/receipts/42>" });
	expect(result.claims[4]!.citations).toContainEqual({ kind: "source", target: "https://example.test/budget/7", raw: "source: https://example.test/budget/7" });
});

test("VALIDATE: an uncited claim is refused, while the identical candidate with cited proof is accepted", () => {
	const uncited = validate("Native window keys resolve after daemon restart.");
	expect(uncited.status).toBe("REFUSED");
	expect(uncited.accepted).toBe(false);
	expect(uncited.reasons).toContain("claim has no cited proof");
	expect(uncited.claim).toBeNull();

	const cited = validate("Native window keys resolve after daemon restart. ([commit](https://example.test/commit/abc1234))");
	expect(cited.status).toBe("ACCEPTED");
	expect(cited.accepted).toBe(true);
	expect(cited.reasons).toEqual([]);
	expect(cited.claim?.cited).toBe(true);
	expect(cited.claim?.citations.map(c => c.target)).toEqual(["https://example.test/commit/abc1234"]);
});

test("VALIDATE: structured citations are accepted and placeholder citations are refused", () => {
	const structured = validate({ text: "Agent state survives a budget pause", citations: ["https://example.test/runs/99"] });
	expect(structured.accepted).toBe(true);
	expect(structured.claim?.citations[0]?.target).toBe("https://example.test/runs/99");

	const duplicate = validate({ text: "Agent state survives a budget pause", citations: ["https://example.test/runs/99", "https://example.test/runs/99"] });
	expect(duplicate.claim?.citations).toHaveLength(1);

	for (const target of ["#", "TODO", "TBD", "placeholder", "javascript:alert(1)"]) {
		const refused = validate({ text: "Goal continuity restored", citations: [target] });
		expect(refused.status).toBe("REFUSED");
		expect(refused.reasons).toContain("claim has no cited proof");
	}
	expect(validate({ text: "   ", citations: ["https://example.test/x"] }).status).toBe("REFUSED");
});

test("VALIDATE: extracted release notes supply evidence only for the cited claim text", () => {
	const extracted = extract(NOTES);
	const cited = validate("Native window keys resolve after daemon restart.", extracted);
	expect(cited.accepted).toBe(true);
	expect(cited.claim?.citations[0]?.target).toBe("https://example.test/commit/abc1234");

	const uncited = validate("Uncited claim about recovered goal continuity.", extracted);
	expect(uncited.status).toBe("REFUSED");
	expect(uncited.reasons).toContain("claim has no cited proof");

	const unknown = validate("Some other claim not in the notes", extracted);
	expect(unknown.status).toBe("REFUSED");

	const withOwnCitation = validate("Uncited claim about recovered goal continuity. (source: https://example.test/proof)", NOTES);
	expect(withOwnCitation.accepted).toBe(true);
});
