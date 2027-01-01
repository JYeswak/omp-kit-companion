/**
 * RUSTEXEC1: Rust packets name the owning crate gate set and exact rch commands;
 * the loaded role prompt carries the Rust+rch stanza; a planted fixture with no
 * Rust stanza or a rust/** bead routed to TS gates exits 1.
 */
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildBeadPacket, PACKET_BUDGET_BYTES, type BeadPacketInput } from "../../src/bead-packet.ts";
import { buildRolePrompt } from "../../src/bead-pipeline.ts";
import { RUST_GATE_PREFIX, rustLanePacket, rustVerifyGateOnExport, type RustGateRunner } from "../../src/rust-lane.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixture } from "../cli/fixture-process.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");

function rustPacketInput(over: Partial<BeadPacketInput> = {}): BeadPacketInput {
	return {
		bead: "kit-rust-1",
		role: "builder",
		repo: "/tmp/repo", // tempsafe: inert packet fixture, never created on disk
		parentSha: "abc1234",
		ownedPaths: ["rust/crates/pipeline-core/src/lib.rs"],
		excluded: [],
		acceptance: ["echo accept-one"],
		passingControl: "echo control",
		plantedFailure: "false",
		gateContract: "gates",
		pitfalls: [],
		output: { resultFile: "/tmp/kit-rust-1.builder.result.json", candidateSha: "" }, // tempsafe: inert packet fixture, never created on disk
		...over,
	};
}

test("a Rust-path bead packet names the owning crate gate set and exact rch commands", () => {
	const { packet, bytes } = buildBeadPacket(rustPacketInput());
	expect(bytes).toBeLessThanOrEqual(PACKET_BUDGET_BYTES);
	expect(packet.rustLane).toBeDefined();
	expect(packet.rustLane!.crate).toBe("pipeline-core");
	expect(packet.rustLane!.crates).toEqual(["pipeline-core"]);
	expect(packet.rustLane!.gateSet).toEqual(["G1", "G2", "G3", "G4", "G5", "G6", "G7", "G8"]);
	const gates = packet.rustLane!.gates;
	for (const gate of gates) expect(gate.command.startsWith(`${RUST_GATE_PREFIX} `)).toBe(true);
	expect(gates.find((gate) => gate.id === "G2")?.command).toBe(
		"RCH_VISIBILITY=verbose rch exec -- cargo clippy -j 2 --all-targets -- -D warnings -W clippy::pedantic -W clippy::nursery",
	);
	expect(gates.find((gate) => gate.id === "G5")?.command).toBe(
		"RCH_VISIBILITY=verbose rch exec -- cargo check -j 2 -p pipeline-core --no-default-features",
	);
	expect(gates.find((gate) => gate.id === "G6")?.command).toBe("RCH_VISIBILITY=verbose rch exec -- cargo test -j 2 -p pipeline-core");
	expect(rustLanePacket(["src/bead-pipeline.ts"])).toBeNull();
});

test("every role prompt carries the Rust+rch stanza and stays a byte-exact mirror of its prompt file", () => {
	const packet = buildBeadPacket(rustPacketInput()).packet;
	for (const role of ["builder", "reviewer", "verifier"] as const) {
		const prompt = buildRolePrompt(role, JSON.stringify(packet));
		expect(prompt).toContain("Rust lane:");
		expect(prompt).toContain("rustLane");
		expect(prompt).toContain("rch exec -- cargo");
		expect(prompt).toContain("rust/**");
		const fromFile = readFileSync(join(REPO_ROOT, "prompts", `pipeline-${role}@v1.md`), "utf8");
		expect(buildRolePrompt(role, "<PACKET_JSON>")).toBe(fromFile);
	}
});

function runFixtureFile(fixture: unknown): ReturnType<typeof runFixture> {
	const tmp = ownedTmp("rust-lane-fixture", { bead: "ompkit-0ckbe.5" });
	try {
		const file = join(tmp.path, "fixture.json");
		writeFileSync(file, JSON.stringify(fixture), "utf8");
		return runFixture([process.execPath, join(REPO_ROOT, "scripts", "rust-lane-fixture.ts"), file], { cwd: REPO_ROOT, label: "rust-lane-fixture" });
	} finally {
		tmp.cleanup();
	}
}

test("a prompt fixture with no Rust stanza exits 1", () => {
	const prompt = buildRolePrompt("builder", "<PACKET_JSON>").split("\n").filter((line) => !line.startsWith("Rust lane:")).join("\n");
	const result = runFixtureFile({ prompt, ownedPaths: ["rust/crates/pipeline-core/src/lib.rs"], routedTo: "rust", gates: rustLanePacket(["rust/crates/pipeline-core/src/lib.rs"])!.gates });
	expect(result.rc).toBe(1);
	expect(new TextDecoder().decode(result.stderr)).toContain("Rust stanza");
});

test("a rust/** bead fixture routed to TS gates exits 1", () => {
	const prompt = buildRolePrompt("builder", "<PACKET_JSON>");
	const toTs = runFixtureFile({ prompt, ownedPaths: ["rust/crates/pipeline-core/src/lib.rs"], routedTo: "ts", gates: [{ id: "G1", command: "bun test tests/pipeline/rust-lane.test.ts" }] });
	expect(toTs.rc).toBe(1);
	expect(new TextDecoder().decode(toTs.stderr)).toContain("TS gates");
	const tsCommand = runFixtureFile({ prompt, ownedPaths: ["rust/crates/pipeline-core/src/lib.rs"], routedTo: "rust", gates: [{ id: "G1", command: "bun test tests/pipeline/rust-lane.test.ts" }] });
	expect(tsCommand.rc).toBe(1);
	expect(new TextDecoder().decode(tsCommand.stderr)).toContain("TS gate command");
});

test("a complete Rust prompt/routing fixture exits 0", () => {
	const prompt = buildRolePrompt("builder", "<PACKET_JSON>");
	const result = runFixtureFile({ prompt, ownedPaths: ["rust/crates/pipeline-core/src/lib.rs"], routedTo: "rust", gates: rustLanePacket(["rust/crates/pipeline-core/src/lib.rs"])!.gates });
	expect(result.rc).toBe(0);
}, fixtureDeadlineS(30) * 1000);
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
