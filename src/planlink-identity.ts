/**
 * PLANLINK-IDENTITY1 (ompkit-chats8.15): scoped canonical-issue identity.
 *
 * Binds one effect repo plus its configured mission to the approved blob
 * (plan file bytes), the canonical file/slug (plan slice digest) and the
 * native tracker issue, independent of any caller-supplied external_ref.
 *
 * The tracker only supplies candidate rows: authority comes from the effect
 * repo's own immutable provenance (the approved plan blob plus the recorded
 * admission receipt's graph binding). Unknown slugs, multiple eligible rows,
 * stale approvals and foreign external_ref values never mint authority.
 *
 * Read-only: no tracker writes, no claim-preflight dependency, no new state.
 * Short selectors are deliberately unsupported: no abbreviated ID resolves
 * here, so none can be minted without the owning command's unique-resolution
 * proof (DECISION ompkit-chats8.15).
 */
import { resolve, sep } from "node:path";
import { readBoundedFile } from "./external-pack.ts";
import { readBoundPlan, parseTrackerRows } from "./plan-verdict.ts";
import { readPlanRegistry, readPlanVerdictRecord } from "./plan-gate.ts";
import { planSliceDigests } from "./planning-convert.ts";

/** Shared-tracker issues file, relative to the tracker root. */
export const SCOPED_TRACKER_ISSUES_REL = ".beads/issues.jsonl";

/** Tracker reads stay far below the verdict module's 64 MiB tracker budget. */
const TRACKER_BYTES = 8 * 1024 * 1024;

export type ResolveScopedIdentityInput = {
	/** Effect repo whose registry, plan blob and admission receipt bind the answer. */
	effectRepo: string;
	/** Shared native tracker root; `<trackerRoot>/.beads/issues.jsonl` supplies rows. */
	trackerRoot: string;
	/** Configured mission; must name a registry entry in the effect repo. */
	mission: string;
	/** Canonical textual slice slug; never an external_ref. */
	slug: string;
	/** Optional caller claim, cross-checked only: must equal `<mission>:<slug>`. */
	externalRef?: string | null;
};

export type ScopedIdentityRefusal =
	| "PLAN_CONFIG_MISSING"
	| "PLAN_CONFIG_INVALID"
	| "UNKNOWN_MISSION"
	| "PLAN_PATH_ESCAPES_ROOT"
	| "PLAN_UNREADABLE"
	| "UNKNOWN_SLUG"
	| "FOREIGN_REF"
	| "TRACKER_UNREADABLE"
	| "NO_NATIVE_ROW"
	| "STALE_APPROVAL"
	| "MULTIPLE_MATCHES"
	| "VERDICT_MISSING"
	| "VERDICT_INVALID";

export type ScopedIdentity =
	| {
		ok: true;
		effectRepo: string;
		mission: string;
		planPath: string;
		planRevision: string;
		slug: string;
		sliceSha256: string;
		externalRef: string;
		nativeId: string;
		provenance: { graphRevision: string; scorerId: string };
	}
	| { ok: false; code: ScopedIdentityRefusal; detail: string };

const refused = (code: ScopedIdentityRefusal, detail: string): ScopedIdentity => ({ ok: false, code, detail });

/**
 * Resolve the canonical issue identity for one effect repo and slug.
 * Pure read/compare: the effect repo selects the eligible native row, the
 * shared tracker never selects the effect repo.
 */
