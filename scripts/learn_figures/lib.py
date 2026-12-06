"""Tiny SVG toolkit for the handbook tutorials (/interview/learn/).

Every figure is a function that draws on a Fig and returns it; build.py
collects them and writes images/learn/<dir>/<name>.svg. Keep the palette
in step with assets/css/interview.css.
"""
from __future__ import annotations

import math
from html import escape
from pathlib import Path

INK = "#20232b"
MUTED = "#6e7380"
LINE = "#d5d8e0"
SOFT = "#f6f7f9"
ACCENT = "#6657c8"
ACCENT_SOFT = "#eeecff"
PINK = "#e84a70"
PINK_SOFT = "#fde8ee"
GREEN = "#23835a"
GREEN_SOFT = "#e3f4ec"
AMBER = "#c27a12"
AMBER_SOFT = "#fdf1dc"
BLUE = "#2f6db5"
BLUE_SOFT = "#e5eefa"
GRAY_SOFT = "#eceef2"
WHITE = "#ffffff"

# (stroke, fill) pairs used by box(kind=...)
KINDS = {
    "accent": (ACCENT, ACCENT_SOFT),
    "pink": (PINK, PINK_SOFT),
    "green": (GREEN, GREEN_SOFT),
    "amber": (AMBER, AMBER_SOFT),
    "blue": (BLUE, BLUE_SOFT),
    "gray": ("#9aa0ac", GRAY_SOFT),
    "plain": (LINE, WHITE),
    "ink": (INK, INK),
}

FONT = "'PingFang SC','Hiragino Sans GB','Microsoft YaHei','Noto Sans CJK SC',system-ui,sans-serif"
MONO = "'SFMono-Regular',Menlo,Consolas,monospace"


def _f(v: float) -> str:
    return f"{v:.1f}".rstrip("0").rstrip(".")


