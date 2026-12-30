/**
 * RUSTEXEC1: a land attempt on rust/** with a red G2 refuses before publish
 * and records the failing gate receipt in the repo's rust-gate-receipts ledger.
 */
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rustGateReceiptPath, type RustGateReceipt } from "../../src/rust-lane.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { command, git } from "../cli/private-index-land.helpers.ts";
import { exactParentSetup, expectUnpublished } from "../cli/land-exact-parent.helpers.ts";

const RUST_PATH = "rust/crates/pipeline-core/src/lib.rs";

test("land on rust/** with a red G2 refuses before publish and records the receipt", () => {
	const setup = exactParentSetup();
	git(setup.work, ["switch", "-q", "reviewed"]);
	mkdirSync(join(setup.work, "rust", "crates", "pipeline-core", "src"), { recursive: true });
	writeFileSync(join(setup.work, RUST_PATH), "pub fn piece() -> u8 { 1 }\n");
	git(setup.work, ["add", "--", RUST_PATH]);
	git(setup.work, ["commit", "--amend", "-m", "feat(rust): reviewed exact-parent commit [test]"]);
	const reviewed = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);

	const rchLog = join(setup.copyRoot, "rch-calls.log");
	writeFileSync(rchLog, "");
	const fakeRch = join(setup.fakeBin, "rch");
	writeFileSync(fakeRch, [
		"#!/bin/sh",
		'printf "%s\\n" "$*" >> "$RCH_CALL_LOG"',
		'case "$*" in',
		'  *clippy*) printf "error: clippy G2 is red\\n" >&2; exit 1 ;;',
		'  *) printf "Selected worker: contabo-1\\nRemote command finished: exit=0\\n" ;;',
		"esac",
		"",
	].join("\n"));
	chmodSync(fakeRch, 0o755);

	const hold = [
		{ agent: "DarkFern", path: "reviewed.txt", exclusive: true, remaining_seconds: 3600 },
		{ agent: "DarkFern", path: RUST_PATH, exclusive: true, remaining_seconds: 3600 },
	];
	const result = command(setup.work, ["--exact-parent", reviewed, "--apply", "--yes"], hold,
		{ amDir: setup.fakeBin, gitEnv: { ...setup.env, RCH_CALL_LOG: rchLog } });
	expect(result.status).not.toBe(0);
	const first = (result.body["errors"] as { code?: string; message?: string }[] | undefined)?.[0];
	expect(first?.code).toBe("LAND_RUST_GATE_RED");
	expect(first?.message).toContain("G2 clippy");
	expectUnpublished(setup, reviewed);

	const calls = readFileSync(rchLog, "utf8");
	expect(calls).toContain("cargo fmt --all -- --check");
	expect(calls).toContain("cargo clippy -j 2 --all-targets -- -D warnings -W clippy::pedantic -W clippy::nursery");
	const receipts = readFileSync(rustGateReceiptPath(setup.work), "utf8")
		.trim().split("\n").map((line) => JSON.parse(line) as RustGateReceipt);
	const red = receipts.find((receipt) => receipt.candidate === reviewed && receipt.gate === "G2");
	expect(red?.status).toBe("FAIL");
	expect(red?.rc).toBe(1);
	expect(red?.worker).toBeNull();
}, fixtureDeadlineS(120) * 1000);
