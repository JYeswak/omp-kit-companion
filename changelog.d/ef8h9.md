fix(doctor): the signal scope fails closed on four inputs a verifier opened

SIGNALWIRE1 (ompkit-ef8h9) rework. A fresh verifier passed boxes [a] [b] [c] but showed the strong claim did not
hold; four inputs broke it, and every one now has a case.

1. An unparseable liveset, a liveset with no rows array, rows: [] or every row live:false all read OK over an
   empty table. The scope now parses the file itself and treats any of those as a named UNVERIFIED, and a
   readable liveset that lists no live seat is UNVERIFIED too - an empty view is never evidence of rollout.
2. receiptsBySeat did running ?? installed, so a seat-tagged receipt with no runningVersion was handed the
   machine's installed version and read CORE_INSTALLED current. The machine's version proves nothing about
   which release a seat runs: measured is now runningVersion only, installed is reported and never promotes.
3. Within one seat the later-iterated receipt won by directory order. receiptsBySeat now takes the caller's
   write-time key and the newest receipt per seat wins.
4. seatsFromLiveset hardcoded activity idle, so an unobserved seat was assumed idle and could be counted
   current. Activity is now observed: a liveset row's own activity, else a receipt row's, else UNKNOWN - and
   collectSignal no longer invents idle for a seat with no receipt either.

Measured after the rework on this Mac: `bun src/cli.ts doctor --scope signal --json` -> rc 0, UNVERIFIED,
0 of 17 live seats current, 17 unknown, and all 17 listed as not counted current because no liveset row
carries an observed activity. That is the honest reading and it is what the objective needs: the scope can no
longer report a seat current that nothing proved, nor a green empty table.

Suites: tests/cli/signal-scope.test.ts -> 8 pass 0 fail, 38 expect; tests/cli/shipsignal.test.ts -> 9 pass
0 fail, 67 expect; tests/cli/commands.test.ts + tests/cli/doctor-access.test.ts + tests/cli/shipsignal.test.ts
-> 42 pass 0 fail, 843 expect.

Known and still true in this tree: no writer emits seat or runningVersion yet - that is ompkit-xspe2's producer
c2beca7ebb, which is not in this branch's ancestry, so this scope reports UNKNOWN in production until that lands.

Bead: ompkit-ef8h9

Deploy-Step: omp-kit doctor --scope signal --json
