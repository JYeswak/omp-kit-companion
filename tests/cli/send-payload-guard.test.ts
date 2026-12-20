import { afterAll, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { paneRunsShell, refuseShellPayload } from "../../src/tern-native.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { seatSendFixture } from "./seat-send-fixture.ts";

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratchTmp = ownedTmp("send-payload-guard-test", { root: scratchRoot });
const scratch = scratchTmp.path;
afterAll(() => scratchTmp.cleanup());

// --- unit: shell detection ---
test("shells by name, login dash, and full path", () => {
	for (const cmd of ["zsh", "bash", "sh", "fish", "-zsh", "/bin/bash", "/usr/local/bin/fish"]) {
		expect(paneRunsShell(cmd)).toBe(true);
	}
});

test("agent panes and empties are not shells", () => {
	for (const cmd of ["omp", "claude", "codex", "node", "bun", "vim", ""]) {
		expect(paneRunsShell(cmd)).toBe(false);
	}
});

// --- unit: payload matcher ---
test("fire rows refused with naming rule", () => {
	expect(refuseShellPayload("tmux kill-server")?.rule).toBe("send-payload-tmux-kill-server");
	expect(refuseShellPayload("sudo tmux -S /tmp/x kill-server")?.rule).toBe("send-payload-tmux-kill-server");
	expect(refuseShellPayload("echo hi; pkill -9 ollama")?.rule).toBe("send-payload-pattern-kill");
	expect(refuseShellPayload("FOO=1 pkill agent")?.rule).toBe("send-payload-pattern-kill");
	expect(refuseShellPayload("rm -rf ~")?.rule).toBe("send-payload-rmrf-critical");
	expect(refuseShellPayload("sudo rm -fr /")?.rule).toBe("send-payload-rmrf-critical");
	expect(refuseShellPayload("rm -r -f /*")?.rule).toBe("send-payload-rmrf-critical");
});

test("quiet rows pass: prose, benign, near-names", () => {
	expect(refuseShellPayload("ls")).toBeNull();
	expect(refuseShellPayload("never pkill the watcher, wait for your PID")).toBeNull();
	expect(refuseShellPayload("the tmux kill-server incident is documented")).toBeNull();
	expect(refuseShellPayload("rm -rf ./build-cache")).toBeNull();
	expect(refuseShellPayload("rm -rf build")).toBeNull();
	expect(refuseShellPayload("rm old.txt")).toBeNull();
	expect(refuseShellPayload("rmpkill is not a command")).toBeNull();
	expect(refuseShellPayload("my tmux-kill-server-wrapper helps")).toBeNull();
});

test("control: shell words are delivered as prose through a fresh native seat", async () => {
	const f = await seatSendFixture({ scratch });
	const got = await f.prove({ message: "tmux kill-server" });
	expect(got.status).toBe("OK");
	expect(got.sends).toBe(1);
	expect(f.h.sent).toHaveLength(1);
	expect(f.h.sent[0]!.content).toContain("tmux kill-server");
});

// --- regex budget: long near-miss stays fast ---
test("64KB near-miss completes quickly", () => {
	const near = "pkill".padStart(1024, "x").repeat(64).slice(0, 65536);
	const start = Date.now();
	expect(refuseShellPayload(near)).toBeNull();
	expect(Date.now() - start).toBeLessThan(1000);
	const nearRm = ("rm -" + "r".repeat(500) + " ").repeat(200).slice(0, 65536);
	const start2 = Date.now();
	expect(refuseShellPayload(nearRm)).toBeNull();
	expect(Date.now() - start2).toBeLessThan(1000);
});
