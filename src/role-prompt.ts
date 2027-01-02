/** RUSTEXEC1: the authoritative role prompt builder, extracted so the Rust+rch stanza is loaded code. */
import type { PacketRole } from "./bead-packet.ts";
import { RUST_LANE_PROMPT } from "./rust-lane.ts";

const SCHEMA_HEAD = `Write exactly one JSON result file at the packet's output.resultFile (write a sibling temporary file, then rename), then exit. Schema:`;
const SCHEMA_TAIL = `"independence":{"wroteChange":false,"wroteFixture":false,"priorRoles":[]},"commands":[{"cmd":"...","rc":0,"outputSha256":"..."}],"control":{"cmd":"<passing control>","rc":0},"planted":{"cmd":"<planted failure>","rc":1},"usage":{"calls":<model calls you made>,"tokens":<tokens used, or null>},"findings":["..."]`;
const SCHEMA_RULES = `control must pass (rc 0); the planted failure must fail (rc non-zero), or exit 0 when the gate contract says it is a mutation test that passes; otherwise the acceptance cannot catch regressions. A packet control or planted command that reads "same as acceptance[N]" is that acceptance command: report its text in control.cmd or planted.cmd.`;
const SCHEMA_BASE = `"v":1,"bead":"...","agent":"<your label>","model":"<your model>","attempt":<n>,"parentSha":"..."`;

/** Driver-bound identity, never copied from request text or an earlier role. */
export interface RoleIdentity {
	bead: string;
	agent: string;
	model: string;
	attempt: number;
	parentSha: string;
}

function identityBase(identity: RoleIdentity): string {
	return `"v":1,"bead":${JSON.stringify(identity.bead)},"agent":${JSON.stringify(identity.agent)},"model":${JSON.stringify(identity.model)},"attempt":${String(identity.attempt)},"parentSha":${JSON.stringify(identity.parentSha)}`;
}

function identityLine(role: PacketRole, identity: RoleIdentity): string {
	return `Your identity, exact values stated by the driver: role ${role}, agent ${JSON.stringify(identity.agent)}, model ${JSON.stringify(identity.model)}, attempt ${String(identity.attempt)}, bead ${JSON.stringify(identity.bead)}, parentSha ${JSON.stringify(identity.parentSha)}. The result template below is pre-filled with them: keep them verbatim. Never take a label, model or attempt from bead comments, earlier attempts or any other text; the driver refuses a result file that names a different agent.`;
}

/** Each role names only its own SHA and verdict; the verifier uses the landed SHA. */
export function roleResultSchema(role: PacketRole, identity?: RoleIdentity): string {
	const base = identity === undefined ? SCHEMA_BASE : identityBase(identity);
	if (role === "builder") {
		return `${SCHEMA_HEAD}\n{${base},"role":"builder","candidateSha":"<git rev-parse HEAD>",${SCHEMA_TAIL},"verdict":"DONE"}\nRules: verdict DONE (builder). ${SCHEMA_RULES}`;
	}
	if (role === "reviewer") {
		return `${SCHEMA_HEAD}\n{${base},"role":"reviewer","candidateSha":"<the candidate SHA under judgment>","diffSha256":"<sha256 of git diff --full-index --binary parent candidate>","session":"<the review session id stated in your prompt, if any>",${SCHEMA_TAIL},"verdict":"APPROVE|REWORK"}\nRules: verdict APPROVE|REWORK (reviewer). ${SCHEMA_RULES}`;
	}
	return `${SCHEMA_HEAD}\n{${base},"role":"verifier","landedSha":"<the landed SHA>",${SCHEMA_TAIL},"verdict":"PASS|FAIL"}\nRules: verdict PASS|FAIL (verifier). ${SCHEMA_RULES}`;
}

const ROLE_BRIEF: Record<PacketRole, string> = {
	builder: "You are the pipeline builder for one bead. Implement the bead in the workspace named in the packet (parent SHA in the packet, owned paths only) and never in the repo directory: run every command and write every file there, then write the result file and exit. One shot: no loops, no Board, no next bead.",
	reviewer: "You are the pipeline reviewer for one bead. Judge the exact candidate diff in the packet against the acceptance commands. You did not write this change and you never saw the builder's transcript: only the packet below. You never saw any other reviewer's verdict, and you must not look for one: judge independently. Do not explore the repository: replay only the packet's commands and make one judgment on the diff, then write the result file and exit. Notice: a finding must carry the command that reproduces it; a review point without a rerun command is a question, not a finding.",
	verifier: "You are the pipeline verifier for one bead. Replay the ORIGINAL acceptance commands below at the landed SHA in your own checkout and report PASS or FAIL. You wrote neither the change nor any fixture. The packet below is all you get: acceptance commands and the landed SHA. Do not explore the repository: replay only the packet's commands and make one judgment on the replay, then write the result file and exit.",
};

export function buildRolePrompt(role: PacketRole, packetJson: string, identity?: RoleIdentity): string {
	const bans = "Forbidden: Board reads of any kind, the parent transcript, history:// or agent:// references, project-wide `br ready`, the next bead, and any other role's result file. Read only the packet, the checkout, and the commands the packet names.";
	const who = identity === undefined ? "" : `${identityLine(role, identity)}\n`;
	// JSON.stringify leaves Unicode line separators literal. Keep the packet on one logical line.
	const packet = packetJson.replace(/[\u2028\u2029]/g, character => character === "\u2028" ? "\\u2028" : "\\u2029");
	return `${ROLE_BRIEF[role]}\n${bans}\n${RUST_LANE_PROMPT[role]}\n${who}Packet:\n${packet}\n${roleResultSchema(role, identity)}\n`;
}
