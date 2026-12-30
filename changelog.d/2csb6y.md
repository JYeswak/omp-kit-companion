### Fixed

- Witness discrimination now treats a node test module-load or syntax failure (`ERR_MODULE_NOT_FOUND`, `SyntaxError`, or a failing test at `<file>:1:1` with `'test failed'` and no assertion) as unjudged instead of discriminating, while a real `AssertionError` still discriminates. (`ompkit-2csb6y`)