export function resolveScopedIdentity(input: ResolveScopedIdentityInput): ScopedIdentity {
	const effectRepo = resolve(input.effectRepo);
	const mission = input.mission;
	const slug = input.slug;
	if (typeof slug !== "string" || slug === "" || slug !== slug.trim() || slug.includes(":"))
		return refused("UNKNOWN_SLUG", "slug is empty or not a canonical slice slug");
	if (typeof mission !== "string" || mission === "")
		return refused("UNKNOWN_MISSION", "mission is empty");
	const canonicalRef = `${mission}:${slug}`;
	if (input.externalRef !== undefined && input.externalRef !== null && input.externalRef !== canonicalRef)
		return refused("FOREIGN_REF", `external_ref ${input.externalRef} does not name ${canonicalRef}`);

	let planPath: string;
	try {
		const registry = readPlanRegistry(effectRepo, null, process.env.HOME ?? "");
		if (registry === null) return refused("PLAN_CONFIG_MISSING", `${effectRepo} has no .omp/plan.toml`);
		const entry = registry.missions.get(mission);
		if (entry === undefined) return refused("UNKNOWN_MISSION", `${effectRepo} configures no mission ${mission}`);
		planPath = entry.planPath;
	} catch (error) {
		return refused("PLAN_CONFIG_INVALID", error instanceof Error ? error.message : String(error));
	}

	const planFull = resolve(effectRepo, planPath);
	if (planFull !== effectRepo && !planFull.startsWith(effectRepo + sep))
		return refused("PLAN_PATH_ESCAPES_ROOT", `${planPath} escapes ${effectRepo}`);
	let planRevision: string;
	let sliceSha256: string | null;
	try {
		const plan = readBoundPlan(effectRepo, planFull);
		planRevision = plan.revision;
		sliceSha256 = Object.hasOwn(planSliceDigests(plan.text), slug)
			? planSliceDigests(plan.text)[slug]!
			: null;
	} catch (error) {
		return refused("PLAN_UNREADABLE", error instanceof Error ? error.message : String(error));
	}
	if (sliceSha256 === null)
		return refused("UNKNOWN_SLUG", `${slug} names no parsed slice of ${planPath}`);

	const recordRead = readPlanVerdictRecord(effectRepo, mission);
	if (!recordRead.ok)
		return refused(recordRead.reason === "VERDICT_MISSING" ? "VERDICT_MISSING" : "VERDICT_INVALID", recordRead.detail);
	const binding = recordRead.record.graph;
	if (binding === undefined)
		return refused("VERDICT_INVALID", "admission receipt carries no scoped mission graph binding");
	if (recordRead.record.plan_revision !== planRevision)
		return refused("STALE_APPROVAL", "effect repo plan blob differs from the approved blob");
	const approvedIds = new Set(binding.rows.map(row => row.id));

	const trackerRoot = resolve(input.trackerRoot);
	const trackerFile = resolve(trackerRoot, SCOPED_TRACKER_ISSUES_REL);
	if (trackerFile !== trackerRoot && !trackerFile.startsWith(trackerRoot + sep))
		return refused("TRACKER_UNREADABLE", "tracker issues path escapes the tracker root");
	let rows: Record<string, unknown>[];
	try {
		rows = parseTrackerRows(new TextDecoder("utf-8", { fatal: true }).decode(readBoundedFile(trackerFile, TRACKER_BYTES, "tracker graph")));
	} catch (error) {
		return refused("TRACKER_UNREADABLE", error instanceof Error ? error.message : String(error));
	}
	const candidates = rows.filter(row =>
		row.external_ref === canonicalRef && typeof row.id === "string" && row.id !== "" && row.id === row.id.trim());
	if (candidates.length === 0)
		return refused("NO_NATIVE_ROW", `shared tracker holds no native row for ${canonicalRef}`);
	const eligible = candidates.filter(row => approvedIds.has(row.id as string));
	if (eligible.length === 0)
		return refused("STALE_APPROVAL", `shared tracker rows for ${canonicalRef} postdate the approved binding`);
	if (eligible.length > 1)
		return refused("MULTIPLE_MATCHES", `shared tracker holds ${eligible.length} approved rows for ${canonicalRef}`);
	const winnerId = eligible.map(row => row.id as string)[0];
	if (winnerId === undefined)
		return refused("MULTIPLE_MATCHES", `no eligible row survived filtering for ${canonicalRef}`);
	return {
		ok: true, effectRepo, mission, planPath, planRevision, slug, sliceSha256,
		externalRef: canonicalRef, nativeId: winnerId,
		provenance: { graphRevision: recordRead.record.graph_revision, scorerId: recordRead.record.scorer_id },
	};
}
