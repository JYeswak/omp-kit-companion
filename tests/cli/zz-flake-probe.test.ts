import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";

test("GHFLAKE1 probe: fails once then passes alone on the rerun", () => {
	const marker = join(process.env.RUNNER_TEMP ?? "", "ghflake1-probe.marker");
	const second = marker !== "" && existsSync(marker);
	if (!second && marker !== "") writeFileSync(marker, "first");
	expect(second).toBe(true);
});
