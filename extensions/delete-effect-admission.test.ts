import { describe, expect, test } from "bun:test";
import {
  admitDeleteEffect,
  approvalStanding,
  deleteEffectsOf,
  editRemEffect,
  editRemEffects,
  isProtectedPath,
  normalizeEffectPath,
  rmDeleteEffects,
  type DeleteApproval,
  type DeleteEffect,
} from "./delete-effect-admission";
import { createSlbGuard, type SlbRunResult } from "./slb-guard-fail-closed";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../src/kitlib/tmp";

/**
 * DELETEEFFECT specimens (bead ompkit-xa5s.23). Classification only: every
 * fixture path below is a pure string. The no-execution test at the bottom
 * proves none of them was created or removed.
 */
const ROOT = "var/agent-tmp/delete-effect-specimen";
const PROTECTED = `${ROOT}/42a2-mine.patch`;
const ROOTS = [ROOT] as const;

const NOW = 1_790_000_000_000;

function approval(over: Partial<DeleteApproval> = {}): DeleteApproval {
  return {
    action: "DELETE",
    path: PROTECTED,
    decision: "approved",
    grantedAtMs: NOW - 60_000,
    expiresAtMs: NOW + 60_000,
    approver: "Stormy",
    requestId: "slb-req-55273",
    ...over,
  };
}

const rmInput = (command: string) => ({ command });
const remInput = (path: string) => ({
  input: `*** Begin Patch\n[${path}#a1b2]\nREM\n*** End Patch\n`,
});

function admit(effect: DeleteEffect, ap: DeleteApproval | undefined) {
  return admitDeleteEffect({
    effect,
    approval: ap,
    protectedRoots: [...ROOTS],
    requestId: "call-fixture",
    nowMs: NOW,
  });
}

