"""Check the OJ problem set: every reference solution passes, every starter fails.
Usage: python3 tests/oj_check.py"""
import sys, yaml
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'assets/oj'))
from harness import run
probs = yaml.safe_load((ROOT / '_data/interview/oj.yml').read_text())
ids = [p['id'] for p in probs]
assert len(ids) == len(set(ids)), 'duplicate ids'
bad = 0
for p in probs:
    for key in ['title', 'level', 'tag', 'desc', 'starter', 'solution', 'tests']:
        assert p.get(key), (p['id'], key)
    r = run(p['solution'], p['tests'])
    fails = [x for x in r['results'] if not x['ok']]
    if r.get('error') or fails or not r['results']:
        bad += 1; print('SOLUTION FAILS', p['id'], r.get('error'), fails)
    s = run(p['starter'], p['tests'])
    if not s.get('error') and all(x['ok'] for x in s['results']):
        bad += 1; print('STARTER PASSES', p['id'])
    print(f"{p['id']:16s} tests={len(r['results'])} solution_ok={not fails and not r.get('error')} starter_fails={sum(not x['ok'] for x in s['results'])}")
print(len(probs), 'problems,', 'FAILED' if bad else 'all good')
sys.exit(1 if bad else 0)
