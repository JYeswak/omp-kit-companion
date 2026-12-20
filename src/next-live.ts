import { join } from "node:path";
import { strictJson } from "./kitlib/artifact.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { artifactAt, readCommand, repoPath, type NextRuntime } from "./next-substrate.ts";
import { stringList, type Row } from "./next-stage.ts";
import { isRecord } from "./type-guards.ts";
import { commandOf, parseBoxes, unreplayableReason } from "./verify.ts";

export type Waiting = "WAITING:device" | "WAITING:simulator" | "WAITING:owner";
export type LiveBoxFact = { item: number; target_kind: "device" | "simulator" | null; target_name: string | null; target_udid: string | null;
	build: string | null; bundle: string | null; available: boolean; artifacts: { path: string; sha256: string | null }[]; complete: boolean; waiting: Waiting | null };

const MAX_SETTINGS = 1 << 20;
const MAX_EVIDENCE = 32 << 20;
const KEYS = new Set(["target_kind", "device_target", "device_name", "simulator_name", "simulator_udid", "build", "bundle", "screenshot", "ledger_readback", "non_author_attestation", "owner_decision_path"]);

/** Read explicit key=value metadata before the acceptance command. No command text is executed. */
function metadata(prose: string) {
	const out: Record<string, unknown> = {};
	for (const token of prose.matchAll(/(?:^|[ \t])([a-z_]{1,32})=(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^ \t'"\r\n]+))/g)) {
		const key = token[1]!;
		if (KEYS.has(key)) out[key] = token[2] ?? token[3] ?? token[4];
	}
	return out;
}

const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;

function matches(row: Record<string, unknown>, name: string | null, id: string | null, actualName: unknown, actualIds: unknown[]) {
	return Boolean((name || id) && (!name || actualName === name) && (!id || actualIds.includes(id))) && row.isAvailable !== false;
}

async function targetInventory(runtime: NextRuntime, repo: string, kind: "device" | "simulator"): Promise<Record<string, unknown>[]> {
	if (kind === "simulator") {
		const value: unknown = JSON.parse(await readCommand(runtime, repo, ["xcrun", "simctl", "list", "devices", "--json"]));
		if (!isRecord(value) || !isRecord(value.devices) || !Object.values(value.devices).every(Array.isArray)) throw Error("malformed simctl inventory");
		return Object.values(value.devices).flat().filter(isRecord).filter(row => row.isAvailable === true);
	}
	const scratch = ownedTmp("next-devices", runtime.scratchRoot ? { root: runtime.scratchRoot } : {});
	try {
		const output = join(scratch.path, "devices.json");
		await readCommand(runtime, repo, ["xcrun", "devicectl", "list", "devices", "--json-output", output]);
		const file = artifactAt(scratch.path, output, MAX_SETTINGS);
		const value = file ? strictJson(file.bytes, { path: file.path }) : null;
		if (!isRecord(value) || !isRecord(value.result) || !Array.isArray(value.result.devices)) throw Error("malformed devicectl inventory");
		return value.result.devices.filter(isRecord).filter(row => {
			const connection = row.connectionProperties;
			return isRecord(connection) && connection.pairingState === "paired" && (connection.tunnelState === "connected" || connection.transportType === "wired");
		});
	} finally { scratch.cleanup(); }
}

export async function readLiveBoxes(runtime: NextRuntime, repo: string, row: Row): Promise<LiveBoxFact[]> {
	const boxes = parseBoxes(typeof row.acceptance_criteria === "string" ? row.acceptance_criteria : "").filter(box => box.phase === "live" && box.letter !== "v");
	if (!boxes.length) return [];
	const file = artifactAt(repo, ".omp/live.toml", MAX_SETTINGS);
	const config = file ? Bun.TOML.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes)) : null;
	const defaults = isRecord(config) && isRecord(config.live) ? config.live : isRecord(config) ? config : {};
	const inventories = new Map<string, Promise<Record<string, unknown>[]>>();
	return Promise.all(boxes.map(async box => {
		const cmd = commandOf(box.body) ?? "";
		const fields = metadata(box.body.split("`", 1)[0] ?? "");
		const inferred = cmd.includes("xcrun simctl ") ? "simulator" : cmd.includes("xcrun devicectl ") ? "device" : null;
		const effective = { ...defaults, ...fields };
		const declared = fields.target_kind ?? inferred ?? defaults.target_kind;
		const kind = declared === "device" || declared === "simulator" ? declared : null;
		const target_name = text(kind === "simulator" ? effective.simulator_name : effective.device_name);
		const target_udid = text(kind === "simulator" ? effective.simulator_udid : effective.device_target);
		const paths = [...new Set([...(stringList(effective.required_artifacts) ? effective.required_artifacts : []),
			...[effective.screenshot, effective.ledger_readback, effective.non_author_attestation].filter((x): x is string => text(x) !== null)])].sort();
		const artifacts = paths.map(path => ({ path: repoPath(repo, path), sha256: artifactAt(repo, path, MAX_EVIDENCE)?.sha256 ?? null }));
		const decision = text(effective.owner_decision_path);
		const ownerPending = Array.isArray(row.labels) && row.labels.includes("owner-decision") && !decision || Boolean(decision && !artifactAt(repo, decision, MAX_SETTINGS));
		let available = false;
		if (kind && (target_name || target_udid) && !ownerPending) {
			if (!inventories.has(kind)) inventories.set(kind, targetInventory(runtime, repo, kind).catch(() => []));
			available = (await inventories.get(kind)!).some(target => {
				if (kind === "simulator") return matches(target, target_name, target_udid, target.name, [target.udid]);
				const props = isRecord(target.deviceProperties) ? target.deviceProperties : {};
				const hardware = isRecord(target.hardwareProperties) ? target.hardwareProperties : {};
				return matches(target, target_name, target_udid, props.name, [target.identifier, hardware.udid]);
			});
		}
		const complete = !ownerPending && available && artifacts.length > 0 && artifacts.every(artifact => artifact.sha256 !== null) && unreplayableReason(box) === null;
		const waiting = complete ? null : ownerPending || !kind || !(target_name || target_udid) ? "WAITING:owner" : `WAITING:${kind}` as const;
		return { item: box.item, target_kind: kind, target_name, target_udid, build: text(effective.build), bundle: text(effective.bundle), available, artifacts, complete, waiting };
	}));
}
