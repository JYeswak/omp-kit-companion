"""SUITEDECLARE1 (ompkit-xe0m7.1): the conveyor's own tests are part of the declared suite.

declared_suite_files() defines what a full-suite verdict must judge, so a directory missing from it is
invisible to the release verdict. tests/pipeline (49 files) held the conveyor's own tests and was in
neither the path form nor the git form of the declaration.
"""
import importlib.util
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('store', REPO / 'scripts' / 'full-suite-verdict-store.py')
store = importlib.util.module_from_spec(spec)
spec.loader.exec_module(store)


def main() -> int:
    declared = store.declared_suite_files(REPO)
    on_disk = sorted(p.relative_to(REPO).as_posix() for p in (REPO / 'tests' / 'pipeline').glob('*.test.ts'))
    assert on_disk, 'tests/pipeline has no test files'
    missing = [path for path in on_disk if path not in declared]
    assert not missing, f'undeclared pipeline tests: {missing[:5]}'
    for prefix in ('tests/cli/', 'tests/fleet-guard/', 'extensions/', 'src/'):
        assert any(path.startswith(prefix) for path in declared), f'declaration lost {prefix}'
    print(f'declared {len(declared)} files, pipeline {len(on_disk)}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
