#!/usr/bin/env bun
/** RUSTEXEC1 planted fixture checker: exits 1 when a prompt lacks the Rust stanza or rust/** routes to TS gates. */
import { readFileSync, statSync } from "node:fs";
import { validateRustLaneFixture } from "../src/rust-lane.ts";

const path = process.argv[2];
if (path === undefined || path === "") {
	process.stderr.write("usage: bun scripts/rust-lane-fixture.ts <fixture.json>\n");
	process.exit(2);
}
let raw: unknown;
try {
	if (statSync(path).size > 1024 * 1024) throw new Error("fixture exceeds 1 MiB");
	raw = JSON.parse(readFileSync(path, "utf8"));
} catch (error) {
	process.stderr.write(`rust-lane-fixture: ${error instanceof Error ? error.message : String(error)}\n`);
	process.exit(2);
}
const problems = validateRustLaneFixture(raw);
if (problems.length > 0) {
	for (const problem of problems) process.stderr.write(`rust-lane-fixture: ${problem}\n`);
	process.exit(1);
}
process.stdout.write("rust-lane-fixture: OK\n");
