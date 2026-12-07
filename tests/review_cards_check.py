"""Validate the knowledge cards behind /interview/review/.

Checks every _data/interview/cards/<direction>.yml: required fields, unique ids, topic ids that exist
in the direction's handbook file, source keys that exist in sources.yml, OJ links that exist, and
answers whose fenced code blocks are closed. Run: python3 tests/review_cards_check.py
"""
from pathlib import Path
import sys

import yaml

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / '_data' / 'interview'
LEVELS = {'基础', '进阶', '深挖'}
REQUIRED = ('id', 'topic', 'level', 'tags', 'q', 'from', 'a', 'keys')


def main():
    meta = yaml.safe_load((DATA / 'meta.yml').read_text())
    sources = yaml.safe_load((DATA / 'cards' / 'sources.yml').read_text())
    oj_ids = {p['id'] for p in yaml.safe_load((DATA / 'oj.yml').read_text())}
    errors, total, by_dir, companies = [], 0, {}, {}

    for path in sorted((DATA / 'cards').glob('*.yml')):
        if path.stem == 'sources':
            continue
        if path.stem not in meta['order']:
            errors.append(f'{path.name}: not a direction in meta.yml order')
            continue
        topics = {t['id'] for t in yaml.safe_load((DATA / f'{path.stem}.yml').read_text())['topics']}
        cards = yaml.safe_load(path.read_text()) or []
        seen = set()
        for c in cards:
            where = f'{path.stem}/{c.get("id")}'
            for f in REQUIRED:
                if not c.get(f):
                    errors.append(f'{where}: missing {f}')
            if c.get('id') in seen:
                errors.append(f'{where}: duplicate id')
            seen.add(c.get('id'))
            if c.get('topic') not in topics:
                errors.append(f'{where}: unknown topic {c.get("topic")}')
            if c.get('level') not in LEVELS:
                errors.append(f'{where}: bad level {c.get("level")}')
            if c.get('ref') and c['ref'] not in sources:
                errors.append(f'{where}: unknown ref {c["ref"]}')
            for item in c.get('also') or []:
                if not (isinstance(item, list) and len(item) == 2 and item[1] in sources):
                    errors.append(f'{where}: bad also entry {item!r}')
            if c.get('oj') and c['oj'] not in oj_ids:
                errors.append(f'{where}: unknown OJ problem {c["oj"]}')
            if len(c.get('keys') or []) < 3:
                errors.append(f'{where}: fewer than 3 key points')
            if (c.get('a') or '').count('```') % 2:
                errors.append(f'{where}: unclosed code fence')
            label = str(c.get('from', '')).split('（')[0]
            companies[label] = companies.get(label, 0) + 1
        by_dir[path.stem] = len(cards)
        total += len(cards)

    if errors:
        print('\n'.join(errors))
        sys.exit(1)
    print(f'{total} cards OK:', ', '.join(f'{k} {v}' for k, v in by_dir.items()))
    print('sources by label:', ', '.join(f'{k} {v}' for k, v in sorted(companies.items(), key=lambda x: -x[1])))


if __name__ == '__main__':
    main()
