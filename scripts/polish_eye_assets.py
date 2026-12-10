#!/usr/bin/env python3
"""
Original-Style Surgical Eye & Soft Painterly Mouth Polish Pipeline for StarCat Live2D Studio.

Preserves 100% of StarCat's original soft painterly anime illustration aesthetic
(no harsh flat vector sticker look!) while eliminating all ghosting, jaggedness,
and dark-alpha halos:
  1. Eyes: Surgically restores from the original painterly HEAD eye textures —
     removes ONLY the baked iris dark-rim, duplicate double-eyelid crease,
     iris color bleed on lower lashes, and black-blur alpha halos, then cleanly
     upscales to 4x with soft painterly feathering.
  2. Mouth: Upgrades closed/open mouth layers to 4x soft painterly anime textures
     for Option B (gentle cat-mouth closed smile) and smooth talking/vowels.
"""

import io
import json
import math
import os
import subprocess
from PIL import Image, ImageDraw, ImageFilter

PROJ_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODEL_DIR = os.path.join(PROJ_DIR, 'public', 'model')
PARTS_DIR = os.path.join(MODEL_DIR, 'parts')
RIG_PATH = os.path.join(MODEL_DIR, 'rig.json')

MID_X = 416.0
OUT_SCALE = 4
SUPER = 4


def smoothstep(e0, e1, x):
    if e0 == e1:
        return 1.0 if x >= e1 else 0.0
    t = max(0.0, min(1.0, (x - e0) / (e1 - e0)))
    return t * t * (3.0 - 2.0 * t)


def cubic_bezier(p0, p1, p2, p3, steps=80):
    pts = []
    for i in range(steps + 1):
        t = i / steps
        s = 1.0 - t
        pts.append((
            s**3 * p0[0] + 3 * s**2 * t * p1[0] + 3 * s * t**2 * p2[0] + t**3 * p3[0],
            s**3 * p0[1] + 3 * s**2 * t * p1[1] + 3 * s * t**2 * p2[1] + t**3 * p3[1],
        ))
    return pts


def ribbon_polygon(center_pts, half_widths):
    n = len(center_pts)
    L, R = [], []
    for i in range(n):
        if i == 0:
            dx, dy = center_pts[1][0] - center_pts[0][0], center_pts[1][1] - center_pts[0][1]
        elif i == n - 1:
            dx, dy = center_pts[-1][0] - center_pts[-2][0], center_pts[-1][1] - center_pts[-2][1]
        else:
            dx, dy = center_pts[i + 1][0] - center_pts[i - 1][0], center_pts[i + 1][1] - center_pts[i - 1][1]
        ln = math.hypot(dx, dy) or 1.0
        nx, ny = -dy / ln, dx / ln
        hw = half_widths[i]
        L.append((center_pts[i][0] + nx * hw, center_pts[i][1] + ny * hw))
        R.append((center_pts[i][0] - nx * hw, center_pts[i][1] - ny * hw))
    return L + list(reversed(R))


def mirror_pts(pts):
    return [(2.0 * MID_X - x, y) for (x, y) in pts]


def to_local(pts, bounds, scale):
    bx, by = bounds['x'], bounds['y']
    return [((x - bx) * scale, (y - by) * scale) for (x, y) in pts]


def load_orig_part(pid, orig_rig_pm):
    """Load the original 1x painterly part from git HEAD (base commit)."""
    data = subprocess.check_output(
        ['git', 'show', f'HEAD:public/model/parts/{pid}.png'],
        cwd=PROJ_DIR,
    )
    im = Image.open(io.BytesIO(data)).convert('RGBA')
    return im, orig_rig_pm[pid]['bounds']


