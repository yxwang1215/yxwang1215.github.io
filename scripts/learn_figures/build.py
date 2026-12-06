"""Render every tutorial figure to images/learn/<dir>/<name>.svg.

    python3 scripts/learn_figures/build.py            # all directions
    python3 scripts/learn_figures/build.py posttrain  # one direction

Each figs_<dir>.py exposes FIGS: dict[name -> zero-arg function returning a Fig].
"""
import importlib
import sys
import xml.dom.minidom
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))

DIRS = ["foundations", "pretrain", "posttrain", "infra", "inference",
        "multimodal", "agent", "coding", "strategy"]


def main(argv):
    want = argv or DIRS
    total = 0
    for d in want:
        try:
            mod = importlib.import_module(f"figs_{d}")
        except ModuleNotFoundError:
            print(f"skip {d}: no figs_{d}.py")
            continue
        for name, fn in mod.FIGS.items():
            fig = fn()
            out = ROOT / "images" / "learn" / d / f"{name}.svg"
            fig.save(out)
            for wmsg in fig.warnings:
                print(f"  WARN {d}/{name}: {wmsg}")
            xml.dom.minidom.parseString(out.read_bytes())  # well-formed check
            total += 1
        print(f"{d}: {len(mod.FIGS)} figures")
    print(f"total {total}")


if __name__ == "__main__":
    main(sys.argv[1:])
