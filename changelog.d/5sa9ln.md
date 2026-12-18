### Fixed
- **The builder packet carries every owned over-cap file's parent line ceiling, and the driver refuses a candidate that grows one before any reviewer spawns.**
  MODULESIZE1 (`ompkit-g3ex2n`) refused staged modules that grew past their 800-line parent ceiling only at
  the land fresh gate, after full review spend: two conveyor candidates were refused there (FRONTENDGATE1
  `ompkit-ljtuu6`, GRILLREADY1 `ompkit-grillready-owpvfo`) because nothing in the builder packet or admission
  told the builders the ceilings. The builder packet now lists one sentence per owned judged file that exists
  at the parent over 800 lines (`src/module-ceilings.ts`, mirrored on the `MODULESIZE1` wording and judged
  extensions), the pre-spend budget probe sizes the worst case, and the first station after the build refuses
  a grown ceiling with the file, parent and candidate counts (`module size ceiling refused before review`)
  before any reviewer spawns. Net-zero and shrunk files, under-cap growth and unjudged paths are untouched,
  and `src/bead-pipeline.ts` stays at its 7894-line parent ceiling.

Bead: ompkit-5sa9ln
