"""One case in, one answer out, through the real Python twin: number, tick and first tag of every tagged item."""
import importlib.util
import os
import re
import sys

spec = importlib.util.spec_from_file_location('subject', os.environ['PROOF_ROOT'] + '/scripts/ac_phase.py')
subject = importlib.util.module_from_spec(spec)
sys.modules['subject'] = subject
spec.loader.exec_module(subject)
if sys.stdin.isatty():
    sys.exit('cases come on standard input; run `proof check`')
sys.stdin.reconfigure(encoding='utf-8', newline='\n')
sys.stdout.reconfigure(encoding='utf-8')
for case in sys.stdin.read().split('\n')[:-1]:
    text = case.replace('⏎', '\n').replace('⇥', '\t').replace('␍', '\r')
    items = [item for item in subject.checklist_lines(text) if item is not None]
    seen = []
    for number, item in enumerate(items, 1):
        tag = re.match(r'\s*\[([^\[\]]+)\]', item.text)
        if tag:
            seen.append(f'{number}{"x" if item.checked else "o"}{tag.group(1)}')
    print(' '.join(seen) or 'no box')
