feat: record the seat and running version on every kit update receipt

The receipt named only the machine, so no reader could answer "every eligible seat current"
(ompkit-xspe2, J-2026-12-11-35). record() now measures runningVersion and seat on every path, like the
launcher, and an unnamed seat stays null.
