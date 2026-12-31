import { expect, test } from "bun:test";
import { checkOutsiderDocs, completeFixture, type PublicDocs } from "../../src/commit-help.ts";

test("missing-topic-and-checksum: checker rejects a fixture omitting commit help and SHA256SUMS verification", () => {
	const fixture = completeFixture();
	const withoutChecksum = (text: string) => text.split("\n").filter((line) => !line.includes("SHA256SUMS") && !line.includes("shasum") && !line.includes("sha256sum")).join("\n");
	const docs: PublicDocs = {
		readme: withoutChecksum(fixture.docs.readme).replace("omp-kit help commit", "help overview"),
		setup: fixture.docs.setup,
		install: withoutChecksum(fixture.docs.install),
		usage: fixture.docs.usage,
	};
	const findings = checkOutsiderDocs(docs, "");
	expect(findings.some((finding) => finding.includes("commit topic"))).toBe(true);
	expect(findings.some((finding) => finding.includes("SHA256SUMS"))).toBe(true);
});
