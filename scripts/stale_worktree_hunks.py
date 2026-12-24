#!/usr/bin/env python3
"""Judge R1 and the bounded history walk with one observation per path and revision."""
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import os
import sys

from kitlib_run import run

CAP = 128 * 1024 * 1024
WORKERS = 6


class Unreadable(Exception):
    pass


def git(args, *, stdin=None, accepted=(0,)):
    result = run(['git', *args], deadline_s=12, stdin=stdin, max_output_bytes=CAP)
    if result.timed_out or result.truncated or result.rc not in accepted:
        raise Unreadable('unreadable landed history')
    return result.stdout, result.rc


def records(file, separator=b'\n'):
    with open(file, 'rb') as stream:
        data = stream.read(CAP + 1)
    if len(data) > CAP or (data and not data.endswith(separator)):
        raise Unreadable('incomplete or oversized hunk input')
    return data.split(separator)[:-1]


def save_facts(directory):
    fields = records(os.path.join(directory, 'facts.raw'), b'\x00')
    if len(fields) % 4:
        raise Unreadable('incomplete commit facts')
    for index in range(0, len(fields), 4):
        sha, date, subject, body = fields[index:index + 4]
        if not is_sha(sha) or not date.isdigit():
            raise Unreadable('invalid commit facts')
        bead = b''
        for line in body.split(b'\n'):
            key, _, value = line.lstrip().partition(b':')
            value = value.strip()
            if key in (b'Bead', b'bead') and value[:1] and value[0] in b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-':
                bead = value
                break
        with open(os.path.join(directory, 'facts.' + sha.decode()), 'wb') as stream:
            stream.write(b'\n'.join((date, subject, bead, b'')))


def parse_patch(lines):
    # hunk IDs index both sides: selecting two additions in the same hunk
    # must count its pre-image only once, even if several writers are walked.
    removed, by_new, chunks = [], {}, []
    reason = 'empty-diff'
    active = False
    for line in lines:
        if line.startswith(b'diff --git '):
            active = False
        elif line.startswith(b'Binary files '):
            reason = 'binary'
        elif line.startswith(b'@@ '):
            if reason != 'binary':
                reason = None
            _, left, right, _ = line.split(b' ', 3)
            old = int(left[1:].split(b',', 1)[0])
            new = int(right[1:].split(b',', 1)[0])
            chunks.append([])
            active = True
        elif active:
            lead = line[:1]
            if lead == b'-':
                chunks[-1].append((old, line[1:]))
                removed.append(line[1:])
                old += 1
            elif lead == b'+':
                by_new[new] = len(chunks) - 1
                new += 1
            elif lead == b' ':
                old += 1
                new += 1
            elif lead != b'\\':
                active = False
    return removed, by_new, chunks, reason


def ranges(numbers):
    spans = []
    start = end = None
    for number in sorted(numbers):
        if end is None:
            start = end = number
        elif number == end + 1:
            end = number
        else:
            spans.extend(('-L', f'{start},{end}'))
            start = end = number
    if end is not None:
        spans.extend(('-L', f'{start},{end}'))
    return spans if len(spans) <= 2048 else []


def is_sha(raw):
    return len(raw) == 40 and all(ch in b'0123456789abcdef' for ch in raw)


