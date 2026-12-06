"""Check _learn/ tutorials against the handbook knowledge trees.

- node matches a top-level tree item; every second-level item under it has a section
- every section id appears as a {#id} heading in the body
- every included figure exists; topics exist in _data/interview/<dir>.yml
Prints a coverage table; exits 1 on any error.
"""
import re
import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
norm = lambda s: re.sub(r"[`\s*]", "", s).replace("（", "(").replace("）", ")")


def tree(d):
    p = ROOT / "_includes" / "interview-tree" / f"{d}.md"
    if not p.exists():
        return {}
    out, cur = {}, None
    for line in p.read_text(encoding="utf-8").splitlines():
        if line.startswith("- "):
            cur = norm(line[2:])
            out[cur] = []
        elif line.startswith("  - ") and cur is not None:
            out[cur].append(line[4:].strip())
    return out


def main():
    errs, rows = [], []
    covered = {}
    for f in sorted((ROOT / "_learn").glob("*/*.md")):
        txt = f.read_text(encoding="utf-8")
        _, fm, body = txt.split("---", 2)
        m = yaml.safe_load(fm)
        d = m["dir"]
        t = tree(d)
        data = yaml.safe_load((ROOT / "_data" / "interview" / f"{d}.yml").read_text(encoding="utf-8"))
        tids = {x["id"] for x in data["topics"]}
        for tid in m.get("topics", []):
            if tid not in tids:
                errs.append(f"{f.name}: unknown topic {tid}")
        for src in re.findall(r'learn-fig.html src="([^"]+)"', body):
            if not (ROOT / "images" / "learn" / f"{src}.svg").exists():
                errs.append(f"{f.name}: missing figure {src}")
        if m.get("cover") and not (ROOT / m["cover"].lstrip("/")).exists():
            errs.append(f"{f.name}: missing cover")
        ids = set(re.findall(r"\{#([\w-]+)\}", body))
        for s in m.get("sections", []):
            if s["id"] not in ids:
                errs.append(f"{f.name}: section id #{s['id']} not in body")
        if t:
            key = norm(m["node"])
            if key not in t:
                errs.append(f"{f.name}: node '{m['node']}' not in tree")
            else:
                want = {norm(x) for x in t[key]}
                have = {norm(s["t"]) for s in m.get("sections", [])}
                for x in want - have:
                    errs.append(f"{f.name}: tree item not covered: {x}")
                for x in have - want:
                    errs.append(f"{f.name}: section not in tree: {x}")
                covered.setdefault(d, set()).add(key)
        if re.search(r"\{\{(?! '/interview/learn/[\w/-]+' \| relative_url \}\})", body) or re.search(r"\{%(?! include learn-fig)", body):
            errs.append(f"{f.name}: stray liquid tag")
        rows.append((d, f.stem, len(re.sub(r"\s", "", body)), len(re.findall("learn-fig.html", body))))
    for d in sorted({r[0] for r in rows}):
        t = tree(d)
        miss = [k for k in t if k not in covered.get(d, set())]
        print(f"{d}: {sum(1 for r in rows if r[0] == d)} 篇；树一级节点 {len(t)}，未覆盖 {len(miss)}{'：' + '、'.join(miss) if miss else ''}")
    for r in rows:
        print(f"  {r[0]}/{r[1]}: {r[2]} 字符, {r[3]} 图")
    for e in errs:
        print("ERROR", e)
    sys.exit(1 if errs else 0)


if __name__ == "__main__":
    main()
