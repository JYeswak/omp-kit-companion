import { describe, expect, test } from "bun:test";
import { receiptProblems, renderedBy, showReceipts, sha256 } from "../../scripts/site/review.mjs";

const html = '<!doctype html><meta name="spec-version" content="v1"><meta name="rendered-by" content="seat-a"><p>page</p>';
const digest = sha256(html);
const receipt = (over = {}) => ({ page_sha256: digest, reviewer_id: "seat-b", reviewer_session: "seat-b:1", verdict: "pass", cues: ["reads correctly"], viewports: [], date: "2026-12-17T00:00:00Z", ...over });

describe("review receipts", () => {
	test("the page names who rendered it, and a receipt from that seat is self-review", () => {
		expect(renderedBy(html)).toBe("seat-a");
		expect(receiptProblems(receipt({ reviewer_id: "seat-a" }), html).join(" ")).toContain("self-review");
	});

	test("a receipt bound to other bytes is refused", () => {
		expect(receiptProblems(receipt({ page_sha256: "0".repeat(64) }), html).join(" ")).toContain("digest");
	});

	test("a receipt with no cue is refused, and a verdict must be pass or fail", () => {
		expect(receiptProblems(receipt({ cues: [] }), html).join(" ")).toContain("cue");
		expect(receiptProblems(receipt({ verdict: "maybe" }), html).join(" ")).toContain("verdict");
	});

	test("a valid receipt from another seat passes", () => {
		expect(receiptProblems(receipt(), html)).toEqual([]);
	});

	test("level 1 needs three distinct seats; duplicates from one seat do not count twice", () => {
		const three = [receipt({ reviewer_id: "seat-b" }), receipt({ reviewer_id: "seat-c" }), receipt({ reviewer_id: "seat-d" })];
		expect(showReceipts(three, html, 1).ok).toBe(true);
		const dupes = [receipt({ reviewer_id: "seat-b" }), receipt({ reviewer_id: "seat-b" }), receipt({ reviewer_id: "seat-b" })];
		const r = showReceipts(dupes, html, 1);
		expect(r.ok).toBe(false);
		expect(r.distinct_seats).toEqual(["seat-b"]);
	});

	test("a self-issued receipt is not counted toward the level bar", () => {
		const r = showReceipts([receipt({ reviewer_id: "seat-b" }), receipt({ reviewer_id: "seat-a" })], html, 1);
		expect(r.valid).toBe(1);
		expect(r.ok).toBe(false);
	});

	test("fail verdicts never count toward the bar, even from three distinct seats", () => {
		const three = [receipt({ reviewer_id: "seat-b", verdict: "fail" }), receipt({ reviewer_id: "seat-c", verdict: "fail" }), receipt({ reviewer_id: "seat-d", verdict: "fail" })];
		const r = showReceipts(three, html, 1);
		expect(r.ok).toBe(false);
		expect(r.failing).toBe(3);
		expect(r.distinct_seats).toEqual([]);
	});

	test("a page that names no renderer cannot receive a valid receipt", () => {
		const anonymous = '<!doctype html><meta name="spec-version" content="v1"><p>page</p>';
		const r = receipt({ page_sha256: sha256(anonymous) });
		expect(receiptProblems(r, anonymous).join(" ")).toContain("rendered-by");
		expect(showReceipts([r, r, r], anonymous, 1).ok).toBe(false);
	});
});
