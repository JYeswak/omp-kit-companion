#!/usr/bin/env python3
"""Best-effort hook replay. Read-only observations; generated CC policy, never token logs."""
from __future__ import annotations

import collections
import datetime
import hashlib
import json
import math
import os
from pathlib import Path
import re
import secrets
import stat
import sys
import time

import kitlib_jsonl
import pysafe
from gate_registry import REGISTRY_MODES, bounded_regular_read, run_registry_mode
from kitlib_run import run

LIMIT = 32768
FIELDS = ('tool', 'arguments', 'cwd', 'staged_paths', 'diff_sha256', 'message', 'custody')
SEAT_NAME_RE = re.compile(r'^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$')
SEAT_SESSION_KEY_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$')
SEAT_NAME_MAX_BYTES = 4096
SESSION_HEAD_MAX_BYTES = 64 * 1024


def stored_session_seat_name(env: dict[str, str]) -> str:
    """The seat-identity extension's stored name for this session, when env carries no AGENT_NAME."""
    session_id = env.get('PI_SESSION_ID', '').strip()
    if not session_id:
        session_file = env.get('PI_SESSION_FILE', '').strip()
        if session_file:
            head = bounded_regular_read(Path(session_file), SESSION_HEAD_MAX_BYTES)
            if head is not None:
                for line in head.decode('utf-8', errors='replace').splitlines()[:24]:
                    if not line:
                        continue
                    try:
                        record = json.loads(line)
                    except ValueError:
                        break
                    if isinstance(record, dict) and record.get('type') == 'session':
                        raw_id = record.get('id')
                        if isinstance(raw_id, str) and raw_id.strip():
                            session_id = raw_id.strip()
                        break
    if not session_id:
        return ''
    home = env.get('HOME', '').strip()
    if not home:
        return ''
    xdg = env.get('XDG_STATE_HOME', '').strip()
    state_root = Path(xdg) / 'omp-kit' if xdg.startswith('/') else Path(home) / '.local' / 'state' / 'omp-kit'
    key = session_id if SEAT_SESSION_KEY_RE.fullmatch(session_id) else hashlib.sha256(session_id.encode('utf-8')).hexdigest()
    raw = bounded_regular_read(state_root / 'seat-names' / f'{key}.json', SEAT_NAME_MAX_BYTES)
    if raw is None:
        return ''
    try:
        record = json.loads(raw.decode('utf-8'))
    except (ValueError, UnicodeError):
        return ''
    name = record.get('name') if isinstance(record, dict) else None
    if not isinstance(name, str):
        return ''
    name = name.strip()
    if len(name) > 64 or not SEAT_NAME_RE.fullmatch(name):
        return ''
    return name