def upscale_clean_rgba(src_im, src_bounds, dst_bounds, fallback_rgb, alpha_blur=0.65):
    """
    Re-project an original 1x painterly RGBA part onto dst_bounds at 4x resolution
    WITHOUT any black-edge bleeding:
      - Flood-fills low-alpha RGB with nearest opaque pixel / fallback_rgb before LANCZOS.
      - Upscales Alpha cleanly and applies gentle painterly smoothing.
    """
    sw, sh = src_im.size
    spx = src_im.load()

    # Build halo-free RGB image at 1x by bleeding valid colors outward
    rgb_1x = Image.new('RGB', (sw, sh), fallback_rgb)
    rpx = rgb_1x.load()
    valid = [[False] * sw for _ in range(sh)]
    for y in range(sh):
        for x in range(sw):
            r, g, b, a = spx[x, y]
            if a >= 90:
                rpx[x, y] = (r, g, b)
                valid[y][x] = True

    # 4-pass morphological color dilation so semi-transparent edges inherit authentic ink color
    for _ in range(4):
        next_valid = [row[:] for row in valid]
        updates = []
        for y in range(sh):
            for x in range(sw):
                if valid[y][x]:
                    continue
                rs = gs = bs = cnt = 0
                for dy in (-1, 0, 1):
                    ny = y + dy
                    if 0 <= ny < sh:
                        for dx in (-1, 0, 1):
                            nx = x + dx
                            if 0 <= nx < sw and valid[ny][nx]:
                                cr, cg, cb = rpx[nx, ny]
                                rs += cr
                                gs += cg
                                bs += cb
                                cnt += 1
                if cnt:
                    updates.append((x, y, (rs // cnt, gs // cnt, bs // cnt)))
                    next_valid[y][x] = True
        for x, y, col in updates:
            rpx[x, y] = col
        valid = next_valid

    # Place onto dst_bounds at 1x first (handling any 1-2px mirror-bound shift)
    dw, dh = dst_bounds['w'], dst_bounds['h']
    dx0 = src_bounds['x'] - dst_bounds['x']
    dy0 = src_bounds['y'] - dst_bounds['y']

    rgb_dst_1x = Image.new('RGB', (dw, dh), fallback_rgb)
    rgb_dst_1x.paste(rgb_1x, (dx0, dy0))
    alpha_dst_1x = Image.new('L', (dw, dh), 0)
    alpha_dst_1x.paste(src_im.split()[3], (dx0, dy0))

    out_w, out_h = dw * OUT_SCALE, dh * OUT_SCALE
    rgb_4x = rgb_dst_1x.resize((out_w, out_h), Image.Resampling.BICUBIC)
    alpha_4x = alpha_dst_1x.resize((out_w, out_h), Image.Resampling.BICUBIC)
    if alpha_blur > 0:
        alpha_4x = alpha_4x.filter(ImageFilter.GaussianBlur(radius=alpha_blur))

    out = rgb_4x.convert('RGBA')
    out.putalpha(alpha_4x)
    return out


def refine_upper_lashes(side, dst_bounds, orig_rig_pm):
    """
    Start from the ORIGINAL painterly HEAD eye_R/L_lashes_upper.png and surgically
    erase ONLY:
      1. The duplicate double-eyelid crease floating above the lash arch.
      2. The baked dark iris outer-ring pillars & purple sclera smudge below the lash arch.
    Keeps 100% of the authentic warm painterly lash brushwork and soft anime feathering!
    """
    src_im, src_b = load_orig_part(f'eye_{side}_lashes_upper', orig_rig_pm)
    out = upscale_clean_rgba(src_im, src_b, dst_bounds, fallback_rgb=(82, 40, 48), alpha_blur=0.75)

    w, h = out.size
    px = out.load()
    bx, by = dst_bounds['x'], dst_bounds['y']

    for py in range(h):
        cy = by + (py + 0.5) / OUT_SCALE
        for px_i in range(w):
            cx_raw = bx + (px_i + 0.5) / OUT_SCALE
            # Work in canonical Right-eye coordinates (mirror Left eye across x=416.0)
            cx = cx_raw if side == 'R' else (2.0 * MID_X - cx_raw)
            r, g, b, a = px[px_i, py]
            if a == 0:
                continue

            keep = 1.0

            # 1. Surgically erase ONLY the duplicate crease floating above the lash arch
            #    (x > 371.0, above the smooth curve between crease y~223 and lash top y~226)
            if cx > 370.0:
                t_c = max(0.0, min(1.0, (cx - 371.0) / 26.0))
                # Crease sits around y=222.5..225.5; lash top sits around y=226.2..229.5
                top_cut = 225.4 + 3.2 * (t_c ** 1.8)
                keep *= smoothstep(top_cut - 0.85, top_cut + 0.65, cy)
            # Clean tiny stray 1px vertical bang/crease stub sticking up above y=224.0
            if cy < 224.4:
                keep *= smoothstep(223.4, 224.6, cy)

            # 2. Surgically erase ONLY the baked iris dark-ring & sclera smudge hanging
            #    below the inner lash arch (between outer corner x=366.8 and inner taper x=394.5)
            #    Outer cat-eye lash corner (cx <= 366.8) and inner tip (cx >= 394.5) stay untouched!
            if 365.5 < cx < 396.5:
                # Smooth arch following the authentic inner edge of the upper lash band
                # Peaks around (383, 230.2), curves down smoothly to (366.5, 234.8) & (395.5, 233.6)
                u_arch = (cx - 382.5) / 14.5
                bot_cut = 230.3 + 4.0 * (u_arch * u_arch)
                # Blend horizontally so outer corner (cx < 367.5) keeps its original painterly shape
                in_zone = smoothstep(366.2, 368.5, cx) * smoothstep(396.2, 393.8, cx)
                below_cut = smoothstep(bot_cut + 0.85, bot_cut - 0.75, cy)
                keep *= (1.0 - in_zone) + in_zone * below_cut

            # 3. Clean faint lavender sclera smudge below outer wing (cx in 364..372, cy > 234.5)
            if 363.5 < cx < 374.0 and cy > 232.0:
                # Pale lilac pixels have high blue & low alpha compared to warm dark espresso lashes
                if b > r + 4 and a < 170:
                    keep *= 0.0

            # Warm slightly if any residual purple tint sneaks into edge pixels
            if b > r + 2:
                b = min(b, int(r * 0.92 + 4))

            new_a = int(round(a * keep))
            px[px_i, py] = (r, g, b, new_a)

    # Very subtle final alpha feather so cleaned inner boundary blends seamlessly like paint
    a_sm = out.split()[3].filter(ImageFilter.GaussianBlur(radius=0.55))
    out.putalpha(a_sm)
    return out


def refine_closed_eye(side, dst_bounds, orig_rig_pm):
    """
    Start from the ORIGINAL painterly HEAD eye_R/L_closed.png and erase ONLY the
    duplicate crease floating above eye_R_closed + tiny stray corner dust.
    """
    src_im, src_b = load_orig_part(f'eye_{side}_closed', orig_rig_pm)
    out = upscale_clean_rgba(src_im, src_b, dst_bounds, fallback_rgb=(92, 50, 50), alpha_blur=0.70)

    w, h = out.size
    px = out.load()
    bx, by = dst_bounds['x'], dst_bounds['y']

    for py in range(h):
        cy = by + (py + 0.5) / OUT_SCALE
        for px_i in range(w):
            cx_raw = bx + (px_i + 0.5) / OUT_SCALE
            cx = cx_raw if side == 'R' else (2.0 * MID_X - cx_raw)
            r, g, b, a = px[px_i, py]
            if a == 0:
                continue

            keep = 1.0
            # Erase duplicate crease floating at y=231..234.5 for cx > 373.5
            if cx > 372.5:
                t_c = max(0.0, min(1.0, (cx - 373.5) / 24.0))
                top_cut = 234.4 + 2.2 * (t_c ** 1.7)
                keep *= smoothstep(top_cut - 0.8, top_cut + 0.6, cy)
            # Clean tiny stray 1px speck floating above the outer closed-eye lash
            if cx < 367.0 and cy < 235.8:
                keep *= smoothstep(234.8, 236.0, cy)
            # Clean tiny stray 1px corner dust at very bottom-outer corner (cx < 365, cy > 243.4)
            if cx < 366.0 and cy > 242.8:
                keep *= smoothstep(244.0, 242.8, cy)

            px[px_i, py] = (r, g, b, int(round(a * keep)))

    a_sm = out.split()[3].filter(ImageFilter.GaussianBlur(radius=0.5))
    out.putalpha(a_sm)
    return out


def refine_crease(side, dst_bounds, orig_rig_pm):
    """Preserve the ORIGINAL ultra-soft painterly eyelid crease at 4x with zero halo."""
    src_im, src_b = load_orig_part(f'eye_{side}_crease', orig_rig_pm)
    out = upscale_clean_rgba(src_im, src_b, dst_bounds, fallback_rgb=(172, 130, 124), alpha_blur=0.85)
    # Keep soft warm rose-taupe RGB consistent so no dark fringe appears at edges
    w, h = out.size
    px = out.load()
    for py in range(h):
        for px_i in range(w):
            r, g, b, a = px[px_i, py]
            # Softly blend original hue with warm rose-taupe for airy anime crease feel
            nr = int(round(r * 0.55 + 162 * 0.45))
            ng = int(round(g * 0.55 + 118 * 0.45))
            nb = int(round(b * 0.55 + 114 * 0.45))
            px[px_i, py] = (nr, ng, nb, int(round(a * 0.82)))
    return out


def refine_lower_lashes(side, dst_bounds, orig_rig_pm):
    """
    Soft painterly lower lash matching master_front.png's whisper-delicate lower
    eyelid shadow & subtle lash hints — ZERO pink/gold iris pixel bleed and NOT a hard dark line!
    """
    # Build ultra-soft painterly lower lash arc right along y~245.5..246.5 matching master_front.png
    center = cubic_bezier((371.0, 244.2), (376.5, 246.1), (388.5, 246.2), (394.0, 244.6), 72)
    n = len(center)
    hws = [0.12 + 0.36 * (math.sin(i / (n - 1) * math.pi) ** 0.9) for i in range(n)]
    main_arc = ribbon_polygon(center, hws)

    # Three whisper-soft painterly lower lash hints (just like master_front.png)
    ticks = []
    for (tx, ty, dx, dy) in [
        (373.4, 245.4, -0.7, 1.3),
        (376.8, 246.0, -0.3, 1.4),
        (381.0, 246.3, 0.0, 1.1),
    ]:
        tpts = cubic_bezier((tx, ty), (tx + dx * 0.4, ty + dy * 0.4), (tx + dx * 0.8, ty + dy * 0.8), (tx + dx, ty + dy), 16)
        ticks.append(ribbon_polygon(tpts, [0.30 * (1.0 - i / 16) for i in range(17)]))

    polys = [main_arc] + ticks
    if side == 'L':
        polys = [mirror_pts(p) for p in polys]

    out_w, out_h = dst_bounds['w'] * OUT_SCALE, dst_bounds['h'] * OUT_SCALE
    hi_sc = OUT_SCALE * SUPER
    alpha_hi = Image.new('L', (dst_bounds['w'] * hi_sc, dst_bounds['h'] * hi_sc), 0)
    d = ImageDraw.Draw(alpha_hi)
    d.polygon(to_local(polys[0], dst_bounds, hi_sc), fill=115)
    for tp in polys[1:]:
        d.polygon(to_local(tp, dst_bounds, hi_sc), fill=95)

    alpha_4x = alpha_hi.resize((out_w, out_h), Image.Resampling.LANCZOS)
    alpha_4x = alpha_4x.filter(ImageFilter.GaussianBlur(radius=1.15))

    out = Image.new('RGBA', (out_w, out_h), (124, 82, 88, 0))
    out.putalpha(alpha_4x)
    return out


def refine_sclera(side, dst_bounds):
    """
    Soft painterly almond sclera matching master_front.png:
      - Warm pearl white with soft cool-lavender upper-eyelid shadow & gentle corner shading.
      - Softly feathered alpha edge so it blends organically into skin/lashes (never a stark white cutout!).
      - Full clean RGB across transparent pixels -> ZERO dark halo!
    """
    # Exact almond matching original lash arch & lower lid
    upper = cubic_bezier((363.2, 234.8), (369.5, 229.0), (389.0, 228.8), (396.8, 236.2), 96)
    lower = cubic_bezier((396.8, 236.2), (391.0, 245.4), (371.0, 245.3), (363.2, 234.8), 96)
    poly = upper + lower[1:]
    if side == 'L':
        poly = mirror_pts(poly)

    out_w, out_h = dst_bounds['w'] * OUT_SCALE, dst_bounds['h'] * OUT_SCALE
    hi_sc = OUT_SCALE * SUPER
    alpha_hi = Image.new('L', (dst_bounds['w'] * hi_sc, dst_bounds['h'] * hi_sc), 0)
    ImageDraw.Draw(alpha_hi).polygon(to_local(poly, dst_bounds, hi_sc), fill=255)
    alpha_4x = alpha_hi.resize((out_w, out_h), Image.Resampling.LANCZOS)
    # Soft painterly edge feather (1.4px at 4x = 0.35px logical) melts naturally into skin!
    alpha_4x = alpha_4x.filter(ImageFilter.GaussianBlur(radius=1.45))

    out = Image.new('RGBA', (out_w, out_h))
    px = out.load()
    apx = alpha_4x.load()
    bx, by = dst_bounds['x'], dst_bounds['y']
    eye_cx = 381.0 if side == 'R' else 451.0

    for py in range(out_h):
        cy = by + (py + 0.5) / OUT_SCALE
        # Authentic soft cool-lavender upper lid shadow
        top_t = smoothstep(238.0, 229.5, cy)
        for px_i in range(out_w):
            cx = bx + (px_i + 0.5) / OUT_SCALE
            # Subtle warm-lavender shading toward outer/inner eye corners (just like master_front.png!)
            corner_t = smoothstep(10.5, 17.5, abs(cx - eye_cx)) * 0.42
            r = int(round(252 - top_t * 30 - corner_t * 14))
            g = int(round(246 - top_t * 36 - corner_t * 22))
            b = int(round(250 - top_t * 15 - corner_t * 12))
            px[px_i, py] = (r, g, b, apx[px_i, py])
    return out


def refine_iris(side, dst_bounds, orig_rig_pm):
    """
    Start directly from the ORIGINAL painterly HEAD iris (authentic pink / amber-gold
    watercolor jewel texture!), cleanly upscale to 4x with ZERO black fringe, and
    restore only a soft, luminous, hue-matched painterly rim matching master_front.png.
    """
    src_im, src_b = load_orig_part(f'eye_{side}_iris', orig_rig_pm)
    is_pink = (side == 'R')
    rim_fill = (165, 58, 124) if is_pink else (168, 92, 46)
    base_4x = upscale_clean_rgba(src_im, src_b, dst_bounds, fallback_rgb=rim_fill, alpha_blur=0.0)

    out_w, out_h = base_4x.size
    bpx = base_4x.load()
    out = Image.new('RGBA', (out_w, out_h))
    opx = out.load()

    iris_cx = 384.0 if is_pink else 448.0
    iris_cy = 237.5
    iris_rx = 8.5
    iris_ry = 9.0
    bx, by = dst_bounds['x'], dst_bounds['y']

    # Soft painterly hue-matched rim (much gentler & warmer than harsh dark line)
    soft_rim = (128, 36, 92) if is_pink else (132, 62, 28)
    top_shade = (112, 32, 86) if is_pink else (122, 54, 24)

    for py in range(out_h):
        cy = by + (py + 0.5) / OUT_SCALE
        dy_n = (cy - iris_cy) / iris_ry
        for px_i in range(out_w):
            cx = bx + (px_i + 0.5) / OUT_SCALE
            dx_n = (cx - iris_cx) / iris_rx
            d = math.hypot(dx_n, dy_n)

            r, g, b, _ = bpx[px_i, py]

            # Gentle luminous limbal ring (subtle 48% blend, keeps soft watercolor feel!)
            rim_t = smoothstep(0.76, 0.98, d) * 0.48
            r = r * (1.0 - rim_t) + soft_rim[0] * rim_t
            g = g * (1.0 - rim_t) + soft_rim[1] * rim_t
            b = b * (1.0 - rim_t) + soft_rim[2] * rim_t

            # Very gentle upper-eyelid iris shadow
            top_t = smoothstep(0.32, 0.95, -dy_n) * 0.28
            r = r * (1.0 - top_t) + top_shade[0] * top_t
            g = g * (1.0 - top_t) + top_shade[1] * top_t
            b = b * (1.0 - top_t) + top_shade[2] * top_t

            # Soft painterly anti-aliased edge
            a_f = smoothstep(1.04, 0.89, d)
            opx[px_i, py] = (
                int(round(max(0, min(255, r)))),
                int(round(max(0, min(255, g)))),
                int(round(max(0, min(255, b)))),
                int(round(a_f * 255.0)),
            )
    return out


def refine_highlight_main(side, dst_bounds):
    # Soft painterly glossy specular matching master_front.png (pure white RGB, zero gray halo!)
    iris_cx = 384.0 if side == 'R' else 448.0
    iris_cy = 237.5
    hx, hy = iris_cx - 3.2, iris_cy - 3.0
    rx, ry = 1.95, 1.75

    out_w, out_h = dst_bounds['w'] * OUT_SCALE, dst_bounds['h'] * OUT_SCALE
    bx, by = dst_bounds['x'], dst_bounds['y']
    out = Image.new('RGBA', (out_w, out_h))
    px = out.load()

    for py in range(out_h):
        cy = by + (py + 0.5) / OUT_SCALE
        for px_i in range(out_w):
            cx = bx + (px_i + 0.5) / OUT_SCALE
            d = math.hypot((cx - hx) / rx, (cy - hy) / ry)
            a_f = smoothstep(1.22, 0.55, d)
            px[px_i, py] = (255, 255, 255, int(round(a_f * 238)))
    return out


def refine_highlight_sub(side, dst_bounds):
    iris_cx = 384.0 if side == 'R' else 448.0
    iris_cy = 237.5
    sx, sy = iris_cx + 3.2, iris_cy + 3.3
    rx, ry = 1.4, 1.3
    col = (255, 246, 255) if side == 'R' else (255, 252, 228)

    out_w, out_h = dst_bounds['w'] * OUT_SCALE, dst_bounds['h'] * OUT_SCALE
    bx, by = dst_bounds['x'], dst_bounds['y']
    out = Image.new('RGBA', (out_w, out_h))
    px = out.load()

    for py in range(out_h):
        cy = by + (py + 0.5) / OUT_SCALE
        for px_i in range(out_w):
            cx = bx + (px_i + 0.5) / OUT_SCALE
            d = math.hypot((cx - sx) / rx, (cy - sy) / ry)
            a_f = smoothstep(1.25, 0.50, d)
            px[px_i, py] = (col[0], col[1], col[2], int(round(a_f * 208)))
    return out


def refine_starry(side, dst_bounds):
    iris_cx = 384.0 if side == 'R' else 448.0
    iris_cy = 237.5
    aura_col = (255, 194, 242) if side == 'R' else (255, 234, 152)

    out_w, out_h = dst_bounds['w'] * OUT_SCALE, dst_bounds['h'] * OUT_SCALE
    hi_sc = OUT_SCALE * SUPER
    star_pts = [
        (iris_cx, iris_cy - 6.4), (iris_cx + 1.4, iris_cy - 1.4),
        (iris_cx + 6.4, iris_cy), (iris_cx + 1.4, iris_cy + 1.4),
        (iris_cx, iris_cy + 6.4), (iris_cx - 1.4, iris_cy + 1.4),
        (iris_cx - 6.4, iris_cy), (iris_cx - 1.4, iris_cy - 1.4),
    ]
    core_hi = Image.new('L', (dst_bounds['w'] * hi_sc, dst_bounds['h'] * hi_sc), 0)
    ImageDraw.Draw(core_hi).polygon(to_local(star_pts, dst_bounds, hi_sc), fill=255)
    core_a = core_hi.resize((out_w, out_h), Image.Resampling.LANCZOS).filter(ImageFilter.GaussianBlur(radius=0.8))
    cpx = core_a.load()

    bx, by = dst_bounds['x'], dst_bounds['y']
    out = Image.new('RGBA', (out_w, out_h))
    opx = out.load()
    for py in range(out_h):
        cy = by + (py + 0.5) / OUT_SCALE
        for px_i in range(out_w):
            cx = bx + (px_i + 0.5) / OUT_SCALE
            d = math.hypot(cx - iris_cx, cy - iris_cy)
            aura_f = max(0.0, min(1.0, 1.0 - d / 8.5))
            aura_a = (aura_f * aura_f) * 0.62
            core_f = cpx[px_i, py] / 255.0
            out_a = min(1.0, core_f + aura_a * (1.0 - core_f))
            w_core = core_f / max(out_a, 1e-5)
            r = int(round(aura_col[0] * (1.0 - w_core) + 255 * w_core))
            g = int(round(aura_col[1] * (1.0 - w_core) + 255 * w_core))
            b = int(round(aura_col[2] * (1.0 - w_core) + 255 * w_core))
            opx[px_i, py] = (r, g, b, int(round(out_a * 255.0)))
    return out


# ---------------------------------------------------------------------------
# 4x Soft Painterly Mouth Assets (for Option B Gentle Cat Smile & clean vowels)
# ---------------------------------------------------------------------------
def build_mouth_closed(bounds):
    """
    Delicate, silky-smooth 4x neutral lip line matching master_front.png's soft
    rose-brown ink (zero dark halo, ready to morph smoothly into Option B cat smile!).
    """
    # Centered at (416, 277.8), span 406..426
    pts = cubic_bezier((406.0, 277.6), (411.0, 278.0), (421.0, 278.0), (426.0, 277.6), 72)
    n = len(pts)
    # Soft anime line weight: delicate tapered corners, gentle slight lift/thinness at center
    hws = []
    for i in range(n):
        t = i / (n - 1)
        s = abs(t - 0.5) * 2.0
        taper = math.sin(t * math.pi) ** 0.72
        center_soft = 0.80 + 0.20 * s
        hws.append(0.14 + 0.44 * taper * center_soft)
    poly = ribbon_polygon(pts, hws)

    # Very faint soft lower-lip blush hint underneath center
    sh_pts = cubic_bezier((412.8, 279.6), (414.8, 280.1), (417.2, 280.1), (419.2, 279.6), 24)
    sh_poly = ribbon_polygon(sh_pts, [0.10 + 0.22 * math.sin(i / 24 * math.pi) for i in range(25)])

    out_w, out_h = bounds['w'] * OUT_SCALE, bounds['h'] * OUT_SCALE
    hi_sc = OUT_SCALE * SUPER

    a_line_hi = Image.new('L', (bounds['w'] * hi_sc, bounds['h'] * hi_sc), 0)
    ImageDraw.Draw(a_line_hi).polygon(to_local(poly, bounds, hi_sc), fill=225)
    a_line = a_line_hi.resize((out_w, out_h), Image.Resampling.LANCZOS).filter(ImageFilter.GaussianBlur(radius=0.75))

    a_sh_hi = Image.new('L', (bounds['w'] * hi_sc, bounds['h'] * hi_sc), 0)
    ImageDraw.Draw(a_sh_hi).polygon(to_local(sh_poly, bounds, hi_sc), fill=62)
    a_sh = a_sh_hi.resize((out_w, out_h), Image.Resampling.LANCZOS).filter(ImageFilter.GaussianBlur(radius=1.2))

    out = Image.new('RGBA', (out_w, out_h))
    px = out.load()
    lpx = a_line.load()
    spx = a_sh.load()
    for py in range(out_h):
        for px_i in range(out_w):
            la = lpx[px_i, py] / 255.0
            sa = spx[px_i, py] / 255.0
            oa = min(1.0, la + sa * (1.0 - la))
            w_l = la / max(oa, 1e-5)
            # Warm rose-brown lip ink + soft peach-rose lower shadow (zero black RGB!)
            r = int(round(198 * (1.0 - w_l) + 126 * w_l))
            g = int(round(134 * (1.0 - w_l) + 74 * w_l))
            b = int(round(136 * (1.0 - w_l) + 76 * w_l))
            px[px_i, py] = (r, g, b, int(round(oa * 255.0)))
    return out


def build_mouth_open_parts(cav_b, ton_b, lip_b):
    """
    Upgrade mouth_cavity, mouth_tongue, and mouth_lip_open to 4x soft painterly anime
    shapes (gentle seagull upper lip + warm berry-rose gradient cavity + soft pink tongue),
    eliminating the pixelated flat-top bowl & gray blur halo!
    """
    upper_lip = (
        cubic_bezier((403.5, 272.2), (408.5, 272.9), (413.2, 272.4), (416.0, 271.5), 40)
        + cubic_bezier((416.0, 271.5), (418.8, 272.4), (423.5, 272.9), (428.5, 272.2), 40)[1:]
    )
    lower_lip = cubic_bezier((428.5, 272.2), (425.2, 287.6), (406.8, 287.6), (403.5, 272.2), 72)
    cav_poly = upper_lip + lower_lip[1:]

    # 1. mouth_cavity (warm gradient berry-rose, clean RGB everywhere!)
    cw, ch = cav_b['w'] * OUT_SCALE, cav_b['h'] * OUT_SCALE
    hi_sc = OUT_SCALE * SUPER
    cav_hi = Image.new('L', (cav_b['w'] * hi_sc, cav_b['h'] * hi_sc), 0)
    ImageDraw.Draw(cav_hi).polygon(to_local(cav_poly, cav_b, hi_sc), fill=255)
    cav_a = cav_hi.resize((cw, ch), Image.Resampling.LANCZOS).filter(ImageFilter.GaussianBlur(radius=0.85))
    cav_out = Image.new('RGBA', (cw, ch))
    cpx, capx = cav_out.load(), cav_a.load()
    for py in range(ch):
        cy = cav_b['y'] + (py + 0.5) / OUT_SCALE
        gt = max(0.0, min(1.0, (cy - 271.5) / 15.0))
        r = int(round(138 + gt * 46))
        g = int(round(58 + gt * 36))
        b = int(round(72 + gt * 32))
        for px_i in range(cw):
            cpx[px_i, py] = (r, g, b, capx[px_i, py])

    # 2. mouth_tongue (soft warm pink oval, pure pink RGB everywhere!)
    tw, th = ton_b['w'] * OUT_SCALE, ton_b['h'] * OUT_SCALE
    ton_out = Image.new('RGBA', (tw, th))
    tpx = ton_out.load()
    for py in range(th):
        cy = ton_b['y'] + (py + 0.5) / OUT_SCALE
        for px_i in range(tw):
            cx = ton_b['x'] + (px_i + 0.5) / OUT_SCALE
            d = math.hypot((cx - 416.0) / 12.2, (cy - 284.2) / 7.8)
            a_f = smoothstep(1.08, 0.82, d)
            hl = smoothstep(7.0, 0.0, math.hypot(cx - 416.0, (cy - 280.8) * 1.6)) * 0.22
            r = int(round(244 + hl * 11))
            g = int(round(150 + hl * 36))
            b = int(round(162 + hl * 32))
            tpx[px_i, py] = (r, g, b, int(round(a_f * 255.0)))

    # 3. mouth_lip_open (soft rose-brown tapered lip outline, ZERO black halo!)
    lw, lh = lip_b['w'] * OUT_SCALE, lip_b['h'] * OUT_SCALE
    n_u = len(upper_lip)
    u_poly = ribbon_polygon(upper_lip, [0.22 + 0.54 * (math.sin(i / (n_u - 1) * math.pi) ** 0.75) for i in range(n_u)])
    n_l = len(lower_lip)
    l_poly = ribbon_polygon(lower_lip, [0.16 + 0.34 * (math.sin(i / (n_l - 1) * math.pi) ** 0.88) for i in range(n_l)])
    lip_hi = Image.new('L', (lip_b['w'] * hi_sc, lip_b['h'] * hi_sc), 0)
    dl = ImageDraw.Draw(lip_hi)
    dl.polygon(to_local(u_poly, lip_b, hi_sc), fill=225)
    dl.polygon(to_local(l_poly, lip_b, hi_sc), fill=150)
    lip_a = lip_hi.resize((lw, lh), Image.Resampling.LANCZOS).filter(ImageFilter.GaussianBlur(radius=0.85))
    lip_out = Image.new('RGBA', (lw, lh), (126, 66, 72, 0))
    lip_out.putalpha(lip_a)

    return cav_out, ton_out, lip_out


def main():
    orig_rig = json.loads(subprocess.check_output(['git', 'show', 'HEAD:public/model/rig.json'], cwd=PROJ_DIR))
    orig_pm = {p['id']: p for p in orig_rig['parts']}

    with open(RIG_PATH, 'r', encoding='utf-8') as f:
        rig = json.load(f)
    pm = {p['id']: p for p in rig['parts']}

    # Keep exact mirror-symmetric bounds for eye parts & denser meshes for smooth deformation
    for r_id, l_id in [
        ('eye_R_sclera', 'eye_L_sclera'),
        ('eye_R_lashes_upper', 'eye_L_lashes_upper'),
        ('eye_R_lashes_lower', 'eye_L_lashes_lower'),
        ('eye_R_crease', 'eye_L_crease'),
        ('eye_R_closed', 'eye_L_closed'),
    ]:
        rb = orig_pm[r_id]['bounds']
        pm[r_id]['bounds'] = dict(rb)
        pm[l_id]['bounds'] = {
            'x': int(round(2 * MID_X - (rb['x'] + rb['w']))),
            'y': rb['y'],
            'w': rb['w'],
            'h': rb['h'],
        }

    for side in ('R', 'L'):
        pm[f'eye_{side}_lashes_upper']['meshCols'] = 14
        pm[f'eye_{side}_lashes_upper']['meshRows'] = 6
        pm[f'eye_{side}_sclera']['meshCols'] = 12
        pm[f'eye_{side}_sclera']['meshRows'] = 10
        pm[f'eye_{side}_crease']['meshCols'] = 12
        pm[f'eye_{side}_closed']['meshCols'] = 12

    # Increase closed mouth mesh columns for silky smooth Option B cat-mouth smile curve!
    pm['mouth_closed']['meshCols'] = 16
    pm['mouth_closed']['meshRows'] = 4
    pm['mouth_cavity']['meshCols'] = 12
    pm['mouth_cavity']['meshRows'] = 8
    pm['mouth_lip_open']['meshCols'] = 12
    pm['mouth_lip_open']['meshRows'] = 8

    for side in ('R', 'L'):
        parts = [
            ('sclera', refine_sclera(side, pm[f'eye_{side}_sclera']['bounds'])),
            ('iris', refine_iris(side, pm[f'eye_{side}_iris']['bounds'], orig_pm)),
            ('highlight_main', refine_highlight_main(side, pm[f'eye_{side}_highlight_main']['bounds'])),
            ('highlight_sub', refine_highlight_sub(side, pm[f'eye_{side}_highlight_sub']['bounds'])),
            ('starry', refine_starry(side, pm[f'eye_{side}_starry']['bounds'])),
            ('lashes_lower', refine_lower_lashes(side, pm[f'eye_{side}_lashes_lower']['bounds'], orig_pm)),
            ('lashes_upper', refine_upper_lashes(side, pm[f'eye_{side}_lashes_upper']['bounds'], orig_pm)),
            ('crease', refine_crease(side, pm[f'eye_{side}_crease']['bounds'], orig_pm)),
            ('closed', refine_closed_eye(side, pm[f'eye_{side}_closed']['bounds'], orig_pm)),
        ]
        for suffix, img in parts:
            pid = f'eye_{side}_{suffix}'
            img.save(os.path.join(PARTS_DIR, f'{pid}.png'), 'PNG')
            print(f'Saved {pid:22s} -> {img.size[0]}x{img.size[1]}')

    # Mouth 4x soft painterly assets
    mc = build_mouth_closed(pm['mouth_closed']['bounds'])
    mc.save(os.path.join(PARTS_DIR, 'mouth_closed.png'), 'PNG')
    print(f'Saved {"mouth_closed":22s} -> {mc.size[0]}x{mc.size[1]}')

    cav, ton, lip = build_mouth_open_parts(
        pm['mouth_cavity']['bounds'],
        pm['mouth_tongue']['bounds'],
        pm['mouth_lip_open']['bounds'],
    )
    cav.save(os.path.join(PARTS_DIR, 'mouth_cavity.png'), 'PNG')
    ton.save(os.path.join(PARTS_DIR, 'mouth_tongue.png'), 'PNG')
    lip.save(os.path.join(PARTS_DIR, 'mouth_lip_open.png'), 'PNG')
    print('Saved 4x mouth_cavity, mouth_tongue, mouth_lip_open.')

    with open(RIG_PATH, 'w', encoding='utf-8') as f:
        json.dump(rig, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print('Updated public/model/rig.json.')


if __name__ == '__main__':
    main()
