/**
 * RUSTEXPORT1: verify replays the Rust gates on landed exports through rch, while
 * an exact empty scaffold workspace skips them cleanly and every non-empty,
 * malformed, or nested-crate manifest fails closed through G1/G2/G8.
 */
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { RUST_GATE_PREFIX, rustVerifyGateOnExport, type RustGateRunner } from "../../src/rust-lane.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

test("TSD-only export with empty Rust workspace skips the Rust gates without RUST_GATE_RED", async () => {
	const tmp = ownedTmp("rust-verify-empty", { bead: "ompkit-vv8z3u" });
	try {
		mkdirSync(join(tmp.path, "rust"), { recursive: true });
		writeFileSync(join(tmp.path, "rust", "Cargo.toml"), readFileSync(join(REPO_ROOT, "rust", "Cargo.toml"), "utf8"), "utf8");
		const calls: string[] = [];
		const runner: RustGateRunner = (gate) => {
			calls.push(gate.id);
			return { rc: 1, stderr: "error: Failed to find targets for -p; check the package name\n" };
		};
		const log: string[] = [];
		expect(await rustVerifyGateOnExport(tmp.path, {}, log, runner)).toBeNull();
		expect(calls).toEqual([]);
		expect(log.join("\n")).toContain("empty Cargo workspace");
		expect(log.join("\n")).not.toContain("RUST_GATE_RED");
	} finally {
		tmp.cleanup();
	}
});

test("verify fails closed when an empty-member workspace still contains a crate manifest", async () => {
	const tmp = ownedTmp("rust-verify-nested", { bead: "ompkit-vv8z3u" });
	try {
		mkdirSync(join(tmp.path, "rust", "crates", "pipeline-core", "src"), { recursive: true });
		writeFileSync(join(tmp.path, "rust", "Cargo.toml"), readFileSync(join(REPO_ROOT, "rust", "Cargo.toml"), "utf8"), "utf8");
		writeFileSync(join(tmp.path, "rust", "crates", "pipeline-core", "Cargo.toml"), "[package]\nname = \"pipeline-core\"\nversion = \"0.0.0\"\n", "utf8");
		const calls: string[] = [];
		const runner: RustGateRunner = (gate) => {
			calls.push(gate.id);
			return { rc: 0, stdout: "Selected worker: contabo-2\nRemote command finished: exit=0\n" };
		};
		expect(await rustVerifyGateOnExport(tmp.path, {}, [], runner)).toBeNull();
		expect(calls).toEqual(["G1", "G2", "G8"]);
	} finally {
		tmp.cleanup();
	}
});

test("verify runs the Rust gates when the scaffold resolver is not 2", async () => {
	const tmp = ownedTmp("rust-verify-resolver-99", { bead: "ompkit-vv8z3u" });
	try {
		mkdirSync(join(tmp.path, "rust"), { recursive: true });
		const scaffold = readFileSync(join(REPO_ROOT, "rust", "Cargo.toml"), "utf8");
		writeFileSync(join(tmp.path, "rust", "Cargo.toml"), scaffold.replace('resolver = "2"', 'resolver = "99"'), "utf8");
		const calls: string[] = [];
		expect(await rustVerifyGateOnExport(tmp.path, {}, [], (gate) => {
			calls.push(gate.id);
			return { rc: 0, stdout: "Selected worker: contabo-2\nRemote command finished: exit=0\n" };
		})).toBeNull();
		expect(calls).toEqual(["G1", "G2", "G8"]);
		const red = await rustVerifyGateOnExport(tmp.path, {}, [], () => ({ rc: 1, stderr: "error: invalid resolver\n" }));
		expect(red).toContain("RUST_GATE_RED");
	} finally {
		tmp.cleanup();
	}
});

test("verify runs the Rust gates when tracked target contains a crate manifest", async () => {
	const tmp = ownedTmp("rust-verify-target-manifest", { bead: "ompkit-vv8z3u" });
	try {
		mkdirSync(join(tmp.path, "rust", "target", "package"), { recursive: true });
		writeFileSync(join(tmp.path, "rust", "Cargo.toml"), readFileSync(join(REPO_ROOT, "rust", "Cargo.toml"), "utf8"), "utf8");
		writeFileSync(join(tmp.path, "rust", "target", "Cargo.toml"), "[package]\nname = \"tracked-target\"\nversion = \"0.0.0\"\n", "utf8");
		const calls: string[] = [];
		expect(await rustVerifyGateOnExport(tmp.path, {}, [], (gate) => {
			calls.push(gate.id);
			return { rc: 0, stdout: "Selected worker: contabo-2\nRemote command finished: exit=0\n" };
		})).toBeNull();
		expect(calls).toEqual(["G1", "G2", "G8"]);
	} finally {
		tmp.cleanup();
	}
});

