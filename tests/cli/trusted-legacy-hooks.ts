/** Exact legacy kit pre-push chain installer for tests that exercise pr open own-hook trust. */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { kitHookMemberFiles, kitRunnerBody } from "../../src/hook-trust.ts";

export function installTrustedLegacyHooksAt(hooksDir: string): void {
	const runner = kitRunnerBody();
	const members = kitHookMemberFiles("pre-push");
	const commitMsgMembers = kitHookMemberFiles("commit-msg");
	if (runner === null || members === null || commitMsgMembers === null) throw new Error("kit hook members are unavailable");
	mkdirSync(join(hooksDir, "hooks.d", "pre-push"), { recursive: true });
	writeFileSync(join(hooksDir, "pre-push"), runner, { mode: 0o755 });
	chmodSync(join(hooksDir, "pre-push"), 0o755);
	for (const member of commitMsgMembers) {
		const dest = join(hooksDir, "hooks.d", "commit-msg", member.name);
		mkdirSync(dirname(dest), { recursive: true });
		writeFileSync(dest, member.bytes, { mode: member.executable ? 0o755 : 0o644 });
		chmodSync(dest, member.executable ? 0o755 : 0o644);
	}
	for (const member of members) {
		const dest = join(hooksDir, "hooks.d", "pre-push", member.name);
		writeFileSync(dest, member.bytes, { mode: member.executable ? 0o755 : 0o644 });
		chmodSync(dest, member.executable ? 0o755 : 0o644);
	}
}

export function installTrustedLegacyHooks(work: string): void {
	installTrustedLegacyHooksAt(join(work, ".git", "hooks"));
}