class Fig:
    def __init__(self, w: int, h: int, title: str, desc: str = ""):
        self.w, self.h = w, h
        self.title, self.desc = title, desc or title
        self.els: list[str] = []
        self._markers: set[str] = set()
        self.warnings: list[str] = []

    @staticmethod
    def est_width(s: str, size: float, mono: bool = False) -> float:
        """Rough rendered width: CJK/fullwidth = 1em, other = 0.56em (0.6em mono)."""
        w = 0.0
        for c in s:
            o = ord(c)
            w += size * (1.0 if (o >= 0x2E80 or 0xFF00 <= o <= 0xFFEF) else (0.6 if mono else 0.56))
        return w

    def _check_text(self, x, y, s, size, anchor, mono):
        for ln in str(s).split("\n"):
            w = self.est_width(ln, size, mono)
            x0 = x - (w / 2 if anchor == "middle" else (w if anchor == "end" else 0))
            if x0 < 2 or x0 + w > self.w - 2 or y > self.h - 2 or y < size * 0.7:
                self.warnings.append(f"text out of canvas: {ln!r} x0={x0:.0f} x1={x0 + w:.0f} y={y:.0f}")

    # ---------- raw ----------
    def raw(self, s: str) -> "Fig":
        self.els.append(s)
        return self

    # ---------- text ----------
    def text(self, x, y, s, size=15, color=INK, anchor="middle", weight=400,
             mono=False, italic=False, opacity=None) -> "Fig":
        fam = MONO if mono else FONT
        self._check_text(x, y, s, size, anchor, mono)
        extra = ' font-style="italic"' if italic else ""
        if opacity is not None:
            extra += f' opacity="{opacity}"'
        lines = str(s).split("\n")
        if len(lines) == 1:
            self.els.append(
                f'<text x="{_f(x)}" y="{_f(y)}" font-size="{size}" fill="{color}" '
                f'text-anchor="{anchor}" font-weight="{weight}" font-family="{fam}"{extra}>{escape(s)}</text>')
        else:
            lh = size * 1.3
            y0 = y - lh * (len(lines) - 1) / 2
            spans = "".join(
                f'<tspan x="{_f(x)}" y="{_f(y0 + i * lh)}">{escape(t)}</tspan>' for i, t in enumerate(lines))
            self.els.append(
                f'<text font-size="{size}" fill="{color}" text-anchor="{anchor}" '
                f'font-weight="{weight}" font-family="{fam}"{extra}>{spans}</text>')
        return self

    def heading(self, s, sub=None) -> "Fig":
        self.text(28, 38, s, size=19, weight=700, anchor="start")
        if sub:
            self.text(28, 62, sub, size=13.5, color=MUTED, anchor="start")
        return self

    # ---------- shapes ----------
    def rect(self, x, y, w, h, fill=WHITE, stroke=LINE, rx=10, sw=1.5, dash=None, opacity=None) -> "Fig":
        d = f' stroke-dasharray="{dash}"' if dash else ""
        o = f' opacity="{opacity}"' if opacity is not None else ""
        self.els.append(
            f'<rect x="{_f(x)}" y="{_f(y)}" width="{_f(w)}" height="{_f(h)}" rx="{rx}" '
            f'fill="{fill}" stroke="{stroke}" stroke-width="{sw}"{d}{o}/>')
        return self

    def box(self, x, y, w, h, label="", kind="plain", sub=None, size=15, weight=600,
            rx=10, dash=None, mono=False, color=None) -> "Fig":
        stroke, fill = KINDS[kind]
        self.rect(x, y, w, h, fill=fill, stroke=stroke, rx=rx, dash=dash)
        for t, sz in ((label, size), (sub, size * 0.78)):
            if t:
                for ln in str(t).split("\n"):
                    if self.est_width(ln, sz, mono and t is label) > w - 4:
                        self.warnings.append(f"label wider than box: {ln!r} ({self.est_width(ln, sz):.0f} > {w:.0f})")
        tc = color or (WHITE if kind == "ink" else INK)
        if label and sub:
            self.text(x + w / 2, y + h / 2 - 3, label, size=size, weight=weight, color=tc, mono=mono)
            self.text(x + w / 2, y + h / 2 + size * 0.95, sub, size=size * 0.78, color=MUTED if kind != "ink" else "#c9cbd3")
        elif label:
            self.text(x + w / 2, y + h / 2 + size * 0.35, label, size=size, weight=weight, color=tc, mono=mono)
        return self

    def circle(self, cx, cy, r, fill=ACCENT_SOFT, stroke=ACCENT, sw=1.5, label=None, size=14, color=INK) -> "Fig":
        self.els.append(f'<circle cx="{_f(cx)}" cy="{_f(cy)}" r="{_f(r)}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"/>')
        if label is not None:
            self.text(cx, cy + size * 0.35, label, size=size, color=color, weight=600)
        return self

    def line(self, x1, y1, x2, y2, color=MUTED, sw=1.5, dash=None) -> "Fig":
        d = f' stroke-dasharray="{dash}"' if dash else ""
        self.els.append(f'<line x1="{_f(x1)}" y1="{_f(y1)}" x2="{_f(x2)}" y2="{_f(y2)}" stroke="{color}" stroke-width="{sw}"{d}/>')
        return self

    def _marker(self, color) -> str:
        mid = "m" + color.lstrip("#")
        self._markers.add(color)
        return mid

    def arrow(self, x1, y1, x2, y2, color=MUTED, sw=1.6, dash=None, label=None, lsize=12.5,
              loff=(0, -7), both=False) -> "Fig":
        mid = self._marker(color)
        d = f' stroke-dasharray="{dash}"' if dash else ""
        start = f' marker-start="url(#{mid}r)"' if both else ""
        self.els.append(
            f'<line x1="{_f(x1)}" y1="{_f(y1)}" x2="{_f(x2)}" y2="{_f(y2)}" stroke="{color}" '
            f'stroke-width="{sw}"{d} marker-end="url(#{mid})"{start}/>')
        if label:
            self.text((x1 + x2) / 2 + loff[0], (y1 + y2) / 2 + loff[1], label, size=lsize, color=color if color != MUTED else MUTED)
        return self

    def path_arrow(self, pts, color=MUTED, sw=1.6, dash=None, label=None, lpos=None, curved=False) -> "Fig":
        mid = self._marker(color)
        d = f' stroke-dasharray="{dash}"' if dash else ""
        if curved and len(pts) == 3:
            (ax, ay), (cx, cy), (bx, by) = pts
            pd = f"M{_f(ax)},{_f(ay)} Q{_f(cx)},{_f(cy)} {_f(bx)},{_f(by)}"
        else:
            pd = "M" + " L".join(f"{_f(x)},{_f(y)}" for x, y in pts)
        self.els.append(f'<path d="{pd}" fill="none" stroke="{color}" stroke-width="{sw}"{d} marker-end="url(#{mid})"/>')
        if label and lpos:
            self.text(lpos[0], lpos[1], label, size=12.5, color=color)
        return self

    def poly(self, pts, color=ACCENT, sw=2.2, fill="none", dash=None, opacity=None) -> "Fig":
        d = f' stroke-dasharray="{dash}"' if dash else ""
        o = f' opacity="{opacity}"' if opacity is not None else ""
        ps = " ".join(f"{_f(x)},{_f(y)}" for x, y in pts)
        tag = "polygon" if fill != "none" else "polyline"
        self.els.append(f'<{tag} points="{ps}" fill="{fill}" stroke="{color}" stroke-width="{sw}" '
                        f'stroke-linejoin="round" stroke-linecap="round"{d}{o}/>')
        return self

    def brace(self, x1, x2, y, label=None, color=MUTED, up=False, size=12.5) -> "Fig":
        """Horizontal bracket from x1 to x2 at height y."""
        t = -8 if up else 8
        self.els.append(
            f'<path d="M{_f(x1)},{_f(y)} L{_f(x1)},{_f(y + t)} L{_f(x2)},{_f(y + t)} L{_f(x2)},{_f(y)}" '
            f'fill="none" stroke="{color}" stroke-width="1.4"/>')
        if label:
            self.text((x1 + x2) / 2, y + t + (-6 if up else 17), label, size=size, color=color)
        return self

    def vbrace(self, x, y1, y2, label=None, color=MUTED, left=False, size=12.5) -> "Fig":
        t = -8 if left else 8
        self.els.append(
            f'<path d="M{_f(x)},{_f(y1)} L{_f(x + t)},{_f(y1)} L{_f(x + t)},{_f(y2)} L{_f(x)},{_f(y2)}" '
            f'fill="none" stroke="{color}" stroke-width="1.4"/>')
        if label:
            self.text(x + t + (-6 if left else 6), (y1 + y2) / 2 + 4, label, size=size, color=color,
                      anchor="end" if left else "start")
        return self

    # ---------- composites ----------
    def grid(self, x, y, rows, cols, cell, color_fn, gap=2, labels=None) -> "Fig":
        """color_fn(i, j) -> fill or None (skip). labels(i, j) -> str or None."""
        for i in range(rows):
            for j in range(cols):
                c = color_fn(i, j)
                if c is None:
                    continue
                self.rect(x + j * (cell + gap), y + i * (cell + gap), cell, cell, fill=c, stroke="none", rx=3, sw=0)
                if labels:
                    s = labels(i, j)
                    if s:
                        self.text(x + j * (cell + gap) + cell / 2, y + i * (cell + gap) + cell / 2 + 4.5, s, size=11.5, color=INK)
        return self

    def tokens(self, x, y, words, w=52, h=30, gap=6, kind="plain", size=13, kinds=None) -> "Fig":
        for i, s in enumerate(words):
            k = kinds[i] if kinds else kind
            self.box(x + i * (w + gap), y, w, h, s, kind=k, size=size, weight=500, rx=7)
        return self

    def axes(self, x, y, w, h, xlabel="", ylabel="", xticks=None, yticks=None) -> "Fig":
        """Origin at (x, y+h)."""
        self.arrow(x, y + h, x + w + 10, y + h, color=MUTED, sw=1.3)
        self.arrow(x, y + h, x, y - 10, color=MUTED, sw=1.3)
        if xlabel:
            self.text(x + w, y + h + 34, xlabel, size=12.5, color=MUTED, anchor="end")
        if ylabel:
            self.text(x - 8, y - 18, ylabel, size=12.5, color=MUTED, anchor="start")
        for px, s in (xticks or []):
            self.line(px, y + h, px, y + h + 5, color=MUTED, sw=1.2)
            self.text(px, y + h + 19, s, size=11.5, color=MUTED)
        for py, s in (yticks or []):
            self.line(x - 5, py, x, py, color=MUTED, sw=1.2)
            self.text(x - 9, py + 4, s, size=11.5, color=MUTED, anchor="end")
        return self

    def curve(self, fn, x0, x1, X, Y, W, H, xr, yr, color=ACCENT, sw=2.4, n=120, dash=None, label=None, lat=None) -> "Fig":
        """Plot fn over [x0,x1] into plot box (X,Y,W,H) with data ranges xr, yr."""
        pts = []
        for k in range(n + 1):
            t = x0 + (x1 - x0) * k / n
            v = fn(t)
            if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
                continue
            px = X + (t - xr[0]) / (xr[1] - xr[0]) * W
            py = Y + H - (v - yr[0]) / (yr[1] - yr[0]) * H
            py = max(Y - 4, min(Y + H, py))
            pts.append((px, py))
        self.poly(pts, color=color, sw=sw, dash=dash)
        if label and lat is not None:
            v = fn(lat)
            px = X + (lat - xr[0]) / (xr[1] - xr[0]) * W
            py = Y + H - (v - yr[0]) / (yr[1] - yr[0]) * H
            self.text(px + 6, py - 8, label, size=12.5, color=color, anchor="start", weight=600)
        return self

    def bars(self, x, y, w, h, values, labels=None, colors=None, vmax=None, gap=0.35, fmt=None, lsize=12) -> "Fig":
        vmax = vmax or max(values)
        n = len(values)
        bw = w / (n + (n + 1) * gap)
        for i, v in enumerate(values):
            bx = x + gap * bw + i * bw * (1 + gap)
            bh = h * v / vmax
            c = colors[i] if colors else ACCENT
            self.rect(bx, y + h - bh, bw, bh, fill=c, stroke="none", rx=4, sw=0)
            if fmt:
                self.text(bx + bw / 2, y + h - bh - 6, fmt(v), size=11.5, color=INK, weight=600)
            if labels:
                self.text(bx + bw / 2, y + h + 18, labels[i], size=lsize, color=MUTED)
        return self

    def legend(self, x, y, items, size=12.5, gap=22) -> "Fig":
        """items: [(color, label)] laid out vertically."""
        for i, (c, s) in enumerate(items):
            self.rect(x, y + i * gap - 9, 14, 10, fill=c, stroke="none", rx=2, sw=0)
            self.text(x + 21, y + i * gap, s, size=size, color=INK, anchor="start")
        return self

    def note(self, x, y, w, h, s, kind="amber", size=13) -> "Fig":
        stroke, fill = KINDS[kind]
        self.rect(x, y, w, h, fill=fill, stroke=stroke, rx=8, sw=1.2, dash="4 3")
        self.text(x + w / 2, y + h / 2 + size * 0.35, s, size=size, color=INK)
        return self

    # ---------- output ----------
    def svg(self) -> str:
        defs = []
        for c in sorted(self._markers):
            mid = "m" + c.lstrip("#")
            defs.append(
                f'<marker id="{mid}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
                f'<path d="M0,0 L10,5 L0,10 z" fill="{c}"/></marker>'
                f'<marker id="{mid}r" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">'
                f'<path d="M0,0 L10,5 L0,10 z" fill="{c}"/></marker>')
        head = (
            f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}" '
            f'role="img" aria-labelledby="t d" font-family="{FONT}">'
            f'<title id="t">{escape(self.title)}</title><desc id="d">{escape(self.desc)}</desc>'
            f'<defs>{"".join(defs)}</defs>'
            f'<rect width="{self.w}" height="{self.h}" rx="18" fill="{WHITE}"/>')
        return head + "".join(self.els) + "</svg>\n"

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(self.svg(), encoding="utf-8")