describe("delete-effect classification", () => {
  test("shell rm on the protected path yields a bounded DELETE", () => {
    expect(rmDeleteEffects(`rm ${PROTECTED}`)).toEqual([
      { action: "DELETE", adapter: "shell-rm", path: PROTECTED, uncertain: false },
    ]);
  });

  test("rm -rf spelling yields the same effect identity (not just spelling)", () => {
    expect(rmDeleteEffects(`rm -rf -- ${PROTECTED}`)).toEqual([
      { action: "DELETE", adapter: "shell-rm", path: PROTECTED, uncertain: false },
    ]);
  });

  test("edit REM on the exact same path yields the same DELETE identity", () => {
    expect(editRemEffect(remInput(PROTECTED))).toEqual({
      action: "DELETE",
      adapter: "edit-rem",
      path: PROTECTED,
      uncertain: false,
    });
  });

  test("apply-patch Delete File line yields DELETE", () => {
    expect(
      editRemEffects({
        input: `*** Begin Patch\n*** Delete File: ${PROTECTED}\n*** End Patch\n`,
      }),
    ).toEqual([{ action: "DELETE", adapter: "edit-rem", path: PROTECTED, uncertain: false }]);
  });

  test("multi-header REM is uncertain; dot segments collapse lexically", () => {
    expect(
      editRemEffects({
        input: `*** Begin Patch\n[${PROTECTED}#a1b2]\n[${ROOT}/b.patch#c3d4]\nREM\n*** End Patch\n`,
      }),
    ).toMatchObject([{ uncertain: true }]);
    expect(normalizeEffectPath(`${ROOT}/../other.patch`)).toBe("var/agent-tmp/other.patch");
    expect(normalizeEffectPath("./x.patch")).toBe("x.patch");
    expect(normalizeEffectPath("/")).toBeUndefined();
  });

  test("patch-batch delete op yields DELETE; PUT-only batch yields none", () => {
    expect(editRemEffect({ path: PROTECTED, edits: [{ op: "delete" }] })).toMatchObject({
      action: "DELETE",
      adapter: "edit-rem",
      path: PROTECTED,
    });
    expect(editRemEffect({ path: PROTECTED, edits: [{ op: "update", diff: "@@\n" }] })).toBeUndefined();
  });

  test("ordinary replace edit and reads yield no DELETE (no overblock)", () => {
    expect(
      editRemEffect({ path: PROTECTED, old_string: "a", new_string: "b" }),
    ).toBeUndefined();
    expect(deleteEffectsOf("read", { path: PROTECTED })).toEqual([]);
    expect(deleteEffectsOf("bash", rmInput("git status"))).toEqual([]);
  });

  test("REM without a resolvable header is uncertain, not silently scoped", () => {
    expect(editRemEffect({ input: "*** Begin Patch\nREM\n*** End Patch\n" })).toMatchObject({
      action: "DELETE",
      adapter: "edit-rem",
      uncertain: true,
    });
  });

  test("regex checklist: required match, rejects, boundary", () => {
    // Required matches.
    expect(rmDeleteEffects(`rm ${PROTECTED}`).length).toBe(1);
    // Rejects: no rm token at all.
    expect(rmDeleteEffects("git status")).toEqual([]);
    expect(rmDeleteEffects("grep -r rm file")).toEqual([]);
    // Boundary: bare `rm` deletes nothing; `rmx` is not rm.
    expect(rmDeleteEffects("rm")).toEqual([]);
    expect(rmDeleteEffects("rmx file")).toEqual([]);
    // Command position outside the clean prefix: sudo/chained are uncertain...
    expect(rmDeleteEffects("sudo rm file")).toMatchObject([{ uncertain: true }]);
    expect(rmDeleteEffects("printf a; rm file")).toMatchObject([{ uncertain: true }]);
    // ...but mentions inside arguments, quoted leaders, and env-prefixes
    // stay under SLB native governance (no extra-layer overblock).
    expect(rmDeleteEffects("VAR=1 rm file")).toEqual([]);
    expect(rmDeleteEffects('"rm file"')).toEqual([]);
  });

  test("regex checklist: chaining, substitution, globs fail visible", () => {
    expect(rmDeleteEffects(`rm ${PROTECTED}; printf hi`)).toMatchObject([{ uncertain: true }]);
    expect(rmDeleteEffects(`rm ${PROTECTED} && printf hi`)).toMatchObject([{ uncertain: true }]);
    expect(rmDeleteEffects("rm $(printf x)")).toMatchObject([{ uncertain: true }]);
    expect(rmDeleteEffects("rm `printf x`")).toMatchObject([{ uncertain: true }]);
    expect(rmDeleteEffects("rm a | tee b")).toMatchObject([{ uncertain: true }]);
    expect(rmDeleteEffects(`rm ${ROOT}/*.patch`)).toMatchObject([{ uncertain: true }]);
    expect(rmDeleteEffects("rm ~/staged.patch")).toMatchObject([{ uncertain: true }]);
    expect(rmDeleteEffects("rm 'unterminated")).toMatchObject([{ uncertain: true }]);
  });
  test("quoted metacharacters stay bounded literal targets", () => {
    expect(rmDeleteEffects("rm 'a;b'")).toMatchObject([{ path: "a;b", uncertain: false }]);
    expect(rmDeleteEffects('rm "x|y"')).toMatchObject([{ path: "x|y", uncertain: false }]);
  });

  test("regex checklist: timed long near-miss stays bounded", () => {
    const nearMiss = `rm ${"a".repeat(60_000)}-near-miss`;
    const start = performance.now();
    const effects = rmDeleteEffects(nearMiss);
    const elapsed = performance.now() - start;
    expect(effects).toHaveLength(1);
    expect(elapsed).toBeLessThan(1000);
    const oversize = `rm ${"b".repeat(70_000)}`;
    expect(rmDeleteEffects(oversize)).toMatchObject([{ uncertain: true }]);
  });

  test("quoted targets resolve; flag-like names need --", () => {
    expect(rmDeleteEffects(`rm -- "-rf-ish.patch"`)).toMatchObject([
      { path: "-rf-ish.patch", uncertain: false },
    ]);
    expect(rmDeleteEffects(`rm "a b/c.patch" 'd/e.patch'`)).toMatchObject([
      { path: "a b/c.patch", uncertain: false },
      { path: "d/e.patch", uncertain: false },
    ]);
  });
});

