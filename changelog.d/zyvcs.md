fix: serialize scratch budget ledger read-modify-write under one lock

Concurrent `omp-kit scratch new` and `release` calls could lose each other's ledger entries because
the ledger was read, the gone-dir sweep and budget check ran, and the whole object was written
back with no lock (ompkit-zyvcs, SCRATCHLEDGERRACE1). The ledger read-modify-write now runs under a
kitlib lock keyed on the ledger path, with a bounded deadline that refuses `ledger-lock-busy`
instead of writing blind. The concurrent create/release and busy-lock tests are queued for the
next admitted environment; no live .203 verification is claimed here.
