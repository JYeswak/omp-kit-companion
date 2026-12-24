import { expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import type * as NoticeModule from "./kit-upgrade-notice.ts";
import type { UpgradeNoticeApi, UpgradeNoticeContext, UpgradeNoticeDeps } from "./kit-upgrade-notice.ts";

// The planted box redirects this import to the parent revision's extension.
const { default: kitUpgradeNotice, sessionKey }: typeof NoticeModule =
	await import(process.env.NOTICE_MODULE ?? "./kit-upgrade-notice.ts");
const SESSION_ID = "ac3cf033-82d1-47d0-a752-7b61051f439d";

type NoticeFixture = Pick<UpgradeNoticeContext, "agent"> & Pick<UpgradeNoticeDeps, "isNestedSession"> & {
	nested?: boolean;
};

async function runNotice({ agent, isNestedSession, nested }: NoticeFixture) {
	const work = ownedTmp("upgrade-notice-subagent");
	try {
		const home = work.path;
		const kit = join(home, ".local", "opt", "omp-kit");
		const bin = join(kit, "bin");
		mkdirSync(bin, { recursive: true });
		symlinkSync("../releases/0.2.58/bin/omp-kit", join(bin, "omp-kit"));

		// OMP's --session-dir can place an otherwise normal session tree outside agent/sessions.
		const sessions = join(home, "custom-sessions");
		mkdirSync(sessions);
		const parent = join(sessions, "2026-12-06T16-02-17-284Z_d7584d58-a698-4eb2-8adf-d39340254e57");
		if (nested) {
			mkdirSync(parent);
			writeFileSync(`${parent}.jsonl`, "");
		}
		const sessionFile = join(nested ? parent : sessions, `2026-12-06T16-05-17-284Z_${SESSION_ID}.jsonl`);
		writeFileSync(sessionFile, "");
		const ctx: UpgradeNoticeContext = {
			...(agent ? { agent } : {}),
			sessionManager: { getSessionFile: () => sessionFile, getSessionId: () => SESSION_ID },
		};

		const sent: Parameters<UpgradeNoticeApi["sendMessage"]>[0][] = [];
		const handlers = new Map<Parameters<UpgradeNoticeApi["on"]>[0], Parameters<UpgradeNoticeApi["on"]>[1]>();
		await kitUpgradeNotice({
			on: (event, handler) => { handlers.set(event, handler); },
			sendMessage: (message) => { sent.push(message); },
		}, {
			home, isTTY: true, seatArgs: "omp",
			selfPath: join(kit, "releases", "0.2.57", "extensions", "kit-upgrade-notice.ts"),
			...(isNestedSession ? { isNestedSession } : {}),
		});
		for (const event of ["session_start", "tool_execution_end"] as const) {
			const handler = handlers.get(event);
			if (!handler) throw new Error(`Missing notice handler for ${event}`);
			handler(null, ctx);
		}
		const markerWritten = existsSync(join(home, ".local", "state", "omp-kit", `upgrade-notice-${sessionKey(SESSION_ID)}.json`));
		return { sent, markerWritten };
	} finally {
		work.cleanup();
	}
}

test("nested session without agent metadata gets no notice or marker", async () => {
	expect(await runNotice({ nested: true })).toEqual({ sent: [], markerWritten: false });
});

test("flat session with sub-agent kind gets no notice or marker", async () => {
	expect(await runNotice({ agent: { kind: "sub" } })).toEqual({ sent: [], markerWritten: false });
});

test("flat main session one release behind gets exactly one notice", async () => {
	const { sent, markerWritten } = await runNotice({ agent: { kind: "main" } });
	expect(sent).toHaveLength(1);
	expect(sent[0]).toMatchObject({ customType: "kit-upgrade-notice", content: expect.stringContaining("0.2.58 is installed; this session still runs 0.2.57") });
	expect(markerWritten).toBe(true);
});

test("injected nested-session detector can suppress the notice for a flat session", async () => {
	expect(await runNotice({
		isNestedSession: (file) => file?.endsWith(`_${SESSION_ID}.jsonl`) === true,
	})).toEqual({ sent: [], markerWritten: false });
});
