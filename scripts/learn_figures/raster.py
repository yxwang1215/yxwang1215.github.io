"""Rasterize SVGs to PNG via librsvg + cairo (ctypes) for visual checks. Usage: raster.py out_dir svg..."""
import ctypes, sys
from pathlib import Path
rsvg = ctypes.CDLL("librsvg-2.so.2"); cairo = ctypes.CDLL("libcairo.so.2"); gobj = ctypes.CDLL("libgobject-2.0.so.0")
rsvg.rsvg_handle_new_from_file.restype = ctypes.c_void_p
rsvg.rsvg_handle_new_from_file.argtypes = [ctypes.c_char_p, ctypes.c_void_p]
cairo.cairo_image_surface_create.restype = ctypes.c_void_p
cairo.cairo_create.restype = ctypes.c_void_p
cairo.cairo_create.argtypes = [ctypes.c_void_p]
cairo.cairo_surface_write_to_png.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
rsvg.rsvg_handle_render_cairo.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
cairo.cairo_destroy.argtypes = [ctypes.c_void_p]; cairo.cairo_surface_destroy.argtypes = [ctypes.c_void_p]
cairo.cairo_scale.argtypes = [ctypes.c_void_p, ctypes.c_double, ctypes.c_double]
import re
out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
for p in sys.argv[2:]:
    s = Path(p).read_text()
    w, h = map(int, re.search(r'viewBox="0 0 (\d+) (\d+)"', s).groups())
    hd = rsvg.rsvg_handle_new_from_file(str(p).encode(), None)
    surf = cairo.cairo_image_surface_create(0, w, h)
    cr = cairo.cairo_create(surf)
    rsvg.rsvg_handle_render_cairo(hd, cr)
    cairo.cairo_surface_write_to_png(surf, str(out / (Path(p).stem + ".png")).encode())
    cairo.cairo_destroy(cr); cairo.cairo_surface_destroy(surf)
print("ok", len(sys.argv) - 2)