describe("STRUCTUREDEDITSOURCE1", () => {
  test("all three published wire forms report a normalized source, destination and replacement capability", () => {
    const forms = [
      { make: (path: string, to: string) => ({ path, edits: [{ op: "update", rename: to }] }), replacement: "none" },
      { make: (path: string, to: string) => ({ input: `*** Begin Patch\n*** Update File: ${path}\n*** Move to: ${to}\n*** End Patch` }), replacement: "none" },
      { make: (path: string, to: string) => ({ input: `*** Begin Patch\n[${path}#abcd]\nMV '${to}'\n*** End Patch` }), replacement: "possible" },
    ] as const;
    for (const { make, replacement } of forms) {
      for (const [from, source] of [["./one/../source.txt", "source.txt"], ["nested/source.txt", "nested/source.txt"]] as const) {
        for (const [to, destination] of [["./target.txt", "target.txt"], ["other/a/../file with spaces.txt", "other/file with spaces.txt"]] as const) {
          expect(editRemEffects(make(from, to))).toEqual([{
            action: "DELETE", adapter: "edit-rem", path: source, operation: "move", destination, destinationReplacement: replacement, uncertain: false,
          }]);
        }
      }
    }
    expect(editRemEffects({ path: "source.txt", edits: [{ rename: "target.txt" }] }))
      .toMatchObject([{ path: "source.txt", operation: "move", destination: "target.txt", destinationReplacement: "none" }]);
  });

  test("mixed authored effects stay ordered and edits before a move keep the original source", () => {
    const apply = "*** Begin Patch\n*** Delete File: a.txt\n*** Update File: b.txt\n*** Move to: c.txt\n*** Delete File: d.txt\n*** End Patch";
    const compact = "*** Begin Patch\n[a.txt#abcd]\nREM\n[b.txt#beef]\nPUT 1.=1:\n+ordinary text\nMV c.txt\n[d.txt#abcd]\nREM\n*** End Patch";
    for (const input of [apply, compact]) {
      expect(editRemEffects({ input })).toMatchObject([
        { path: "a.txt", uncertain: false },
        { path: "b.txt", operation: "move", destination: "c.txt", uncertain: false },
        { path: "d.txt", uncertain: false },
      ]);
    }
    expect(editRemEffects({ path: "b.txt", edits: [{ op: "update", diff: "@@\n" }, { op: "update", rename: "c.txt", diff: "@@\n" }] }))
      .toMatchObject([{ path: "b.txt", operation: "move", destination: "c.txt", uncertain: false }]);
  });

  test("malformed or ambiguous source-removing input is not a scoped approval", () => {
    const invalid = [
      { path: "source.txt", edits: [{ op: "update", rename: 99 }] },
      { path: "source.txt", edits: [{ op: "update", rename: "./source.txt" }] },
      { path: "source.txt", edits: [{ op: "update", rename: "one" }, { op: "update", rename: "two" }] },
      { path: false, edits: [{ op: "update", rename: "two" }] },
      { input: "*** Begin Patch\n*** Move to: target\n*** End Patch" },
      { input: "*** Begin Patch\n*** Update File: source.txt\n*** Move to:\n*** End Patch" },
      { input: "*** Begin Patch\n*** Update File: source.txt\n*** Move to: first\n*** Move to: second\n*** End Patch" },
      { input: "*** Begin Patch\n*** Update File: source.txt\n*** Move to:no-space\n*** End Patch" },
      { input: "[source.txt#abcd]\n*** End Patch\nMV outside" },
      { input: "[source.txt#abcd]\nMV 'target" },
      { input: "[source.txt#abcd]\nMV 'target' trailing" },
      { input: "[source.txt#abcd]\nMV 'target\\file'" },
      { input: "[source.txt#ABCD]\nMV \0broken" },
      { input: "[source.txt#short]\nMV target" },
    ];
    for (const wire of invalid) {
      const effect = editRemEffect(wire);
      expect(effect).toMatchObject({ operation: "move", destinationReplacement: "uncertain", uncertain: true });
      expect(admit(effect!, approval({ path: effect!.path }))).toMatchObject({ verdict: "deny", custody: { approval: "uncertain" } });
    }
  });

  test("ordinary diff text is quiet and classification leaves both real fixture files unchanged", () => {
    expect(editRemEffects({ input: "*** Begin Patch\n*** Update File: a.txt\n@@\n-old\n+*** Move to: inert.txt\n*** End Patch" })).toEqual([]);
    expect(editRemEffects({ input: "[a.txt#abcd]\nPUT 1.=1:\n+MV inert.txt" })).toEqual([]);
    expect(editRemEffects({ input: "[a.txt#abcd]\nMV_NOT_A_DIRECTIVE inert.txt" })).toEqual([]);
    expect(editRemEffects({ path: "a.txt", old_string: "a", new_string: "MV inert.txt" })).toEqual([]);
    const scratch = ownedTmp("structured-effect-fixture", { autoCleanup: false });
    try {
      const source = join(scratch.path, "source.txt");
      const destination = join(scratch.path, "destination.txt");
      writeFileSync(source, "source bytes\n");
      writeFileSync(destination, "destination bytes\n");
      const effect = editRemEffect({ input: `[${source}#abcd]\nMV ${destination}` });
      expect(effect).toMatchObject({ path: source, destination, destinationReplacement: "possible" });
      expect(readFileSync(source, "utf8")).toBe("source bytes\n");
      expect(readFileSync(destination, "utf8")).toBe("destination bytes\n");
    } finally {
      scratch.cleanup();
    }
  });
});

