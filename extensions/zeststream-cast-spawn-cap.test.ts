import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fixtureDeadlineS, runFixtureAsync } from "../tests/cli/fixture-process.ts";
import {
  buildSpawnCapPayload,
  createSpawnCapToolBridge,
  createSpawnCapUserBashBridge,
  evaluateSpawnCapResult,
  type SpawnCapPayload,
  type SpawnCapRunner,
  type SpawnCapRunResult,
} from "./zeststream-cast-spawn-cap.ts";
import type * as SpawnCapModule from "./zeststream-cast-spawn-cap.ts";

const targetCommand = "ntm add zeststream-cast --cod=1";
// plant-parent.sh selects the parent module at runtime without replacing the candidate tests.
const moduleUnderTest = process.env.SPAWN_CAP_MODULE ?? "./zeststream-cast-spawn-cap.ts";
const scriptPath = process.env.SPAWN_CAP_SCRIPT
  ?? join(homedir(), "Developer", "control-plane", "bin", "zeststream-cast-spawn-cap.sh");

function allowResult(): SpawnCapRunResult {
  return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
}

function denyResult(): SpawnCapRunResult {
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "fixture cap reached",
      },
    }),
    stderr: "",
    timedOut: false,
  };
}

test("allows a target command below the native cap", async () => {
  let received: SpawnCapPayload | undefined;
  const bridge = createSpawnCapToolBridge(async (payload) => {
    received = payload;
    return allowResult();
  });

  await expect(
    bridge.handle({ type: "tool_call", toolName: "bash", toolCallId: "under-cap", input: { command: targetCommand } }),
  ).resolves.toBeUndefined();
  expect(received).toEqual(buildSpawnCapPayload(targetCommand));
});

test("non-matching command never spawns", async () => {
  const { createSpawnCapToolBridge, createSpawnCapUserBashBridge }: typeof SpawnCapModule =
    await import(moduleUnderTest);
  let calls = 0;
  const stalled: SpawnCapRunner = () => {
    calls += 1;
    return new Promise(() => {});
  };
  const tool = createSpawnCapToolBridge(stalled);
  const user = createSpawnCapUserBashBridge(stalled);

  const results = await Promise.all([
    tool.handle({ type: "tool_call", toolName: "bash", input: { command: "uptime" } }),
    user.handle({ type: "user_bash", command: "uptime" }),
  ]);
  expect(results).toEqual([undefined, undefined]);
  expect(calls).toBe(0);
}, fixtureDeadlineS(1) * 1000);

test("denies a target at cap through tool_call", async () => {
  const bridge = createSpawnCapToolBridge(async () => denyResult());

  await expect(
    bridge.handle({ type: "tool_call", toolName: "bash", toolCallId: "at-cap", input: { command: targetCommand } }),
  ).resolves.toEqual({ block: true, reason: "fixture cap reached" });
});

test("returns a failed BashResult for a denied user_bash without execution", async () => {
  let executed = false;
  const bridge = createSpawnCapUserBashBridge(async () => denyResult());

  const result = await bridge.handle({
    type: "user_bash",
    command: targetCommand,
    excludeFromContext: false,
    cwd: "/tmp",
  });
  if (result === undefined) executed = true;

  expect(result?.result).toMatchObject({
    output: "fixture cap reached",
    exitCode: 126,
    cancelled: false,
    timedOut: false,
    truncated: false,
    workingDir: "/tmp",
  });
  expect(executed).toBeFalse();
});

test("fails closed for malformed native output and spawn failure; ignores foreign events", async () => {
  const malformed = createSpawnCapToolBridge(async () => ({
    exitCode: 0,
    stdout: "not-json",
    stderr: "",
    timedOut: false,
  }));
  await expect(
    malformed.handle({ type: "tool_call", toolName: "bash", toolCallId: "malformed", input: { command: targetCommand } }),
  ).resolves.toEqual({ block: true, reason: "zeststream-cast spawn cap returned malformed output; refusing the Bash call" });

  const spawnFailure = createSpawnCapToolBridge(async () => {
    throw new Error("synthetic spawn failure");
  });
  await expect(
    spawnFailure.handle({ type: "tool_call", toolName: "bash", toolCallId: "spawn-failure", input: { command: targetCommand } }),
  ).resolves.toEqual({ block: true, reason: "zeststream-cast spawn cap failed; refusing the Bash call" });

  const foreign = createSpawnCapUserBashBridge(async () => denyResult());
  await expect(foreign.handle({ type: "tool_call" })).resolves.toBeUndefined();
});

