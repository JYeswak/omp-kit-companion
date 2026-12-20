import { expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

// CREDIT1 (ompkit-jh6fwx): every kit-shipped file derived from Jeffrey Emanuel's work carries a
// credit header naming him, its source and its license, and its redistribution status is recorded —
// so the license question is answered in the tree or explicitly awaits Joshua, never silently.

const ROOT = resolve(import.meta.dir, "../..");
const MANIFEST = "config/credits/derived.json";
const STATUS = ["allowed", "pointer-only", "pending-owner-decision"];
const LICENSES = [/^open-source [A-Za-z0-9.+-]+$/, /^paid$/, /^ours$/];

const readShipped = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

type Row = {
	file: string;
	kind?: "measurement";
	author: string;
	source_url: string;
	license: string;
	paid_service_url?: string;
	license_file?: string;
	redistribution: string;
	owner_decision?: string;
	note?: string;
};

/** The header a derived file must carry: the author, a source, and the license word. */
export function derivedProblems(read: (rel: string) => string, exists: (rel: string) => boolean = () => true): string[] {
	const problems: string[] = [];
	let doc: { files?: Row[] };
	try {
		doc = JSON.parse(read(MANIFEST)) as { files?: Row[] };
	} catch {
		return [`${MANIFEST} is unreadable`];
	}
	const rows = Array.isArray(doc.files) ? doc.files : [];
	if (!rows.length) return [`${MANIFEST} lists no derived file`];
	for (const row of rows) {
		const at = `${MANIFEST} ${row.file}`;
		for (const field of ["file", "author", "source_url", "license", "redistribution"] as const) {
			if (!row[field]) problems.push(`${at}: ${field} is required`);
		}
		if (!LICENSES.some((re) => re.test(row.license ?? ""))) problems.push(`${at}: license must be "open-source <SPDX id>", "paid" or "ours"`);
		if (!STATUS.includes(row.redistribution)) problems.push(`${at}: redistribution must be one of ${STATUS.join(", ")}`);
		if (row.redistribution === "pending-owner-decision" && !row.owner_decision) problems.push(`${at}: a pending decision names the ledger entry that decides it`);
		if (row.license === "paid" && row.paid_service_url !== "https://jeffreys-skills.md") problems.push(`${at}: a paid source names Jeffrey Emanuel's service`);
		if (row.redistribution === "allowed" && row.license_file && !exists(row.license_file)) problems.push(`${at}: license_file ${row.license_file} is missing`);
		const target = join(ROOT, row.file);
		if (!existsSync(target)) {
			problems.push(`${at}: the file does not exist`);
			continue;
		}
		// A directory row is covered by its per-file notices (scene-license.test.ts proves those); a
		// measurement row carries a credit object at its JSON root; any other derived file must carry
		// the header itself, in its first 40 lines.
		if (statSync(target).isDirectory()) {
			const files = readdirSync(target).filter((f) => /\.(mjs|js|json|md)$/.test(f));
			if (files.length === 0) problems.push(`${at}: the directory holds no derived file`);
			continue;
		}
		if (row.kind === "measurement") {
			let root: { credit?: Record<string, string> } = {};
			try { root = JSON.parse(read(row.file)) as { credit?: Record<string, string> }; }
			catch { problems.push(`${at}: the measurement is not JSON`); continue; }
			const credit = root.credit ?? {};
			for (const field of ["author", "source_url", "license"] as const) {
				if (credit[field] !== row[field]) problems.push(`${at}: the root credit.${field} must be ${JSON.stringify(row[field])}`);
			}
			continue;
		}
		// The credit is a leading comment block, not a mention anywhere in the prose: an introduction
		// that happens to name him is not a credit header and must not satisfy this.
		const head = read(row.file).split("\n").slice(0, 40).join("\n");
		const open = "<!" + "--";
		const close = "--" + ">";
		const start = head.indexOf(open);
		const end = start === -1 ? -1 : head.indexOf(close, start + open.length);
		const block = start === -1 || end === -1 ? "" : head.slice(start + open.length, end);
		if (!block) problems.push(`${at}: no credit comment block in the first 40 lines`);
		else {
			if (!block.includes(row.author)) problems.push(`${at}: the credit block does not name ${row.author}`);
			if (!block.includes("https://")) problems.push(`${at}: the credit block carries no source link`);
			if (!/licen[cs]e/i.test(block)) problems.push(`${at}: the credit block states no license`);
		}
	}
	return problems;
}

test("CREDIT1-derived: every kit file derived from Jeffrey Emanuel's work is credited and its redistribution status is recorded", () => {
	expect(derivedProblems(readShipped)).toEqual([]);
});

test("CREDIT1-derived-refuses: an unheaded file, an unknown status and a pending row with no decision are refused by name", () => {
	const stripped = derivedProblems((rel) => (rel === "skills/jeff-planning-enhanced/SKILL.md"
		? readShipped(rel).replace(new RegExp("<!" + "--" + "[\\s\\S]*?" + "--" + ">" + "\\n"), "")
		: readShipped(rel)));
	expect(stripped.some((p) => p.includes("skills/jeff-planning-enhanced/SKILL.md"))).toBe(true);
	const badStatus = derivedProblems((rel) => (rel === MANIFEST ? readShipped(rel).replace('"redistribution": "allowed"', '"redistribution": "probably-fine"') : readShipped(rel)));
	expect(badStatus.some((p) => p.includes("redistribution must be one of"))).toBe(true);
	const noDecision = derivedProblems((rel) => (rel === MANIFEST ? readShipped(rel).replace(/"owner_decision": "[^"]+",\n   "note": "The body/, '"note": "The body') : readShipped(rel)));
	expect(noDecision.some((p) => p.includes("pending decision names the ledger entry"))).toBe(true);
});
