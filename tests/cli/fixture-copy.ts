import { copyTreeSync as copyKitlibTreeSync, type CopyTreeOptions } from "../../src/kitlib/copy.ts";

/**
 * Test-facing name for the one kitlib tree copy (NFS-COPY1, ompkit-u7pw8).
 * Fixture templates may contain a stale socket/FIFO; only this fixture caller opts into skipping
 * special entries. Product callers keep the default, which throws naming the entry.
 */
export function copyTreeSync(source: string, destination: string, options: CopyTreeOptions = {}): void {
	copyKitlibTreeSync(source, destination, { ...options, skipSpecial: true });
}
