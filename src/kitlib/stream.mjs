// Streaming child process over stdio pipes, for long-lived protocols such as
// Chrome DevTools over --remote-debugging-pipe. Callers own its lifecycle.
import { spawn } from "node:child_process";

export function streamProcess(argv, options = {}) {
	const stdio = options.stdio ?? ["ignore", "ignore", "ignore", "pipe", "pipe"];
	return spawn(argv[0], argv.slice(1), { stdio, cwd: options.cwd, env: options.env });
}
