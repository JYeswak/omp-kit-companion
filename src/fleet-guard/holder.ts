/**
 * GUARDHOLDSEEN1 (ompkit-guardholdseen1-v8dje): one holder-identity rule for every custody reader.
 *
 * The Board records the holder string the reserve verb was given (AGENT_NAME, or a seat name a human typed), and a
 * commit hook's AGENT_NAME can differ from it by case or surrounding space. Comparing raw strings turns a seat's own
 * live hold into a foreign hold: measured at origin/main in a canonical checkout, a hold held by `ProbeSeat` was
 * reported as "which ProbeSeat holds exclusively; ask ProbeSeat" for the caller `probeseat`, while
 * `omp-kit reservations` listed the same hold for that seat. Names therefore compare case-insensitively after
 * trimming, in the guard's git check and in the write-tool hot path alike.
 */
export function sameHolder(a: string, b: string): boolean {
	return a.trim().toLowerCase() === b.trim().toLowerCase();
}
