import { runCli } from "../../src/cli.ts";

// Internal tracker ids mean nothing to an operator. Scan stdout then stderr, just like the CLI probe.
const INTERNAL_ID = /\b(P\d{2}|ompkit-[a-z0-9-]+|rz5(\.\d+)?)\b/g;

export interface CliOutputScan {
	code: number;
	silent: boolean;
	ids: string[];
}

export function scanCliOutput(code: number, stdout: string, stderr: string): CliOutputScan {
	const output = stdout + stderr;
	return { code, silent: output.trim() === "", ids: [...output.matchAll(INTERNAL_ID)].map(match => match[0]) };
}

/** Only called in an isolated probe process, never in the shared Bun test runner. */
export async function captureCli(args: readonly string[]) {
	const stdoutWrite = process.stdout.write, stderrWrite = process.stderr.write;
	let stdout = "", stderr = "";
	process.stdout.write = chunk => { stdout += chunk.toString(); return true; };
	process.stderr.write = chunk => { stderr += chunk.toString(); return true; };
	try {
		const code = await runCli(args);
		return { code, stdout, stderr };
	} finally {
		process.stdout.write = stdoutWrite;
		process.stderr.write = stderrWrite;
	}
}

if (import.meta.main) {
	const surfaces: string[][] = JSON.parse(process.argv[2]!);
	const scans: CliOutputScan[] = [];
	for (const args of surfaces) {
		const { code, stdout, stderr } = await captureCli(args);
		scans.push(scanCliOutput(code, stdout, stderr));
	}
	console.log(JSON.stringify(scans));
}
