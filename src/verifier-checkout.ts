/** Resolve the verifier checkout on resume: reuse clean retained work at the landed SHA, else snapshot/remove and take a fresh serial name. */
export interface VerifierCheckoutEntry {
	name: string;
	path: string;
	role: string;
}

export interface VerifierCheckoutDeps {
	checkouts: () => VerifierCheckoutEntry[];
	prune: (entry: VerifierCheckoutEntry) => void;
	push: (entry: VerifierCheckoutEntry) => void;
	landed: string;
	exists: (path: string) => boolean;
	runGit: (cwd: string, args: string[]) => Promise<{ rc: number | null; stdout: string }>;
	event: (line: string) => void;
	keep: (entry: VerifierCheckoutEntry) => Promise<{ keep: boolean; snapshot: unknown }>;
	remove: (entry: VerifierCheckoutEntry, snapshot: unknown) => Promise<{ removed: boolean }>;
	name: (serial: number) => string;
	create: (name: string) => Promise<{ rc: number | null; stdout: string; stderr: string }>;
}

export async function ensureVerifierCheckout(d: VerifierCheckoutDeps): Promise<{ verifyName: string; checkoutPath: string; error: string | null }> {
	const retained = d.checkouts().filter((entry) => entry.role === "verifier");
	let verifyName = "";
	let checkoutPath = "";
	for (const entry of retained) {
		if (!d.exists(entry.path)) continue;
		const status = await d.runGit(entry.path, ["status", "--porcelain", "--untracked-files=all"]);
		const head = await d.runGit(entry.path, ["rev-parse", "HEAD"]);
		if (status.rc === 0 && status.stdout.trim() === "" && head.rc === 0 && head.stdout.trim() === d.landed) {
			verifyName = entry.name;
			checkoutPath = entry.path;
			d.event(`reusing clean verifier checkout ${verifyName} at ${checkoutPath} for landed ${d.landed.slice(0, 12)}`);
			break;
		}
	}
	if (checkoutPath === "") {
		for (const entry of retained) {
			if (!d.exists(entry.path)) {
				d.prune(entry);
				continue;
			}
			const kept = await d.keep(entry);
			if (!kept.keep) {
				d.event(`verifier checkout ${entry.name} kept: its dirty work could not be snapshotted; a fresh serial checkout will run`);
				continue;
			}
			const removed = await d.remove(entry, kept.snapshot);
			if (removed.removed) d.prune(entry);
		}
		let serial = retained.length > 0 ? 1 : 0;
		while (d.checkouts().some((entry) => entry.name === d.name(serial))) serial += 1;
		verifyName = d.name(serial);
		const created = await d.create(verifyName);
		checkoutPath = created.stdout.trim().split("\n").pop() ?? "";
		if (created.rc !== 0 || checkoutPath === "" || !checkoutPath.startsWith("/")) {
			return { verifyName, checkoutPath: "", error: `verifier checkout at landed ${d.landed} failed (rc ${String(created.rc)}): ${created.stderr.slice(0, 200)}` };
		}
		d.push({ name: verifyName, path: checkoutPath, role: "verifier" });
	}
	return { verifyName, checkoutPath, error: null };
}
