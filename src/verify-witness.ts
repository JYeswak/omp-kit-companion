/**
 * WITNESSLOAD1 (ompkit-2csb6y): a module-load or build error is not an
 * assertion. It proves no assertion ran and must stay UNJUDGED rather than
 * count as parent discrimination.
 */
export function parentShowsOnlyLoadFailure(out: string): boolean {
	const text = out.replace(/\x1b\[[0-9;]*m/g, "");
	const loadError = /\bERR_MODULE_NOT_FOUND\b|\bSyntaxError\b/.test(text)
		|| (/test at [^\r\n]*:1:1\b/.test(text) && /'test failed'/.test(text));
	if (!loadError) return false;
	// WITNESSLOAD1 (ompkit-2csb6y): a generic TAP "not ok" file/subtest row is
	// not assertion evidence; only an assertion-specific signal means a test ran.
	const assertionEvidence = /AssertionError|\bERR_ASSERTION\b|error:\s*expect\(|\(fail\)/i.test(text);
	return !assertionEvidence;
}