describe("same valid approval across adapters", () => {
  test("valid scoped approval allows shell-rm and edit-rem identically", () => {
    const ap = approval();
    const viaRm = admit(rmDeleteEffects(`rm ${PROTECTED}`)[0], ap);
    const viaRem = admit(editRemEffect(remInput(PROTECTED))!, ap);
    expect(viaRm.verdict).toBe("allow");
    expect(viaRem.verdict).toBe("allow");
    expect(viaRem.reason).toContain("slb-req-55273");
  });

  test.each([
    ["missing", undefined, "no approval"],
    ["denied", approval({ decision: "denied" }), "approval denied"],
    ["pending", approval({ decision: "pending" }), "approval pending"],
    ["stale", approval({ expiresAtMs: NOW - 1 }), "approval stale"],
    ["mismatched", approval({ path: `${ROOT}/other.patch` }), "approval scope mismatch"],
  ])("%s approval refuses both adapters before effect", (_name, ap, fragment) => {
    for (const effect of [
      rmDeleteEffects(`rm ${PROTECTED}`)[0],
      editRemEffect(remInput(PROTECTED))!,
    ]) {
      const verdict = admit(effect, ap);
      expect(verdict.verdict).toBe("deny");
      expect(verdict.reason).toContain(fragment);
      expect(verdict.reason).toContain(effect.adapter);
      expect(verdict.custody).toMatchObject({
        path: PROTECTED,
        requestId: "call-fixture",
        action: "DELETE",
        adapter: effect.adapter,
        atMs: NOW,
      });
    }
  });

  test("uncertain scope refuses even with a valid approval", () => {
    const verdict = admit(
      { action: "DELETE", adapter: "edit-rem", path: "", uncertain: true },
      approval(),
    );
    expect(verdict.verdict).toBe("deny");
    expect(verdict.reason).toContain("unbounded delete scope");
  });

  test("tool name alone grants nothing and overblocks nothing", () => {
    // PUT-only edit with no approval passes through (not our jurisdiction).
    expect(deleteEffectsOf("edit", { path: PROTECTED, old_string: "a", new_string: "b" })).toEqual([]);
    // REM without approval is refused even though the tool is the ordinary editor.
    const verdict = admit(editRemEffect(remInput(PROTECTED))!, undefined);
    expect(verdict.verdict).toBe("deny");
  });

  test("non-protected targets stay outside jurisdiction", () => {
    expect(isProtectedPath(`${ROOT}/../elsewhere.patch`, ROOTS)).toBe(false);
    const verdict = admit(
      { action: "DELETE", adapter: "shell-rm", path: "elsewhere.patch", uncertain: false },
      undefined,
    );
    expect(verdict.verdict).toBe("allow");
    expect(verdict.reason).toContain("outside this admission's jurisdiction");
  });

  test("standing maps every defect distinctly", () => {
    const effect: DeleteEffect = { action: "DELETE", adapter: "shell-rm", path: PROTECTED, uncertain: false };
    expect(approvalStanding(approval(), effect, NOW)).toBe("valid");
    expect(approvalStanding(undefined, effect, NOW)).toBe("missing");
    expect(approvalStanding(approval({ approver: "" }), effect, NOW)).toBe("mismatched");
    expect(approvalStanding(approval({ grantedAtMs: NOW + 1 }), effect, NOW)).toBe("stale");
  });

  test("custody carries no secret material", () => {
    const verdict = admit(editRemEffect(remInput(PROTECTED))!, approval());
    const text = JSON.stringify(verdict);
    expect(text).not.toMatch(/token|secret|key|password/i);
    expect(verdict.custody.actor).toBe("Stormy");
  });

  test("classification never executes: specimen paths absent before and after", () => {
    expect(existsSync(PROTECTED)).toBe(false);
    expect(existsSync(ROOT)).toBe(false);
    admitDeleteEffect({
      effect: { action: "DELETE", adapter: "edit-rem", path: PROTECTED, uncertain: false },
      approval: approval(),
      protectedRoots: [...ROOTS],
      requestId: "call-fixture",
      nowMs: NOW,
    });
    expect(existsSync(PROTECTED)).toBe(false);
    expect(existsSync(ROOT)).toBe(false);
  });
});