class History:
    def __init__(self, path, pool):
        self.path = path
        self.pool = pool
        self.parents = {}
        self.patches = {}
        self.blame = defaultdict(dict)

    def load_patches(self, writers):
        missing = sorted(set(writers) - self.patches.keys())
        if not missing:
            return
        query = b''.join(w + b'^\n' for w in missing)
        raw, _ = git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], stdin=query)
        answers = raw.splitlines()
        if len(answers) != len(missing):
            raise Unreadable('unreadable landed history')
        pairs = []
        for w, answer in zip(missing, answers):
            if answer == w + b'^ missing':
                # A root/shallow boundary and a missing object both look
                # missing to cat-file. Preserve the original revision probe
                # so a resolved but unreadable parent reaches the diff check.
                parent, rc = git(['rev-parse', '--verify', '--quiet', w.decode() + '^'], accepted=(0, 1, 128))
                if rc != 0:
                    self.parents[w] = None
                    self.patches[w] = ([], {}, [], 'root-commit')
                    continue
                parent = parent.rstrip(b'\n')
                kind = b'commit'
            else:
                parent, kind = answer.split(b' ', 1)
            if kind != b'commit' or not is_sha(parent):
                raise Unreadable('unreadable landed history')
            self.parents[w] = parent
            pairs.append(w + b' ' + parent + b'\n')
        if not pairs:
            return
        # A literal leaf has no other path available for rename/copy pairing.
        # Preserve Git's porcelain pathspec behavior for metacharacter names.
        if any(ch in self.path for ch in '*?[\\:'):
            for w in missing:
                if self.parents[w] is not None:
                    patch, _ = git(['diff', '-U0', '--no-color', '--no-ext-diff',
                                    self.parents[w].decode(), w.decode(), '--', self.path])
                    self.patches[w] = parse_patch(patch.split(b'\n'))
            return
        patch, _ = git(['diff-tree', '--stdin', '-r', '-p', '-U0', '--always',
                        '--textconv', '--no-color', '--no-ext-diff', '--', self.path], stdin=b''.join(pairs))
        writer = None
        lines = []
        for line in patch.split(b'\n'):
            if is_sha(line):
                if writer is not None:
                    self.patches[writer] = parse_patch(lines)
                writer, lines = line, []
            else:
                lines.append(line)
        if writer is not None:
            self.patches[writer] = parse_patch(lines)
        if any(w not in self.patches for w in missing):
            raise Unreadable('unreadable landed history')

    def preimage(self, writer, owned):
        _, by_new, chunks, reason = self.patches[writer]
        if reason is not None:
            return [], reason
        if any(number not in by_new for number in owned):
            return [], 'uncovered'
        indices = sorted({by_new[number] for number in owned})
        return [row for index in indices for row in chunks[index]], None

    def observe(self, request):
        parent, numbers = request
        try:
            raw, _ = git(['blame', '--incremental', *ranges(numbers), parent.decode(), '--', self.path])
        except Unreadable as exc:
            raise Unreadable('unreadable attribution') from exc
        result = {}
        for line in raw.split(b'\n'):
            if line[40:41] != b' ' or not is_sha(line[:40]):
                continue
            writer, orig, final, length = line.split()
            orig, final, length = int(orig), int(final), int(length)
            for offset in range(length):
                number = final + offset
                if number in numbers:
                    result[number] = (writer, orig + offset)
        if numbers - result.keys():
            raise Unreadable('unreadable attribution')
        return parent, result

    def load_blame(self, requests):
        needed = [(parent, want - self.blame[parent].keys()) for parent, want in requests.items()]
        for parent, result in self.pool.map(self.observe, (pair for pair in needed if pair[1])):
            self.blame[parent].update(result)


def restores(added, removed):
    return bool(removed) and not (Counter(line.rstrip(b' \t\r') for line in removed) - added)


def tree_blob(revision, path):
    """The blob oid of path in a tree, or None when the path is absent."""
    raw, _ = git(['ls-tree', '-z', revision, '--', path])
    want = path.encode()
    for entry in raw.split(b'\0'):
        if not entry:
            continue
        meta, sep, name = entry.partition(b'\t')
        if sep and name == want:
            fields = meta.split()
            if len(fields) >= 3 and fields[1] == b'blob':
                return fields[2]
    return None


def restored_blob(parent, path, blob):
    """True when blob was already a version of path in history before parent."""
    if not parent or not blob:
        return False
    raw, _ = git(['rev-list', '--objects', parent.decode(), '--', path])
    for line in raw.split(b'\n'):
        if line[:40] == blob and line[40:41] in (b'', b' '):
            return True
    return False


def contains(base, sha):
    try:
        return git(['merge-base', '--is-ancestor', sha.decode(), base], accepted=(0, 1))[1] == 0
    except Unreadable:
        # Like the shell gate, a failed ancestry query grants no exemption.
        return False