test("rejects unknown native decisions", () => {
  expect(evaluateSpawnCapResult({
    exitCode: 0,
    stdout: '{"hookSpecificOutput":{"permissionDecision":"allow"}}',
    stderr: "",
    timedOut: false,
  })).toEqual({ kind: "deny", reason: "zeststream-cast spawn cap returned an unknown decision; refusing the Bash call" });
});

test("matching command keeps fail-closed", async () => {
  const { createSpawnCapToolBridge, createSpawnCapUserBashBridge }: typeof SpawnCapModule =
    await import(moduleUnderTest);
  const received: SpawnCapPayload[] = [];
  const timeout: SpawnCapRunner = async (payload) => {
    received.push(payload);
    return { exitCode: 0, stdout: "", stderr: "", timedOut: true };
  };
  const reason = "zeststream-cast spawn cap timed out; refusing the Bash call";

  const tool = createSpawnCapToolBridge(timeout);
  await expect(tool.handle({ type: "tool_call", toolName: "bash", input: { command: targetCommand } }))
    .resolves.toEqual({ block: true, reason });

  const user = createSpawnCapUserBashBridge(timeout);
  await expect(user.handle({ type: "user_bash", command: targetCommand }))
    .resolves.toMatchObject({ result: { exitCode: 126, output: reason } });

  const payload = { tool_name: "Bash", tool_input: { command: targetCommand } };
  expect(received).toEqual([payload, payload]);
});

// The shell checks literal substrings anywhere in the text, not shell words or flags.
const corpus = [
  ["uptime", false],
  ["git status", false],
  ["ntm add zeststream-cast", false],
  ["ntm.real add zeststream-cast", false],
  ["ntm add zeststream-cast --claude", false],
  ["ntm add another-session --cod=1", false],
  ["ntm attach zeststream-cast --cod", false],
  ["ntm add 'zeststream-cast' --cod", false],
  ['ntm add "zeststream-cast" --cod', false],
  ["ntm  add zeststream-cast --cod=1", false],
  ["ntm add\tzeststream-cast --cod=1", false],
  ["ntm-real add zeststream-cast --cod=1", false],
  ["NTM add zeststream-cast --cod=1", false],
  ["ntm add zeststream-cast --COD", false],
  ["ntm add zeststream-cast -cod", false],
  ["ntm add zeststream-cast --co", false],
  [targetCommand, true],
  ["ntm.real add zeststream-cast --cod", true],
  ["/opt/bin/ntm.real add zeststream-cast --cod=0", true],
  ["ntm add zeststream-castaway --cod", true],
  ["other-ntm add zeststream-cast --cod", true],
  ["ntm add zeststream-cast --codex", true],
  ["ntm add zeststream-cast; printf '%s' --cod", true],
  ['printf "%s" "ntm add zeststream-cast --cod"', true],
  ["printf '%s' --cod; ntm.real add zeststream-cast", true],
  ["ntm add zeststream-cast\n--cod", true],
] as const;

test("prefilter agrees with script (offline corpus)", async () => {
  const { needsSpawnCapCheck }: typeof SpawnCapModule = await import(moduleUnderTest);
  expect(typeof needsSpawnCapCheck).toBe("function");
  for (const [command, requiresCheck] of corpus) {
    expect(needsSpawnCapCheck(command), command).toBe(requiresCheck);
  }
});

test.skipIf(!existsSync(scriptPath))(
  "prefilter agrees with script (live oracle; skipped when the control-plane script is absent)",
  async () => {
    const { needsSpawnCapCheck }: typeof SpawnCapModule = await import(moduleUnderTest);
    expect(typeof needsSpawnCapCheck).toBe("function");
    const decoder = new TextDecoder();
    for (const [command, requiresCheck] of corpus) {
      const result = await runFixtureAsync([scriptPath], {
        cwd: import.meta.dir,
        env: { ...process.env, ZESTSTREAM_CAST_CODEX_PANE_COUNT: "9", ZESTSTREAM_CAST_CODEX_PANE_CAP: "4" },
        stdin: `${JSON.stringify(buildSpawnCapPayload(command))}\n`,
      });
      const stdout = decoder.decode(result.stdout);
      expect(result.rc, command).toBe(0);
      expect(decoder.decode(result.stderr), command).toBe("");
      if (requiresCheck) {
        const verdict = JSON.parse(stdout).hookSpecificOutput;
        expect(verdict.permissionDecision, command).toBe("deny");
        expect(verdict.permissionDecisionReason, command).toContain("codex pane cap reached (9/4)");
      } else {
        expect(stdout, command).toBe("");
      }
      expect(needsSpawnCapCheck(command), command).toBe(stdout !== "");
    }
  },
  fixtureDeadlineS() * 1000,
);