test("verify runs the Rust gates when a quoted package table sits beside an empty workspace", async () => {
	const tmp = ownedTmp("rust-verify-quoted-package", { bead: "ompkit-vv8z3u" });
	try {
		mkdirSync(join(tmp.path, "rust", "src"), { recursive: true });
		writeFileSync(join(tmp.path, "rust", "Cargo.toml"), "[\"package\"]\nname = \"pipeline-core\"\nversion = \"0.0.0\"\nedition = \"2021\"\n\n[workspace]\nresolver = \"2\"\nmembers = []\n", "utf8");
		writeFileSync(join(tmp.path, "rust", "src", "lib.rs"), "pub fn answer() -> u32 { 42 }\n", "utf8");
		const calls: string[] = [];
		expect(await rustVerifyGateOnExport(tmp.path, {}, [], (gate) => {
			calls.push(gate.id);
			return { rc: 0, stdout: "Selected worker: contabo-2\nRemote command finished: exit=0\n" };
		})).toBeNull();
		expect(calls).toEqual(["G1", "G2", "G8"]);
		const red = await rustVerifyGateOnExport(tmp.path, {}, [], () => ({ rc: 1, stderr: "error: could not compile pipeline-core\n" }));
		expect(red).toContain("RUST_GATE_RED");
	} finally {
		tmp.cleanup();
	}
});

test("verify runs the Rust gates when workspace members is malformed", async () => {
	const tmp = ownedTmp("rust-verify-malformed-members", { bead: "ompkit-vv8z3u" });
	try {
		mkdirSync(join(tmp.path, "rust"), { recursive: true });
		writeFileSync(join(tmp.path, "rust", "Cargo.toml"), "[workspace]\nmembers = [1]\n", "utf8");
		const calls: string[] = [];
		expect(await rustVerifyGateOnExport(tmp.path, {}, [], (gate) => {
			calls.push(gate.id);
			return { rc: 0, stdout: "Selected worker: contabo-2\nRemote command finished: exit=0\n" };
		})).toBeNull();
		expect(calls).toEqual(["G1", "G2", "G8"]);
	} finally {
		tmp.cleanup();
	}
});

test("verify runs the Rust gates when the workspace manifest does not parse", async () => {
	const tmp = ownedTmp("rust-verify-unparseable", { bead: "ompkit-vv8z3u" });
	try {
		mkdirSync(join(tmp.path, "rust"), { recursive: true });
		writeFileSync(join(tmp.path, "rust", "Cargo.toml"), "[workspace\nmembers = []\n", "utf8");
		const calls: string[] = [];
		expect(await rustVerifyGateOnExport(tmp.path, {}, [], (gate) => {
			calls.push(gate.id);
			return { rc: 0, stdout: "Selected worker: contabo-2\nRemote command finished: exit=0\n" };
		})).toBeNull();
		expect(calls).toEqual(["G1", "G2", "G8"]);
	} finally {
		tmp.cleanup();
	}
});

test("verify replays the Rust gates on a non-empty workspace through rch and fails closed on red", async () => {
	const tmp = ownedTmp("rust-verify-workspace", { bead: "ompkit-vv8z3u" });
	try {
		mkdirSync(join(tmp.path, "rust"), { recursive: true });
		writeFileSync(join(tmp.path, "rust", "Cargo.toml"), "[workspace]\nresolver = \"2\"\nmembers = [\"crates/pipeline-core\"]\n", "utf8");
		const calls: string[] = [];
		const log: string[] = [];
		expect(await rustVerifyGateOnExport(tmp.path, {}, log, (gate) => {
			calls.push(gate.id);
			return { rc: 0, stdout: "Selected worker: contabo-2\nRemote command finished: exit=0\n" };
		})).toBeNull();
		expect(calls).toEqual(["G1", "G2", "G8"]);
		const red = await rustVerifyGateOnExport(tmp.path, {}, [], (gate) => gate.id === "G8"
			? { rc: 1, stderr: "conformance row failed\n" }
			: { rc: 0, stdout: "Selected worker: contabo-2\nRemote command finished: exit=0\n" });
		expect(red).toContain("RUST_GATE_RED");
	} finally {
		tmp.cleanup();
	}
});

test("verify replays the Rust gates on the landed export through rch", async () => {
	const tmp = ownedTmp("rust-verify-export", { bead: "ompkit-0ckbe.5" });
	try {
		mkdirSync(join(tmp.path, "rust"), { recursive: true });
		const calls: { id: string; cwd: string; command: string }[] = [];
		const runner: RustGateRunner = (gate, cwd) => {
			calls.push({ id: gate.id, cwd, command: gate.command });
			return { rc: 0, stdout: "Selected worker: contabo-2\nRemote command finished: exit=0\n" };
		};
		const log: string[] = [];
		expect(await rustVerifyGateOnExport(tmp.path, {}, log, runner)).toBeNull();
		expect(calls.map((call) => call.id)).toEqual(["G1", "G2", "G8"]);
		for (const call of calls) {
			expect(call.cwd).toBe(join(tmp.path, "rust"));
			expect(call.command.startsWith(`${RUST_GATE_PREFIX} `)).toBe(true);
		}
		expect(log.join("\n")).toContain("G8 conformance");
		const red = await rustVerifyGateOnExport(tmp.path, {}, [], (gate) => gate.id === "G8"
			? { rc: 1, stderr: "conformance row failed\n" }
			: { rc: 0, stdout: "Selected worker: contabo-2\nRemote command finished: exit=0\n" });
		expect(red).toContain("G8 conformance");
	} finally {
		tmp.cleanup();
	}
});
