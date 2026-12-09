// Affected-test source dependencies: src/bead-pipeline.ts
// BEVIDENCE1: a DONE submit must carry at least one executed command that names a changed path or the test
// runner. Measured on 83 beads with both records: 11 builders (0.13) recorded any command, and zero of those
// eleven were contradicted by the verifier — the defect is absent evidence, not false evidence.
import { expect, test } from "bun:test";
import { builderEvidenceProblem } from "../../src/bead-pipeline.ts";

const touched = ["src/state.ts", "tests/cli/state.test.ts"];

test("no commands at all is refused, and the refusal says why", () => {
	expect(builderEvidenceProblem([], touched)).toContain("no commands[]");
});

test("commands that all fail are refused", () => {
	expect(builderEvidenceProblem([{ cmd: "bun test tests/cli/state.test.ts", rc: 1 }], touched)).toContain("exited 0");
});

test("planted negative: a green command touching nothing in the bead is ceremony and is refused", () => {
	// `true`, `echo ok`, `ls` and a green command about an unrelated file all pass a naive rc check.
	for (const cmd of ["true", "echo ok", "ls -la", "bun run check"]) {
		expect(builderEvidenceProblem([{ cmd, rc: 0 }], touched)).toContain("names a changed path");
	}
});

test("a green command naming a touched path or the test runner is evidence", () => {
	expect(builderEvidenceProblem([{ cmd: "bun test tests/cli/state.test.ts", rc: 0 }], touched)).toBeNull();
	expect(builderEvidenceProblem([{ cmd: "sh scripts/check.sh", rc: 1 }, { cmd: "npx tsc -p src/state.ts", rc: 0 }], touched)).toBeNull();
	expect(builderEvidenceProblem([{ cmd: "bun test", rc: 0 }], touched)).toBeNull();
});
