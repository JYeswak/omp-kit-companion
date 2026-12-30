#!/usr/bin/env python3
"""Gate registry: every gate event names a registered gate and an owner (GATEREG1)."""
from __future__ import annotations

import json
import os
from pathlib import Path
import stat
import sys

REGISTRY_MODES = ('--validate-registry', '--list-gates', '--check-gate', '--verify-ledger')
GATE_REGISTRY_SCHEMA = 'omp-kit.gate-registry.v1'
GATE_REGISTRY_DEFAULT = Path(__file__).resolve().parent.parent / 'config' / 'gate-registry.json'


class GateRegistryError(ValueError):
    """The gate registry is missing, incomplete, or does not own a gate."""


def bounded_regular_read(path: Path, cap: int) -> bytes | None:
    """Read a regular file up to cap bytes; refuse symlinks and oversized files."""
    try:
        info = os.lstat(path)
    except OSError:
        return None
    if not stat.S_ISREG(info.st_mode) or info.st_size > cap:
        return None
    try:
        with open(path, 'rb') as handle:
            return handle.read(cap)
    except OSError:
        return None


def gate_registry_path(env=None):
    raw = (os.environ if env is None else env).get('GATE_REGISTRY', '').strip()
    return Path(raw) if raw else GATE_REGISTRY_DEFAULT


def load_gate_registry(path=None):
    """Load gate -> owner. Missing, malformed, or incomplete registry always refuses."""
    target = Path(path) if path is not None else gate_registry_path()
    try:
        raw = bounded_regular_read(target, 1024 * 1024)
    except OSError as error:
        raise GateRegistryError(f'gate registry unreadable: {target}: {error}') from error
    if raw is None:
        raise GateRegistryError(f'gate registry missing: {target}')
    try:
        document = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise GateRegistryError(f'gate registry invalid JSON: {target}: {error}') from error
    if not isinstance(document, dict) or document.get('schema') != GATE_REGISTRY_SCHEMA:
        raise GateRegistryError(f'gate registry schema must be {GATE_REGISTRY_SCHEMA}: {target}')
    gates = document.get('gates')
    if not isinstance(gates, dict) or not gates:
        raise GateRegistryError(f'gate registry incomplete: no gates listed in {target}')
    owners = {}
    for gate, owner in gates.items():
        if not isinstance(gate, str) or not gate.strip() or gate != gate.strip():
            raise GateRegistryError(f'gate registry incomplete: invalid gate name {gate!r} in {target}')
        if not isinstance(owner, str) or not owner.strip():
            raise GateRegistryError(f'gate registry incomplete: gate {gate!r} has no owner in {target}')
        owners[gate] = owner.strip()
    return owners


def gate_owner(gate, registry=None, path=None):
    """Return the registered owner, refusing an unregistered or malformed gate."""
    target = Path(path) if path is not None else gate_registry_path()
    owners = registry if registry is not None else load_gate_registry(target)
    if not isinstance(gate, str) or not gate or gate not in owners:
        raise GateRegistryError(f'unregistered gate: {gate!r} has no owner in {target}')
    return owners[gate]


def verify_gate_ledger(ledger, registry=None, path=None):
    """Every gate event row must name a registered gate with a nonempty owner."""
    target = Path(path) if path is not None else gate_registry_path()
    owners = registry if registry is not None else load_gate_registry(target)
    errors = []
    try:
        with open(ledger, 'r', encoding='utf-8', errors='replace') as handle:
            for number, line in enumerate(handle, 1):
                if not line.strip():
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError as error:
                    errors.append(f'line {number}: invalid JSON: {error}')
                    continue
                gate = row.get('gate') if isinstance(row, dict) else None
                if not isinstance(gate, str) or gate not in owners:
                    errors.append(f'line {number}: unregistered gate {gate!r} in {target}')
    except OSError as error:
        errors.append(f'ledger unreadable: {ledger}: {error}')
    return errors


def run_registry_mode(mode, argv):
    """Run one registry CLI mode, exiting 0 on success or 1 on refusal."""
    try:
        if mode == '--validate-registry':
            if argv:
                raise GateRegistryError('--validate-registry takes no arguments')
            owners = load_gate_registry()
            print(f'gate registry ok: {len(owners)} gates in {gate_registry_path()}')
        elif mode == '--list-gates':
            if argv:
                raise GateRegistryError('--list-gates takes no arguments')
            for gate in sorted(load_gate_registry()):
                print(gate)
        elif mode == '--check-gate':
            if len(argv) != 1:
                raise GateRegistryError('usage: --check-gate GATE')
            print(f'gate={argv[0]} owner={gate_owner(argv[0])}')
        elif len(argv) != 1:
            raise GateRegistryError('usage: --verify-ledger PATH')
        else:
            errors = verify_gate_ledger(argv[0])
            if errors:
                for line in errors:
                    print(f'GATE_REGISTRY_REFUSED: {line}', file=sys.stderr)
                sys.exit(1)
            print(f'gate ledger ok: {argv[0]}')
        sys.exit(0)
    except GateRegistryError as error:
        print(f'GATE_REGISTRY_REFUSED: {error}', file=sys.stderr)
        sys.exit(1)