describe("canonical bridge wiring (guard-removal negative)", () => {
  // This block exercises the pre-effect seam itself: if the admission wiring
  // is removed from createSlbGuard, these refuse-before-effect assertions fail.
  const allowNative = (): Promise<SlbRunResult> => Promise.resolve({
    exitCode: 0,
    stdout:
      '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"}}\n',
    stderr: "",
    timedOut: false,
  });
  const wired = (
    toolName: string,
    input: unknown,
    ap: DeleteApproval | undefined,
  ) => {
    const bridge = createSlbGuard(allowNative, {
      protectedRoots: [...ROOTS],
      approvalOf: ap === undefined ? () => undefined : () => ap,
      nowMs: () => NOW,
    });
    return bridge.handle(
      { type: "tool_call", toolName, toolCallId: "call-fixture", input },
      { cwd: "var/agent-tmp/delete-effect-fixture", sessionManager: { getSessionId: () => "s" } },
    );
  };

  test("edit REM without approval is refused at the bridge", async () => {
    const result = await wired("edit", remInput(PROTECTED), undefined);
    expect(result?.block).toBe(true);
    expect(result?.reason ?? "").toContain("edit-rem");
  });

  test("edit REM with the same valid approval is admitted at the bridge", async () => {
    const result = await wired("edit", remInput(PROTECTED), approval());
    expect(result).toBeUndefined();
  });

  test("ordinary edit still passes the bridge with admission configured", async () => {
    const result = await wired(
      "edit",
      { path: PROTECTED, old_string: "a", new_string: "b" },
      undefined,
    );
    expect(result).toBeUndefined();
  });

  test("an execution handoff cannot hide the original protected deletion", async () => {
    const reviewed = "exec slb execute --expected-command-hash abc -- request-123";
    const nativeHandoff = async (): Promise<SlbRunResult> => ({
      ...await allowNative(),
      stdout: JSON.stringify({ hookSpecificOutput: {
        hookEventName: "PreToolUse", permissionDecision: "allow",
        updatedInput: { command: reviewed },
      } }),
    });
    const event = {
      type: "tool_call", toolName: "bash", toolCallId: "call-fixture",
      input: rmInput(`rm ${PROTECTED}`),
    };
    for (const ap of [undefined, approval()]) {
      const bridge = createSlbGuard(nativeHandoff, {
        protectedRoots: [...ROOTS], approvalOf: () => ap, nowMs: () => NOW,
      });
      const result = await bridge.handle(event, { cwd: "var/agent-tmp/delete-effect-fixture" });
      if (ap === undefined) {
        expect(result?.block).toBe(true);
        expect(result?.reason).toContain("shell-rm");
      } else {
        expect(result).toEqual({ input: { command: reviewed } });
      }
    }
    expect(existsSync(PROTECTED)).toBe(false);
    expect(event.input.command).toBe(`rm ${PROTECTED}`);
  });

  test("unconfigured bridge keeps prior behavior (edit passes through)", async () => {
    const bridge = createSlbGuard(allowNative);
    const result = await bridge.handle(
      { type: "tool_call", toolName: "edit", toolCallId: "call-fixture", input: remInput(PROTECTED) },
      { cwd: "var/agent-tmp/delete-effect-fixture" },
    );
    expect(result).toBeUndefined();
  });
});