def judge(directory, joined, path, base, head, tree=''):
    added, sites, top = defaultdict(Counter), defaultdict(dict), defaultdict(lambda: defaultdict(set))
    for row in records(os.path.join(directory, 'fsites')):
        ln, sha, seq, deeper = row.split()
        first, unpaired = sites[seq].get(sha, (ln, False))
        sites[seq][sha] = (first, unpaired or deeper == b'0')
    for row in records(os.path.join(directory, 'added')):
        seq, line = row.split(b'\t', 1)
        if seq in sites:
            added[seq][line.rstrip(b' \t\r')] += 1
    for row in records(joined):
        _, sha, seq, orig = row.split()
        if sha in sites.get(seq, ()):
            top[seq][sha].add(int(orig))

    results = defaultdict(list)
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        history = History(path, pool)
        pending = {}
        chain = defaultdict(set)
        membership = {}
        history.load_patches(sha for writers in sites.values() for sha in writers)
        candidate_blob = tree_blob(tree, path) if tree else None
        for seq, writers in sites.items():
            if restores(added[seq], [line for sha in writers for line in history.patches[sha][0]]):
                results[seq].extend((b'R1', sha, writers[sha][0]) for sha in sorted(writers))
                continue
            # A hunk that adds no replacement is a pure deletion. It is a stale
            # revert when the staged blob restores a version of the path that
            # existed before the blamed writer; a replacement with a new value
            # is never a revert, and the pre-image restoration above stays on.
            if not added[seq]:
                stale = [sha for sha in sorted(writers)
                         if restored_blob(history.parents.get(sha), path, candidate_blob)]
                if stale:
                    results[seq].extend((b'R1', sha, writers[sha][0]) for sha in stale)
                    continue
            denied = []
            for sha, (line, unpaired) in sorted(writers.items()):
                if sha not in membership:
                    membership[sha] = bool(base) and (base == head or contains(base, sha))
                if unpaired and not membership[sha]:
                    denied.append((b'R2', sha, line))
            if len(denied) < len(writers):
                pending[seq] = top[seq]
                chain[seq].update(writers)
            results[seq].extend(denied)

        for depth in (1, 2, 3):
            if not pending:
                break
            history.load_patches(sha for writers in pending.values() for sha in writers)
            requests = defaultdict(set)
            staged = {}
            for seq, writers in pending.items():
                pre, parent_numbers = [], defaultdict(set)
                for sha, numbers in sorted(writers.items()):
                    old, stop = history.preimage(sha, numbers)
                    if stop:
                        results[seq].insert(0, (b'STOP', sha, stop.encode()))
                        if stop == 'root-commit':
                            continue
                        break
                    parent = history.parents[sha]
                    parent_numbers[parent].update(number for number, _ in old)
                    pre.extend(line for _, line in old)
                else:
                    staged[seq] = (pre, parent_numbers)
                    for parent, numbers in parent_numbers.items():
                        requests[parent].update(numbers)
            history.load_blame(requests)
            pending = {}
            for seq, (pre, parent_numbers) in staged.items():
                if depth > 1 and restores(added[seq], pre):
                    results[seq] = [r for r in results[seq] if r[0] == b'STOP']
                    results[seq].extend((b'R1', sha, sites[seq].get(sha, (b'',))[0]) for sha in sorted(chain[seq]))
                    continue
                following = defaultdict(set)
                for parent, numbers in parent_numbers.items():
                    for number in numbers:
                        sha, orig = history.blame[parent][number]
                        if sha not in chain[seq]:
                            following[sha].add(orig)
                if following:
                    chain[seq].update(following)
                    pending[seq] = following
    for seq in sorted(results):
        findings = results[seq]
        for kind, sha, detail in reversed([r for r in findings if r[0] == b'STOP']):
            sys.stdout.buffer.write(b' '.join((kind, sha, detail)) + b'\n')
        for kind, sha, detail in findings:
            if kind != b'STOP':
                sys.stdout.buffer.write(b' '.join((kind, sha, detail)) + b'\n')


if __name__ == '__main__':
    try:
        os.chdir(sys.argv[1])
        if len(sys.argv) == 4 and sys.argv[2] == '--facts':
            save_facts(sys.argv[3])
        else:
            judge(*sys.argv[2:])
    except (OSError, ValueError, Unreadable) as error:
        print(f'stale-worktree: {error}', file=sys.stderr)
        sys.exit(1)