class ScrubPolicy:
    """The existing TS scrub policy as shared data; absent/invalid policy is fatal."""

    def __init__(self, path: Path | None = None) -> None:
        here = Path(__file__).resolve().parent
        if path is None:
            path = here / 'secret-output-policy.v1.json'
            if not path.is_file():
                path = here.parent / 'src' / 'secret-output-policy.v1.json'
        policy = json.loads(path.read_text())
        if policy.get('schema_version') != 'omp-kit.secret-output-policy.v1' or not isinstance(policy.get('binding_keys'), list) or len(policy['binding_keys']) != 7 or not all(isinstance(key, str) and key for key in policy['binding_keys']):
            raise ValueError('SECRET_OUTPUT_POLICY_INVALID')
        self.binding_keys = frozenset(policy['binding_keys'])
        secret_flags = policy.get('secret_flags')
        if (not isinstance(secret_flags, list) or not secret_flags
                or not all(isinstance(flag, str) and len(flag) >= 2 and flag.startswith('-') and flag != '--' and '=' not in flag and all('!' <= char <= '~' for char in flag) for flag in secret_flags)
                or len(set(secret_flags)) != len(secret_flags)):
            raise ValueError('SECRET_OUTPUT_POLICY_INVALID')
        self.secret_flags = frozenset(secret_flags)
        self.short_secret_flags = tuple(flag for flag in secret_flags if len(flag) == 2 and flag[1] != '-')
        self.patterns = {}
        for name in ('GH_CLASSIC', 'GH_FINE_GRAINED', 'ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_PROJECT_KEY', 'AWS_ACCESS_KEY', 'SLACK_TOKEN', 'CI_LIVE_KEY', 'HOSTS_OAUTH_TOKEN', 'SECURITY_PASSWORD'):
            spec = policy['patterns'][name]
            if not isinstance(spec.get('pattern'), str) or spec.get('flags') not in ('g', 'gm'):
                raise ValueError('SECRET_OUTPUT_POLICY_INVALID')
            self.patterns[name] = self.compile_scrub_pattern(spec['pattern'], spec['flags'])
        replay_spec = policy['replay_patterns']['GENERIC_ASSIGNMENT']
        if not isinstance(replay_spec.get('pattern'), str) or replay_spec.get('flags') != 'gi':
            raise ValueError('SECRET_OUTPUT_POLICY_INVALID')
        self.replay_assignment = re.compile(replay_spec['pattern'], re.ASCII | re.IGNORECASE)

    @staticmethod
    def compile_scrub_pattern(source: str, flags: str) -> re.Pattern:
        """Translate tokens in the original policy only, never inserted regex text."""
        whitespace = r'\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
        parts = []
        in_class = False
        class_content = -1
        at = 0
        while at < len(source):
            char = source[at]
            if char == '\\':
                if at + 1 >= len(source):
                    raise ValueError('SECRET_OUTPUT_POLICY_UNSUPPORTED_ESCAPE')
                escaped = source[at + 1]
                if escaped == 's':
                    parts.append(whitespace if in_class else '[' + whitespace + ']')
                elif escaped == 'S':
                    if in_class:
                        raise ValueError('SECRET_OUTPUT_POLICY_UNSUPPORTED_CLASS_COMPLEMENT')
                    parts.append('[^' + whitespace + ']')
                else:
                    parts.append(source[at:at + 2])
                at += 2
                continue
            if char == '[' and not in_class:
                in_class = True
                class_content = at + 1 + (1 if source[at + 1:at + 2] == '^' else 0)
            elif char == ']' and in_class and at > class_content:
                in_class = False
            if not in_class and 'm' in flags and char in ('^', '$'):
                parts.append(r'(?<![^\n\r\u2028\u2029])' if char == '^' else r'(?=[\n\r\u2028\u2029]|\Z)')
            else:
                parts.append(char)
            at += 1
        if in_class:
            raise ValueError('SECRET_OUTPUT_POLICY_UNSUPPORTED_CLASS')
        return re.compile(''.join(parts), re.ASCII)

    @staticmethod
    def fingerprint(value: str) -> str:
        return 'fp:' + hashlib.sha256(value.encode('utf-8')).hexdigest()[:16]

    def scrub(self, text: str) -> str:
        text = self.patterns['HOSTS_OAUTH_TOKEN'].sub(lambda match: match[1] + self.fingerprint(match[2]), text)
        for name in ('GH_CLASSIC', 'GH_FINE_GRAINED', 'ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'OPENAI_PROJECT_KEY', 'AWS_ACCESS_KEY', 'SLACK_TOKEN', 'CI_LIVE_KEY'):
            text = self.patterns[name].sub(lambda match: self.fingerprint(match[0]), text)
        return self.patterns['SECURITY_PASSWORD'].sub(lambda match: match[1] + '"[REDACTED]"', text)

    def assignments(self, text: str) -> str:
        # Normalize JS-only whitespace for Python's ASCII engine, preserving original
        # spans/prefix bytes in the replacement. ASCII case/boundaries match JS /gi.
        def js_space(char: str) -> bool:
            point = ord(char)
            return point in (0xA0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF) or 0x2000 <= point <= 0x200A
        normalized = ''.join(' ' if js_space(char) else char for char in text)
        parts = []
        at = 0
        for match in self.replay_assignment.finditer(normalized):
            parts.extend((text[at:match.start()], text[match.start(1):match.end(1)], '<redacted>'))
            at = match.end()
        if not parts:
            return text
        parts.append(text[at:])
        return ''.join(parts)

    def scrub_replay(self, text: str, key: str = '') -> str:
        assigned = self.assignments(text)
        if key and assigned == text and self.assignments(key + '=' + text) != key + '=' + text:
            return '[REDACTED]'
        return self.scrub(assigned)




def compile_regex(spec: dict) -> re.Pattern:
    if spec.get('flags') != 'u':
        raise ValueError('CC_CREDENTIAL_REGEX_DIALECT')
    pattern = re.sub(r'\\u\{([0-9a-fA-F]+)\}', lambda match: '\\U%08x' % int(match[1], 16), spec['pattern'])
    # ECMAScript word boundaries are ASCII; normalized Unicode character classes stay intact.
    pattern = pattern.replace(r'\b', r'(?:(?<![A-Za-z0-9_])(?=[A-Za-z0-9_])|(?<=[A-Za-z0-9_])(?![A-Za-z0-9_]))')
    return re.compile(pattern)


class CredentialScreen:
    def __init__(self) -> None:
        here = Path(__file__).resolve().parent
        source = here / 'cc-credential-shapes.v1.json'
        if not source.is_file():
            source = here.parent / 'src' / 'cc-credential-shapes.v1.json'
        catalog = json.loads(source.read_text())
        if catalog.get('schema_version') != 'omp-kit.cc.credential-shapes.v1' or catalog.get('regex_dialect') != 'ecmascript-u' or not catalog.get('rules'):
            raise ValueError('CC_CREDENTIAL_CATALOG')
        self.ranges = catalog['python_digit_ranges']
        self.global_allows = [self.allow_spec(value) for value in catalog.get('global_allowlists', [])]
        self.rules = [(rule, compile_regex(rule['regex']), [self.allow_spec(value) for value in rule.get('allowlists', [])]) for rule in catalog['rules']]

        self.scrub_policy = ScrubPolicy()
    @staticmethod
    def allow_spec(spec: dict) -> tuple:
        regexes = [compile_regex(value) for value in spec.get('regexes', [])]
        words = [word.lower() for word in spec.get('stopwords', [])]
        and_condition = spec.get('condition') == 'AND'
        applicable = bool(regexes or words) and not (and_condition and spec.get('needs_path') is True)
        return and_condition, spec.get('target', 'secret'), regexes, words, applicable

    @staticmethod
    def allowed(spec: tuple, secret: str, match: str, line: str) -> bool:
        and_condition, target, regexes, words, applicable = spec
        if not applicable:
            return False
        candidate = line if target == 'line' else match if target == 'match' else secret
        regex_match = any(regex.search(candidate) is not None for regex in regexes)
        word_match = any(word in secret.lower() for word in words)
        return ((not regexes or regex_match) and (not words or word_match)) if and_condition else regex_match or word_match

    def __call__(self, text: str) -> bool:
        lower = text.lower()
        for rule, regex, allows in self.rules:
            if rule.get('keywords') and not any(word.lower() in lower for word in rule['keywords']):
                continue
            for match in regex.finditer(text):
                group = rule.get('secret_group', 0)
                secret = match.group(group) if group > 0 and group <= len(match.groups()) and match.group(group) else next((value for value in match.groups() if value), match.group())
                threshold = rule.get('entropy')
                if threshold is not None:
                    counts = collections.Counter(secret)
                    entropy = -sum((count / len(secret)) * math.log2(count / len(secret)) for count in counts.values()) if secret else 0
                    has_digit = any(any(start <= ord(char) <= end for start, end in self.ranges) for char in secret)
                    if entropy <= threshold or (rule['id'].startswith('generic') and not has_digit):
                        continue
                if not any(self.allowed(allow, secret, match.group(), text) for allow in [*allows, *self.global_allows]):
                    return True
        return False


def capture(input_value: dict, screen: CredentialScreen, *, lost: bool = False) -> dict:
    redacted = False
    truncated = lost
    nodes = 0

    def clean(value: object, depth: int = 0, key: str = '') -> object:
        nonlocal redacted, truncated, nodes
        nodes += 1
        if nodes > 1024 or depth > 8:
            truncated = True
            return None
        if isinstance(value, str):
            # The entire original string is screened BEFORE any prefix is retained.
            if len(value) > 8192:
                truncated = True
            if key.lower() in screen.scrub_policy.binding_keys or screen(value) or (key and screen(key + '=' + value)):
                redacted = True
                return '[REDACTED]'
            scrubbed = screen.scrub_policy.scrub_replay(value, key)
            if scrubbed != value:
                redacted = True
            return scrubbed[:8192]
        if value is None or isinstance(value, (bool, int)) or (isinstance(value, float) and math.isfinite(value)):
            return value
        if isinstance(value, list):
            if len(value) > 128:
                truncated = True
            result = []
            hide_next = False
            for item in value[:128]:
                if hide_next:
                    hide_next = False
                    redacted = True
                    if isinstance(item, str) and len(item) > 8192:
                        truncated = True
                    result.append('[REDACTED]')
                    continue
                if isinstance(item, str):
                    if item in screen.scrub_policy.secret_flags:
                        hide_next = True
                    else:
                        equals = item.find('=')
                        flag = item[:equals] if equals > 0 and item[:equals] in screen.scrub_policy.secret_flags else next(
                            (flag for flag in screen.scrub_policy.short_secret_flags if len(item) > len(flag) and item.startswith(flag)), None)
                        if flag:
                            redacted = True
                            if len(item) > 8192:
                                truncated = True
                            result.append(flag + ('=' if equals == len(flag) else '') + '[REDACTED]')
                            continue
                result.append(clean(item, depth + 1))
            return result
        if isinstance(value, dict):
            result = {}
            if len(value) > 128:
                truncated = True
            for name, item in list(value.items())[:128]:
                safe_name = str(clean(str(name)))[:256]
                if len(safe_name) != len(str(name)):
                    truncated = True
                result[safe_name] = clean(item, depth + 1, str(name))
            return result
        truncated = True
        return None

    replay = {'version': 1, **{key: clean(input_value.get(key)) for key in FIELDS}}
    if isinstance(replay['staged_paths'], list):
        replay['staged_paths'] = [path for path in replay['staged_paths'] if isinstance(path, str)]
    replay.update(redacted=redacted, truncated=truncated, missing=[key for key in FIELDS if replay[key] is None])
    while len(json.dumps(replay, ensure_ascii=False, separators=(',', ':')).encode()) > LIMIT:
        key = max(FIELDS, key=lambda name: len(json.dumps(replay[name])))
        replay[key] = None
        replay['truncated'] = True
        if key not in replay['missing']:
            replay['missing'].append(key)
    return replay


def observe_git(cwd: str, args: list[str], *, keep_failed_stdout=False) -> tuple[bytes | None, bool]:
    try:
        result = run(['git', *args], cwd=cwd, deadline_s=2, max_output_bytes=8 * 1024 * 1024)
        complete = not result.timed_out and not result.truncated
        return result.stdout if complete and (result.rc == 0 or keep_failed_stdout) else None, result.truncated
    except (OSError, ValueError):
        return None, False


def observe_custody(cwd: str, paths: list[str] | None) -> dict:
    """Resolve the same canonical fleet reader as src/custody.ts; never reserve."""
    roots = [os.environ['OMP_KIT_FLEET_ROOT']] if os.environ.get('OMP_KIT_FLEET_ROOT') else []
    config = os.environ.get('OMP_KIT_FLEET_WATCH_CONFIG') or str(Path.home() / '.config' / 'omp-kit' / 'fleet-watch.json')
    try:
        sessions = json.loads(Path(config).read_text()).get('sessions', [])
        roots.extend(row['repo'] for row in sessions if isinstance(row, dict) and isinstance(row.get('repo'), str))
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    script = None
    for root in roots:
        candidate = Path(root) / 'scripts' / 'cc' / 'custody.py'
        try:
            stat = candidate.lstat()
            if candidate.is_file() and not candidate.is_symlink() and stat.st_uid == os.getuid():
                script = candidate
                break
        except OSError:
            continue
    if script is None or not paths:
        return {'status': 'UNAVAILABLE', 'reason': 'Canonical custody reader unavailable.' if script is None else 'No staged paths were observed.'}
    observations = []
    seat = os.environ.get('BR_ACTOR') or os.environ.get('BR_AGENT_NAME') or os.environ.get('AGENT_NAME')
    for path in paths[:16]:
        try:
            result = run(['python3', str(script), '--repo', cwd, *(['--agent', seat] if seat else []), path], cwd=cwd, deadline_s=2, max_output_bytes=65536)
            if result.timed_out or result.truncated:
                observations.append({'path': path, 'status': 'UNAVAILABLE', 'reason': 'Canonical custody read exceeded its observation bound.'})
            else:
                observations.append({'path': path, 'rc': result.rc, 'result': json.loads(result.stdout)})
        except (OSError, ValueError):
            observations.append({'path': path, 'status': 'UNAVAILABLE', 'reason': 'Canonical custody reader could not complete.'})
    return {'observations': observations, **({'omitted_paths': len(paths) - 16} if len(paths) > 16 else {})}


def capture_hook(argv: list[str], screen: CredentialScreen, env) -> dict:
    cwd = os.getcwd()
    paths, path_lost = observe_git(cwd, ['diff', '--cached', '--name-only', '-z'])
    diff, diff_lost = observe_git(cwd, ['diff', '--cached', '--binary', '--no-ext-diff'])
    hook = env.get('OMP_KIT_GATE_EVENT_HOOK')
    args: object = argv
    if env.get('OMP_KIT_GATE_EVENT_ARGUMENTS'):
        try:
            args = json.loads(env['OMP_KIT_GATE_EVENT_ARGUMENTS'])
        except ValueError:
            args = None
    message_file = env.get('OMP_KIT_GATE_EVENT_MESSAGE_FILE')
    if not message_file and hook in ('commit-msg', 'prepare-commit-msg') and argv:
        message_file = argv[0]
    message = None
    message_lost = False
    if message_file:
        try:
            with open(message_file, 'rb') as handle:
                raw = handle.read(1024 * 1024 + 1)
            if len(raw) > 1024 * 1024:
                # Do not retain an unscreened prefix of an oversized secret-bearing file.
                message_lost = True
            else:
                try:
                    message = raw.decode('utf-8')
                except UnicodeDecodeError:
                    message = raw.decode('utf-8', errors='replace')
                    message_lost = True
        except OSError:
            pass
    arguments = {'hook': hook, 'argv': args, 'message_file': message_file}
    if 'OMP_KIT_GATE_EVENT_COMMAND' in env:
        arguments['command'] = env['OMP_KIT_GATE_EVENT_COMMAND']
    if not argv and hook is None and 'OMP_KIT_GATE_EVENT_ARGUMENTS' not in env and 'OMP_KIT_GATE_EVENT_COMMAND' not in env and message_file is None:
        arguments = None
    staged = None
    if paths is not None:
        try:
            decoded_paths = paths.decode('utf-8')
        except UnicodeDecodeError:
            decoded_paths = paths.decode('utf-8', errors='replace')
            path_lost = True
        staged = [path for path in decoded_paths.split('\0') if path]
    custody = observe_custody(cwd, staged)
    return capture({'tool': 'git-hook' if hook is not None else None, 'arguments': arguments, 'cwd': cwd,
                    'staged_paths': staged,
                    'diff_sha256': hashlib.sha256(diff).hexdigest() if diff is not None else None,
                    'message': message, 'custody': custody}, screen, lost=path_lost or diff_lost or message_lost)


def write_event(argv, screen, env, repo):
    now = datetime.datetime.now(datetime.timezone.utc)
    started_epoch = float(env.get('OMP_KIT_GATE_EVENT_STARTED_EPOCH', now.timestamp()))
    started_mono = float(env.get('OMP_KIT_GATE_EVENT_STARTED_MONO', time.clock_gettime(time.CLOCK_MONOTONIC)))
    finished_mono = float(env.get('OMP_KIT_GATE_EVENT_FINISHED_MONO', started_mono))
    duration = finished_mono - started_mono
    if not all(math.isfinite(value) for value in (started_epoch, started_mono, finished_mono)) or duration < 0:
        raise ValueError('Invalid gate event timing')
    row = {'ts': now.isoformat().replace('+00:00', 'Z'),
           'seat': env.get('GATE_EVENT_SEAT') or None, 'act': env['GATE_EVENT_ACT'],
           'target': env.get('GATE_EVENT_TARGET') or None, 'gate': env['GATE_EVENT_GATE'], 'kind': env['GATE_EVENT_KIND'],
           'repo': repo, 'member': env['GATE_EVENT_GATE'],
           'started_at': datetime.datetime.fromtimestamp(started_epoch, datetime.timezone.utc).isoformat().replace('+00:00', 'Z'),
           'duration_s': duration}
    if env.get('OMP_KIT_GATE_EVENT_HOOK'):
        row['hook'] = env['OMP_KIT_GATE_EVENT_HOOK']
    attempt = env.get('GATE_EVENT_ATTEMPT')
    if attempt:
        row['attempt'] = attempt
    invocation_id = env.get('GATE_EVENT_INVOCATION_ID')
    if invocation_id:
        row['invocation_id'] = invocation_id
    event_id = env.get('GATE_EVENT_EVENT_ID')
    if event_id:
        row['event_id'] = event_id
    elif attempt and not invocation_id:
        # Legacy standalone recorder calls keep the old alias; modern hook runs never use it.
        row['event_id'] = attempt
    raw_rc = env.get('OMP_KIT_GATE_EVENT_RC')
    if raw_rc is None:
        raw_rc = next((word[3:] for word in env.get('GATE_EVENT_DETAIL', '').split() if word.startswith('rc=')), None)
    if raw_rc is not None:
        try:
            row['rc'] = int(raw_rc)
        except ValueError:
            pass
    if row.get('rc') == 0 and row['kind'] == 'refuse':
        row['kind'] = 'pass'
    if env.get('GATE_EVENT_DETAIL'):
        row['detail'] = env['GATE_EVENT_DETAIL']
    for key in ('seat', 'act', 'target', 'gate', 'kind', 'repo', 'member', 'hook', 'attempt', 'event_id', 'invocation_id', 'detail'):
        if isinstance(row.get(key), str):
            metadata = capture({'message': row[key]}, screen)
            row[key] = metadata['message'] if metadata['message'] is not None else '[OMITTED]'
            if key == 'detail':
                row[key] = row[key][:400]
            if metadata['redacted']:
                row['metadata_redacted'] = True
            if metadata['truncated']:
                row['metadata_truncated'] = True
    if row['kind'] == 'refuse':
        row['replay'] = capture_hook(argv, screen, env)
    ledger = env['GATE_EVENT_LEDGER']
    kitlib_jsonl.append_jsonl(ledger, lambda _state: row, deadline_s=2, torn_tail='newline', state_dir=os.path.dirname(ledger))


GATE_ROLLUP_SCHEMA = 'omp-kit.gate-rollup.v1'


def rollup_ledger(path):
    """Aggregate gate-events rows per gate: fires, refusals and duration cost."""
    gates = {}
    total = {'fires': 0, 'refusals': 0, 'cost_s': 0.0}
    try:
        handle = open(path, 'r', encoding='utf-8', errors='replace')
    except OSError as error:
        raise ValueError(f'ledger unreadable: {path}: {error}') from error
    with handle:
        for number, line in enumerate(handle, 1):
            if not line.strip():
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError as error:
                raise ValueError(f'line {number}: invalid JSON: {error}') from error
            if not isinstance(row, dict):
                raise ValueError(f'line {number}: row is not an object')
            gate = row.get('gate')
            if not isinstance(gate, str) or not gate:
                raise ValueError(f'line {number}: missing gate')
            duration = row.get('duration_s', 0.0)
            if isinstance(duration, bool) or not isinstance(duration, (int, float)) \
                    or not math.isfinite(duration) or duration < 0:
                raise ValueError(f'line {number}: invalid duration_s')
            entry = gates.setdefault(gate, {'fires': 0, 'refusals': 0, 'cost_s': 0.0})
            entry['fires'] += 1
            if row.get('kind') == 'refuse':
                entry['refusals'] += 1
            entry['cost_s'] += float(duration)
            total['fires'] += 1
            if row.get('kind') == 'refuse':
                total['refusals'] += 1
            total['cost_s'] += float(duration)
    for entry in gates.values():
        entry['cost_s'] = round(entry['cost_s'], 6)
    total['cost_s'] = round(total['cost_s'], 6)
    return {'schema': GATE_ROLLUP_SCHEMA,
            'gates': {gate: gates[gate] for gate in sorted(gates)},
            'total': total}


EVENT_ERRORS = (OSError, ValueError, TypeError, KeyError, re.error, kitlib_jsonl.JsonlError)
FINDING = b'FINDING\t'
STDIN_HOOKS = ('pre-push', 'reference-transaction', 'post-rewrite')


def event_policy():
    if os.environ.get('OMP_KIT_GATE_EVENTS_SKIP'):
        return None
    try:
        state = os.environ.get('XDG_STATE_HOME')
        # A test fixture without its own XDG state must never write the live ledger.
        if not state:
            cwd = Path.cwd()
            roots = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders']
            if os.environ.get('TMPDIR'):
                roots.append(os.environ['TMPDIR'])
            temporary = [Path(root).resolve() for root in roots]
            if '/var/agent-tmp/' in str(cwd) or any(root == cwd or root in cwd.parents for root in temporary):
                return None
            state = str(Path.home() / '.local' / 'state')
        ledger_dir = os.path.join(state, 'omp-kit')
        old_mask = os.umask(0o077)
        try:
            os.makedirs(ledger_dir, exist_ok=True)
        finally:
            os.umask(old_mask)
        raw, _lost = observe_git(os.getcwd(), ['rev-parse', '--show-toplevel'])
        repo = raw.decode('utf-8', errors='replace').strip() if raw is not None else None
        return os.path.join(ledger_dir, 'gate-events.jsonl'), CredentialScreen(), repo
    except EVENT_ERRORS:
        return None  # Never emit unscreened evidence or change a member verdict.


def refusal_detail(stderr, rc):
    first = b''
    for line in stderr.split(b'\n'):
        line = line.replace(b'\t', b' ')
        first = first or line
        if any(word in line for word in (b'REFUSE', b'refused', b'FAIL', b'error')):
            return line
    return first or f'exit {rc} with no message'.encode()


DEFAULT_MEMBER_DEADLINE_S = 30
STALE_WORKTREE_LARGE_REMOVALS = 200
# Provisional: the 227-removal incident took 46.6s at load 80–110;
# 60s leaves 13.4s over that observation, not a measured p99.
STALE_WORKTREE_LARGE_DEADLINE_S = 60
MEMBER_DEADLINE_ENV = 'OMP_KIT_GATE_MEMBER_DEADLINE_S'
MIN_MEMBER_DEADLINE_S = 30
MAX_MEMBER_DEADLINE_S = 1800
KITLIB_GATE_TIMEOUT_ENV = 'KITLIB_GATE_TIMEOUT'
KITLIB_GATE_TIMEOUT_DEFAULT_S = 60


def member_deadline_override():
    """OMP_KIT_GATE_MEMBER_DEADLINE_S as whole seconds in range; unset is None."""
    raw = os.environ.get(MEMBER_DEADLINE_ENV)
    if raw is None or raw == '':
        return None
    if not re.fullmatch(r'[0-9]{1,4}', raw) or not MIN_MEMBER_DEADLINE_S <= int(raw) <= MAX_MEMBER_DEADLINE_S:
        raise ValueError(f'{MEMBER_DEADLINE_ENV} must be a whole number of seconds in '
                         f'{MIN_MEMBER_DEADLINE_S}..{MAX_MEMBER_DEADLINE_S}')
    return int(raw)


def preflight_stale_worktree_deadline(large):
    """The preflight harness's stale-worktree budget; invalid override falls back to defaults."""
    raw = os.environ.get(MEMBER_DEADLINE_ENV, '')
    if raw.isascii() and raw.isdigit() and 0 < len(raw) <= 9 and int(raw) > 0:
        override = int(raw)
        if large and override == DEFAULT_MEMBER_DEADLINE_S:
            return max(override, STALE_WORKTREE_LARGE_DEADLINE_S)
        return override
    return STALE_WORKTREE_LARGE_DEADLINE_S if large else DEFAULT_MEMBER_DEADLINE_S


def large_staged_removal():
    try:
        # Keep the inherited effective index, including Git's commit-only index.
        # Renames are delete/add here, as in the stale-worktree check.
        result = run(['git', 'diff', '--cached', '--numstat', '-z', '--no-renames',
                      '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', '--'],
                     deadline_s=2)
    except OSError:
        return False
    if result.rc != 0 or result.timed_out or result.killed or result.truncated:
        return False

    raw = result.stdout
    start = removals = 0
    while start < len(raw):
        end = raw.find(b'\x00', start)
        if end < 0:
            return False
        first = raw.find(b'\t', start, end)
        second = raw.find(b'\t', first + 1, end) if first >= 0 else -1
        if second < 0 or second + 1 == end:
            return False
        added, removed = raw[start:first], raw[first + 1:second]
        start = end + 1
        if added == removed == b'-':
            continue
        if not (added.isdigit() and removed.isdigit() and len(added) <= 20 and len(removed) <= 20):
            return False
        removals += int(removed)
    return removals >= STALE_WORKTREE_LARGE_REMOVALS


def run_chain(here, kind, argv, *, member_deadline_s=None):
    from kitlib_tmp import owned_tmp

    directory = Path(here) / 'hooks.d' / kind
    act = ('commit' if kind in ('pre-commit', 'commit-msg', 'prepare-commit-msg') else
           'publish' if kind == 'pre-push' else kind)
    defaulted_deadline = member_deadline_s is None
    override_deadline = None
    if defaulted_deadline:
        try:
            override_deadline = member_deadline_override()
        except ValueError as error:
            print(f'{act} REFUSED: {error}', file=sys.stderr, flush=True)
            return 1
        member_deadline_s = (DEFAULT_MEMBER_DEADLINE_S if override_deadline is None
                             else override_deadline)
    member_env = {}
    effective_seat = (os.environ.get('BR_ACTOR') or os.environ.get('BR_AGENT_NAME') or
                      os.environ.get('AGENT_NAME', ''))
    if not effective_seat:
        effective_seat = stored_session_seat_name(dict(os.environ))
        if effective_seat:
            member_env['AGENT_NAME'] = effective_seat
    if override_deadline is not None and KITLIB_GATE_TIMEOUT_ENV not in os.environ:
        member_env[KITLIB_GATE_TIMEOUT_ENV] = str(max(override_deadline, KITLIB_GATE_TIMEOUT_DEFAULT_S))
    # Git prints "HEAD" on the first commit even as it reports an unborn revision on stderr.
    target, _lost = observe_git(os.getcwd(), ['rev-parse', '--abbrev-ref', 'HEAD'], keep_failed_stdout=True)
    invocation_id = f'hook-{secrets.token_hex(12)}'
    legacy_attempt = f'git-{os.getppid()}'
    if kind == 'pre-push':
        legacy_attempt += '-' + str(time.time_ns())
    env = dict(os.environ, GATE_EVENT_ACT=act, OMP_KIT_GATE_EVENT_HOOK=kind,
               GATE_EVENT_TARGET=target.decode('utf-8', errors='replace').strip() if target else '',
               GATE_EVENT_SEAT=effective_seat,
               GATE_EVENT_ATTEMPT=legacy_attempt,
               GATE_EVENT_INVOCATION_ID=invocation_id,
               OMP_KIT_GATE_EVENT_MESSAGE_FILE=argv[0] if argv and kind in ('commit-msg', 'prepare-commit-msg') else '')
    policy = event_policy()
    findings, code = [], 0
    has_channel = any((Path(here) / root / 'kitlib-findings.sh').is_file() for root in ('.', 'scripts'))
    input_bytes = None
    if kind in STDIN_HOOKS and not sys.stdin.isatty():
        stdin_stat = os.fstat(sys.stdin.fileno())
        # Darwin kqueue cannot register /dev/null; it already has no input.
        if not (stat.S_ISCHR(stdin_stat.st_mode) and stdin_stat.st_rdev == os.stat(os.devnull).st_rdev):
            outcome, input_bytes, truncated = pysafe.read_stdin(5)
            if outcome != pysafe.OK or truncated:
                print(f'{act} REFUSED: hook stdin was incomplete; no members ran', file=sys.stderr, flush=True)
                return 124 if outcome == pysafe.TIMEOUT else 1
    with owned_tmp('hook-chain') as scratch:
        for number, hook in enumerate(sorted(directory.glob('[0-9][0-9]-*'))):
            if not hook.exists() or not os.access(hook, os.X_OK) or not hook.stat().st_mode & stat.S_IXUSR:
                continue
            with hook.open('rb') as fh:
                command = [str(hook)] if fh.read(2) == b'#!' else ['sh', str(hook)]
            # A member's delayed child cannot write into the next member's files.
            channel = Path(scratch) / f'{number}.findings'
            channel.write_bytes(b'')
            deadline = member_deadline_s
            if (kind == 'commit-msg' and hook.name == '49-omp-kit-stale-worktree'
                    and (defaulted_deadline or deadline == DEFAULT_MEMBER_DEADLINE_S)
                    and large_staged_removal()):
                deadline = max(deadline, STALE_WORKTREE_LARGE_DEADLINE_S)
            started_epoch = time.time()
            started = time.clock_gettime(time.CLOCK_MONOTONIC)
            problem = None
            try:
                result = run([*command, *argv], stdin=input_bytes, deadline_s=deadline,
                             env={**os.environ, **member_env, 'KITLIB_FINDINGS_FD': str(channel)})
                out, stderr = result.stdout.split(b'\n'), result.stderr
                if result.timed_out:
                    rc, problem = 124, (b'MEMBER_TIMEOUT',
                                        f'member exceeded its {deadline:g} s execution deadline'.encode())
                elif result.killed or result.truncated or result.rc is None:
                    rc, problem = 1, (b'MEMBER_UNVERIFIED', b'member output or process exit was incomplete')
                else:
                    rc = result.rc if result.rc >= 0 else 128 - result.rc
            except OSError as error:
                stderr = os.fsencode(str(error)) + b'\n'
                rc, out = 127 if isinstance(error, FileNotFoundError) else 126, []
            finished = time.clock_gettime(time.CLOCK_MONOTONIC)
            rows = [] if has_channel and channel.is_file() else [row for row in out if row.startswith(FINDING)]
            if channel.is_file():
                rows.extend(row for row in channel.read_bytes().split(b'\n') if row.startswith(FINDING))
            for line in out:
                if line and not line.startswith(FINDING):
                    sys.stdout.buffer.write(line + b'\n')
            sys.stdout.buffer.flush()
            sys.stderr.buffer.write(stderr)
            timed_out = problem is not None and problem[0] == b'MEMBER_TIMEOUT'
            if problem or (rc and not rows):
                label, detail = problem or (b'MEMBER_REFUSED', refusal_detail(stderr, rc))
                if timed_out:
                    remedy = (f'raise {MEMBER_DEADLINE_ENV} ({MIN_MEMBER_DEADLINE_S}..{MAX_MEMBER_DEADLINE_S}) '
                              'or fix the slow member').encode()
                else:
                    remedy = b'read the member output above'
                rows.append(FINDING + os.fsencode(hook.name) + b'\t' + label + b'\t' + detail +
                            b'\t' + remedy + b'\t-')
            findings.extend(rows)
            if rows and not code:
                code = rc or 1
            if policy:
                ledger, screen, repo = policy
                detail = f'findings={len(rows)} rc={rc}'
                if problem:
                    detail += ' ' + problem[0].decode('ascii')
                try:
                    write_event(argv, screen, dict(env, GATE_EVENT_LEDGER=ledger, GATE_EVENT_GATE=hook.name,
                                GATE_EVENT_EVENT_ID=f'{invocation_id}:{number}:{hook.name}',
                                GATE_EVENT_KIND=('timeout' if timed_out else 'refuse') if rc else 'pass',
                                GATE_EVENT_DETAIL=detail, OMP_KIT_GATE_EVENT_RC=str(rc),
                                OMP_KIT_GATE_EVENT_STARTED_EPOCH=str(started_epoch),
                                OMP_KIT_GATE_EVENT_STARTED_MONO=str(started),
                                OMP_KIT_GATE_EVENT_FINISHED_MONO=str(finished)), repo)
                except EVENT_ERRORS:
                    pass
    if code:
        timed_out = sum(1 for row in findings if row.split(b'\t', 3)[2:3] == [b'MEMBER_TIMEOUT'])
        if timed_out and timed_out == len(findings):
            print(f'{act} TIMED OUT: {len(findings)} finding(s); raise {MEMBER_DEADLINE_ENV} '
                  f'({MIN_MEMBER_DEADLINE_S}..{MAX_MEMBER_DEADLINE_S}) or fix the slow member, then retry once:',
                  file=sys.stderr, flush=True)
        elif timed_out:
            print(f'{act} REFUSED: {len(findings)} finding(s), {timed_out} timed out; fix every refusal, '
                  f'raise {MEMBER_DEADLINE_ENV} for the deadline, then retry once:', file=sys.stderr, flush=True)
        else:
            print(f'{act} REFUSED: {len(findings)} finding(s); fix every one, then retry once:', file=sys.stderr, flush=True)
        for row in findings:
            _, gate, label, detail, remedy, fix = (row.split(b'\t', 5) + [b''] * 5)[:6]
            sys.stderr.buffer.write(b'  ' + gate + b' ' + label + b': ' + detail + b'\n    remedy: ' + remedy + b'\n')
            if fix != b'-':
                sys.stderr.buffer.write(b'    fix: ' + fix + b'\n')
        if os.environ.get('OMP_KIT_FINDINGS_JSON'):
            sys.stdout.buffer.write(b'\n'.join(findings) + b'\n')
    return code


if __name__ == '__main__':
    mode, *argv = sys.argv[1:]
    if mode == '--chain':
        sys.exit(run_chain(*argv[:2], argv[2:]))
    if mode == '--rollup-ledger':
        if len(argv) != 1:
            print('GATE_ROLLUP_REFUSED: usage: --rollup-ledger PATH', file=sys.stderr)
            sys.exit(1)
        try:
            print(json.dumps(rollup_ledger(argv[0]), sort_keys=True, separators=(',', ':')))
        except (OSError, ValueError) as error:
            print(f'GATE_ROLLUP_REFUSED: {error}', file=sys.stderr)
            sys.exit(1)
        sys.exit(0)
    if mode in REGISTRY_MODES:
        run_registry_mode(mode, argv)
    # Standalone recorder is advisory; never print secrets, even on failure.
    if mode == '--record' and (policy := event_policy()):
        ledger, screen, repo = policy
        try:
            write_event(argv, screen, dict(os.environ, GATE_EVENT_LEDGER=ledger), repo)
        except EVENT_ERRORS:
            pass
