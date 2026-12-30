### Fixed

- Witness discrimination now treats a node test module-load or syntax failure (`ERR_MODULE_NOT_FOUND`, `SyntaxError`, or a failing test at `<file>:1:1` with `'test failed'` and no assertion-specific error) as unjudged instead of discriminating, while a real `AssertionError` still discriminates. Generic TAP `not ok` file rows are no longer mistaken for assertion evidence. (`ompkit-2csb6y`)
