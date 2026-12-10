#!/usr/bin/env python3
"""
StarCat Full-Body Live2D Rig Extractor (71 Pixel-Aligned Parts — v2 QA Polished)
Deterministic CV + Multi-Pass Difference Matting Pipeline for 832x1248 Full-Body Anime VTuber Rig.

v2 QA Polish Fixes:
  1. Ink-alpha extraction for brows, creases, closed eyes, lashes & closed mouth (ZERO peach skin halos!).
  2. Exact anatomical almond sclera fitted to actual eye aperture (zero white bleed below lower lashes).
  3. Razor-clean waist_charm_R/L & skirt_strap_R/L with zero dark-navy hip background bleed.
  4. Clean ribbon_L with stray left-edge fragment removed.
  5. Soft rose-brown open mouth lip contour + crisp cavity/teeth/tongue matching pass2_happy.
  6. Ultra-subtle anime nose highlight matching master_front.
"""

import glob
import json
import os
import cv2
import numpy as np
from PIL import Image, ImageDraw

ART_DIR = '/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/c30a5a3e-8f81-4141-b22e-c0699eeb0a8c'
QA_DIR = os.path.join(ART_DIR, 'scratch', 'qa')
PROJ_DIR = '/home/antigravity/starcat-live2d-studio'
OUT_MODEL_DIR = os.path.join(PROJ_DIR, 'public', 'model')
OUT_PARTS_DIR = os.path.join(OUT_MODEL_DIR, 'parts')

os.makedirs(QA_DIR, exist_ok=True)
os.makedirs(OUT_PARTS_DIR, exist_ok=True)
for fn in os.listdir(OUT_PARTS_DIR):
    if fn.endswith('.png'):
        os.unlink(os.path.join(OUT_PARTS_DIR, fn))


def find_pass(pattern):
    matches = sorted(glob.glob(os.path.join(ART_DIR, pattern)))
    if not matches:
        raise FileNotFoundError(f'Missing pass: {pattern}')
    return matches[-1]


def load_rgb(path, size=(832, 1248)):
    im = Image.open(path).convert('RGB')
    if im.size != size:
        im = im.resize(size, Image.Resampling.LANCZOS)
    return np.array(im, dtype=np.uint8)


def chroma_key_rgba(rgb):
    rf = rgb[:, :, 0].astype(np.float32)
    gf = rgb[:, :, 1].astype(np.float32)
    bf = rgb[:, :, 2].astype(np.float32)

    max_rb = np.maximum(rf, bf)
    g_excess = gf - max_rb

    alpha = np.clip(1.0 - (g_excess - 16.0) / 88.0, 0.0, 1.0)
    pure_bg = (gf > 185.0) & (g_excess > 72.0)
    alpha[pure_bg] = 0.0

    fg_bin = (alpha > 0.08).astype(np.uint8)
    num_lbl, lbl, stats, _ = cv2.connectedComponentsWithStats(fg_bin, connectivity=8)
    for i in range(1, num_lbl):
        if stats[i, cv2.CC_STAT_AREA] < 14:
            alpha[lbl == i] = 0.0

    out_r = rf.copy()
    out_g = gf.copy()
    out_b = bf.copy()

    edge = (alpha > 0.02) & (alpha < 0.995)
    inv_a = np.where(edge, 1.0 / np.maximum(alpha, 0.15), 1.0)
    out_g_decont = np.where(edge, (gf - 255.0 * (1.0 - alpha)) * inv_a, gf)
    out_g = np.where(edge, np.minimum(gf, np.maximum(0.0, out_g_decont)), out_g)

    spill = out_g > (max_rb + 4.0)
    out_g = np.where(spill, max_rb * 0.96, out_g)

    rgba = np.zeros((rgb.shape[0], rgb.shape[1], 4), dtype=np.uint8)
    rgba[:, :, 0] = np.clip(out_r, 0, 255).astype(np.uint8)
    rgba[:, :, 1] = np.clip(out_g, 0, 255).astype(np.uint8)
    rgba[:, :, 2] = np.clip(out_b, 0, 255).astype(np.uint8)
    rgba[:, :, 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    return rgba


def despill_rgba(rgba):
    out = rgba.copy()
    r = out[:, :, 0].astype(np.float32)
    g = out[:, :, 1].astype(np.float32)
    b = out[:, :, 2].astype(np.float32)
    a = out[:, :, 3]
    max_rb = np.maximum(r, b)
    spill = (a > 0) & (g > max_rb + 4.0)
    out[:, :, 1] = np.where(spill, np.clip(max_rb * 0.95, 0, 255), g).astype(np.uint8)
    dust = (a < 60) & ((g - max_rb) > 25.0)
    out[dust] = 0
    return out


def keep_components(rgba, min_area=20, alpha_thresh=24):
    mask = (rgba[:, :, 3] >= alpha_thresh).astype(np.uint8)
    num, lbl, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    keep = np.zeros_like(mask)
    for i in range(1, num):
        if stats[i, cv2.CC_STAT_AREA] >= min_area:
            keep[lbl == i] = 1
    keep = cv2.dilate(keep, np.ones((3, 3), np.uint8), iterations=1)
    out = rgba.copy()
    out[:, :, 3] = (out[:, :, 3].astype(np.uint16) * keep).astype(np.uint8)
    return out


def keep_largest_k(rgba, k=1, alpha_thresh=24, min_area=15):
    mask = (rgba[:, :, 3] >= alpha_thresh).astype(np.uint8)
    num, lbl, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    areas = [(stats[i, cv2.CC_STAT_AREA], i) for i in range(1, num) if stats[i, cv2.CC_STAT_AREA] >= min_area]
    areas.sort(reverse=True)
    keep = np.zeros_like(mask)
    for _, idx in areas[:k]:
        keep[lbl == idx] = 1
    keep = cv2.dilate(keep, np.ones((3, 3), np.uint8), iterations=1)
    out = rgba.copy()
    out[:, :, 3] = (out[:, :, 3].astype(np.uint16) * keep).astype(np.uint8)
    return out


def mask_rgba(rgba, mask_float):
    out = rgba.copy()
    a = out[:, :, 3].astype(np.float32) * np.clip(mask_float, 0.0, 1.0)
    out[:, :, 3] = np.clip(a, 0, 255).astype(np.uint8)
    return out


def box_mask(h, w, x0, y0, x1, y1, feather=0):
    m = np.zeros((h, w), dtype=np.float32)
    m[max(0, y0):min(h, y1), max(0, x0):min(w, x1)] = 1.0
    if feather > 0:
        k = feather * 2 + 1
        m = cv2.GaussianBlur(m, (k, k), 0)
    return m


def poly_mask(h, w, pts, feather=0):
    m = np.zeros((h, w), dtype=np.float32)
    arr = np.array(pts, dtype=np.int32).reshape((-1, 1, 2))
    cv2.fillPoly(m, [arr], 1.0)
    if feather > 0:
        k = feather * 2 + 1
        m = cv2.GaussianBlur(m, (k, k), 0)
    return m


def horiz_feather_mask(h, w, x_start, x_end, feather_left=0, feather_right=0):
    xs = np.arange(w, dtype=np.float32)[None, :]
    m = np.ones((1, w), dtype=np.float32)
    if feather_left > 0:
        m *= np.clip((xs - x_start) / float(feather_left), 0.0, 1.0)
    else:
        m *= (xs >= x_start).astype(np.float32)
    if feather_right > 0:
        m *= np.clip((x_end - xs) / float(feather_right), 0.0, 1.0)
    else:
        m *= (xs <= x_end).astype(np.float32)
    return np.repeat(m, h, axis=0)


def vert_feather_mask(h, w, y_start, y_end, feather_top=0, feather_bot=0):
    ys = np.arange(h, dtype=np.float32)[:, None]
    m = np.ones((h, 1), dtype=np.float32)
    if feather_top > 0:
        m *= np.clip((ys - y_start) / float(feather_top), 0.0, 1.0)
    else:
        m *= (ys >= y_start).astype(np.float32)
    if feather_bot > 0:
        m *= np.clip((y_end - ys) / float(feather_bot), 0.0, 1.0)
    else:
        m *= (ys <= y_end).astype(np.float32)
    return np.repeat(m, w, axis=1)


def ink_extract(src_rgba, skin_ref_rgba, roi_box, dark_floor=10.0, dark_ceil=58.0, min_area=6, tint_rgb=None):
    """Extract clean ink linework (brows, lashes, creases, closed mouth) over skin with ZERO peach skin halo!
    Computes continuous alpha strictly from how much darker src is than the clean skin underpaint."""
    h, w = src_rgba.shape[:2]
    x0, y0, x1, y1 = roi_box
    roi = np.zeros((h, w), dtype=np.float32)
    roi[y0:y1, x0:x1] = 1.0

    src_lum = 0.299 * src_rgba[:, :, 0].astype(np.float32) + 0.587 * src_rgba[:, :, 1].astype(np.float32) + 0.114 * src_rgba[:, :, 2].astype(np.float32)
    ref_lum = 0.299 * skin_ref_rgba[:, :, 0].astype(np.float32) + 0.587 * skin_ref_rgba[:, :, 1].astype(np.float32) + 0.114 * skin_ref_rgba[:, :, 2].astype(np.float32)
    darkness = np.maximum(0.0, ref_lum - src_lum)

    alpha = np.clip((darkness - dark_floor) / max(10.0, dark_ceil - dark_floor), 0.0, 1.0) * roi

    # Clean tiny dust islands
    bin_m = (alpha > 0.22).astype(np.uint8)
    num, lbl, stats, _ = cv2.connectedComponentsWithStats(bin_m, connectivity=8)
    keep = np.zeros_like(bin_m)
    for i in range(1, num):
        if stats[i, cv2.CC_STAT_AREA] >= min_area:
            keep[lbl == i] = 1
    keep_f = cv2.dilate(keep, np.ones((3, 3), np.uint8), iterations=1).astype(np.float32)
    alpha *= keep_f

    out = np.zeros((h, w, 4), dtype=np.uint8)
    if tint_rgb is not None:
        out[:, :, 0] = tint_rgb[0]
        out[:, :, 1] = tint_rgb[1]
        out[:, :, 2] = tint_rgb[2]
    else:
        # Un-premultiply skin color from anti-aliased edge pixels so edges stay pure ink!
        a_safe = np.maximum(alpha[:, :, None], 0.22)
        src_f = src_rgba[:, :, :3].astype(np.float32)
        ref_f = skin_ref_rgba[:, :, :3].astype(np.float32)
        ink_rgb = (src_f - ref_f * (1.0 - alpha[:, :, None])) / a_safe
        out[:, :, :3] = np.clip(ink_rgb, 0, 255).astype(np.uint8)
    out[:, :, 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    return out


def diff_extract(src_rgba, ref_rgba, roi_box, thresh=24.0, feather=1, min_area=12, use_alpha_diff=True):
    h, w = src_rgba.shape[:2]
    x0, y0, x1, y1 = roi_box
    roi = np.zeros((h, w), dtype=np.float32)
    roi[y0:y1, x0:x1] = 1.0

    rgb_diff = np.linalg.norm(
        src_rgba[:, :, :3].astype(np.float32) - ref_rgba[:, :, :3].astype(np.float32),
        axis=2
    )
    a_src = src_rgba[:, :, 3].astype(np.float32)
    a_ref = ref_rgba[:, :, 3].astype(np.float32)
    score = np.maximum(rgb_diff, np.maximum(0.0, a_src - a_ref) * 0.9) if use_alpha_diff else rgb_diff

    m = np.clip((score - thresh * 0.65) / max(8.0, thresh * 0.7), 0.0, 1.0) * roi
    bin_m = (m > 0.35).astype(np.uint8)
    bin_m = cv2.morphologyEx(bin_m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    num, lbl, stats, _ = cv2.connectedComponentsWithStats(bin_m, connectivity=8)
    keep = np.zeros_like(bin_m)
    for i in range(1, num):
        if stats[i, cv2.CC_STAT_AREA] >= min_area:
            keep[lbl == i] = 1
    keep_f = cv2.dilate(keep, np.ones((3, 3), np.uint8), iterations=1).astype(np.float32)
    if feather > 0:
        keep_f = cv2.GaussianBlur(keep_f, (feather * 2 + 1, feather * 2 + 1), 0)
    m = np.minimum(1.0, m * 0.3 + keep_f * 0.95) * roi
    return mask_rgba(src_rgba, m)


def alpha_composite(dst, src):
    sa = src[:, :, 3:4].astype(np.float32) / 255.0
    da = dst[:, :, 3:4].astype(np.float32) / 255.0
    out_a = sa + da * (1.0 - sa)
    safe_a = np.maximum(out_a, 1e-6)
    out_rgb = (src[:, :, :3].astype(np.float32) * sa + dst[:, :, :3].astype(np.float32) * da * (1.0 - sa)) / safe_a
    res = np.zeros_like(dst)
    res[:, :, :3] = np.clip(out_rgb, 0, 255).astype(np.uint8)
    res[:, :, 3:4] = np.clip(out_a * 255.0, 0, 255).astype(np.uint8)
    return res


def save_part(rgba, part_id, pad=6):
    rgba = despill_rgba(rgba)
    h, w = rgba.shape[:2]
    ys, xs = np.where(rgba[:, :, 3] > 6)
    if len(xs) == 0:
        print(f'  [WARN] Empty part: {part_id}')
        out = Image.new('RGBA', (16, 16), (0, 0, 0, 0))
        out.save(os.path.join(OUT_PARTS_DIR, f'{part_id}.png'))
        return {'x': 0, 'y': 0, 'w': 16, 'h': 16}
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(w, int(xs.max()) + 1 + pad)
    y1 = min(h, int(ys.max()) + 1 + pad)
    crop = rgba[y0:y1, x0:x1]
    Image.fromarray(crop, 'RGBA').save(os.path.join(OUT_PARTS_DIR, f'{part_id}.png'))
    return {'x': x0, 'y': y0, 'w': x1 - x0, 'h': y1 - y0}


# -------------------------------------------------------------------------
# 1. LOAD ALL 13 PIXEL-ALIGNED MASTER & DECOMPOSITION PASSES
# -------------------------------------------------------------------------
print('Loading 13 pixel-aligned passes (v2 QA Polished)...')
W, H = 832, 1248
yy, xx = np.mgrid[0:H, 0:W]

raw = {
    'master': load_rgb(find_pass('starcat_live2d_fullbody_*.jpg')),
    'face_clean': load_rgb(find_pass('pass1_face_clean_*.jpg')),
    'happy': load_rgb(find_pass('pass2_expr_happy_closed_*.jpg')),
    'pout_starry': load_rgb(find_pass('pass3_expr_pout_starry_*.jpg')),
    'back_hair': load_rgb(find_pass('pass4_back_hair_only_*.jpg')),
    'torso': load_rgb(find_pass('pass5_torso_no_arms_no_hair_*.jpg')),
    'arms': load_rgb(find_pass('pass6_arms_sleeves_only_*.jpg')),
    'front_acc': load_rgb(find_pass('pass7_front_hair_accessories_*.jpg')),
    'legs_tail': load_rgb(find_pass('pass8_legs_tail_clean_*.jpg')),
    'unocc': load_rgb(find_pass('pass9_eyes_brows_unoccluded_*.jpg')),
    'bangs': load_rgb(find_pass('pass10_bangs_no_accessories_*.jpg')),
    'cape': load_rgb(find_pass('pass11_cape_back_isolated_*.jpg')),
    'bodice': load_rgb(find_pass('pass12_bodice_skirt_underpaint_*.jpg')),
}

rgba = {k: chroma_key_rgba(v) for k, v in raw.items()}
Image.fromarray(rgba['master'], 'RGBA').save(os.path.join(OUT_MODEL_DIR, 'master_front.png'))

parts_rgba = {}

# -------------------------------------------------------------------------
# 2. BACK HAIR (3 OVERLAPPING CURTAINS)
# -------------------------------------------------------------------------
bh = keep_components(rgba['back_hair'], min_area=40)
parts_rgba['back_hair_center'] = mask_rgba(bh, horiz_feather_mask(H, W, 285, 547, 50, 50))
parts_rgba['back_hair_outer_R'] = mask_rgba(bh, horiz_feather_mask(H, W, 0, 365, 0, 55))
parts_rgba['back_hair_outer_L'] = mask_rgba(bh, horiz_feather_mask(H, W, 467, W, 55, 0))

# -------------------------------------------------------------------------
# 3. CAT TAIL (EXTENDED ROOT)
# -------------------------------------------------------------------------
lt = keep_components(rgba['legs_tail'], min_area=30)
tail_poly = poly_mask(H, W, [
    (488, 748), (520, 745), (565, 755), (650, 730), (745, 730),
    (745, 935), (520, 935), (492, 830)
], feather=1)
r_lt = lt[:, :, 0].astype(np.float32)
b_lt = lt[:, :, 2].astype(np.float32)
is_thigh_or_stock = (xx < 516) & (
    ((r_lt > b_lt + 12) & (r_lt > 170)) |
    ((b_lt - r_lt < 18) & (r_lt < 130) & (xx < 506))
)
tail_raw = keep_largest_k(mask_rgba(lt, tail_poly * (~is_thigh_or_stock).astype(np.float32)), k=1, min_area=200)
tail_ext = tail_raw.copy()
for dx in range(2, 18, 2):
    shifted = np.zeros_like(tail_raw)
    shifted[:, :-dx] = tail_raw[:, dx:]
    root_roi = box_mask(H, W, 480, 745, 530, 845, feather=2)
    shifted[:, :, 3] = (shifted[:, :, 3].astype(np.float32) * root_roi * (tail_ext[:, :, 3] < 20)).astype(np.uint8)
    tail_ext = alpha_composite(tail_ext, shifted)
parts_rgba['tail'] = keep_largest_k(tail_ext, k=1, min_area=200)

# -------------------------------------------------------------------------
# 4. STARRY INNER CAPE (3 WINGS)
# -------------------------------------------------------------------------
cape = keep_components(rgba['cape'], min_area=40)
parts_rgba['cape_center'] = mask_rgba(cape, horiz_feather_mask(H, W, 305, 527, 45, 45))
parts_rgba['cape_wing_R'] = mask_rgba(cape, horiz_feather_mask(H, W, 0, 355, 0, 48))
parts_rgba['cape_wing_L'] = mask_rgba(cape, horiz_feather_mask(H, W, 477, W, 48, 0))

# -------------------------------------------------------------------------
# 5. LOWER BODY: SHORTS, LEGS, SHOES
# -------------------------------------------------------------------------
legs_only_mask = box_mask(H, W, 295, 605, 522, 1240, feather=0) * (1.0 - np.clip(tail_raw[:, :, 3] / 255.0, 0, 1) * (xx > 495))
legs_only = keep_components(mask_rgba(lt, legs_only_mask), min_area=100)

parts_rgba['hip_shorts'] = mask_rgba(legs_only, vert_feather_mask(H, W, 605, 742, 0, 18))
leg_v = vert_feather_mask(H, W, 685, 1135, 16, 12)
parts_rgba['leg_R'] = keep_largest_k(mask_rgba(legs_only, leg_v * (xx < 416)), k=1, min_area=200)
parts_rgba['leg_L'] = keep_largest_k(mask_rgba(legs_only, leg_v * (xx >= 416)), k=1, min_area=200)
shoe_v = vert_feather_mask(H, W, 1088, 1245, 10, 0)
parts_rgba['shoe_R'] = keep_largest_k(mask_rgba(legs_only, shoe_v * (xx < 416)), k=1, min_area=100)
parts_rgba['shoe_L'] = keep_largest_k(mask_rgba(legs_only, shoe_v * (xx >= 416)), k=1, min_area=100)

# -------------------------------------------------------------------------
# 6. BODICE, NECK, WAIST BELT & MULTI-TIER RUFFLED SKIRT
# -------------------------------------------------------------------------
bod = keep_components(rgba['bodice'], min_area=40)
parts_rgba['neck_body'] = keep_largest_k(mask_rgba(bod, vert_feather_mask(H, W, 270, 418, 0, 20)), k=1, min_area=100)

ns_im = Image.new('RGBA', (W, H), (0, 0, 0, 0))
ImageDraw.Draw(ns_im).ellipse([386, 290, 446, 324], fill=(42, 26, 68, 120))
parts_rgba['neck_shadow'] = cv2.GaussianBlur(np.array(ns_im), (13, 13), 0)

bod_v = vert_feather_mask(H, W, 304, 526, 6, 10)
bod_poly = poly_mask(H, W, [
    (384, 302), (448, 302), (482, 378), (506, 415), (492, 528),
    (340, 528), (326, 415), (350, 378)
], feather=3)
parts_rgba['torso_bodice'] = keep_largest_k(mask_rgba(bod, bod_v * bod_poly), k=1, min_area=200)

parts_rgba['skirt_ruffle_lower'] = keep_largest_k(mask_rgba(bod, vert_feather_mask(H, W, 632, 795, 18, 0)), k=1, min_area=200)
parts_rgba['skirt_ruffle_upper'] = keep_largest_k(mask_rgba(bod, vert_feather_mask(H, W, 535, 672, 14, 18)), k=1, min_area=200)

panel_r_poly = poly_mask(H, W, [(350, 520), (384, 535), (354, 650), (264, 616), (325, 532)], feather=2)
panel_l_poly = poly_mask(H, W, [(482, 520), (448, 535), (478, 650), (568, 616), (507, 532)], feather=2)
apron_poly = poly_mask(H, W, [(382, 526), (450, 526), (464, 615), (368, 615)], feather=2)
belt_poly = poly_mask(H, W, [(342, 496), (490, 496), (496, 536), (450, 558), (416, 534), (382, 558), (336, 536)], feather=2)

parts_rgba['skirt_panel_R'] = keep_largest_k(mask_rgba(bod, panel_r_poly), k=1, min_area=100)
parts_rgba['skirt_panel_L'] = keep_largest_k(mask_rgba(bod, panel_l_poly), k=1, min_area=100)
parts_rgba['skirt_apron_center'] = keep_largest_k(mask_rgba(bod, apron_poly), k=1, min_area=100)
parts_rgba['waist_belt'] = keep_largest_k(mask_rgba(bod, belt_poly), k=1, min_area=100)

# -------------------------------------------------------------------------
# 7. 5 FOREGROUND BODY ORNAMENTS (RAZOR-CLEAN v2 POLISH)
# -------------------------------------------------------------------------
tor = keep_components(rgba['torso'], min_area=30)

# 7a. Chest Star Brooch
brooch = diff_extract(tor, bod, (358, 326, 474, 452), thresh=28.0, feather=1, min_area=40, use_alpha_diff=False)
parts_rgba['chest_star_brooch'] = keep_largest_k(brooch, k=1, min_area=80)

# 7b. Waist Diamond Charms + Gold Tassels (STRICTLY clipped to bright iridescent crystal + gold chain/tassel, ZERO navy hip flap bleed!)
def clean_waist_charm(poly_pts, roi_box):
    raw_c = diff_extract(tor, bod, roi_box, thresh=34.0, feather=1, min_area=20, use_alpha_diff=False)
    pm = poly_mask(H, W, poly_pts, feather=2)
    r_c = tor[:, :, 0].astype(np.float32)
    g_c = tor[:, :, 1].astype(np.float32)
    b_c = tor[:, :, 2].astype(np.float32)
    # Exclude flat dark midnight-navy flap pixels (low R & G, moderate B)
    is_dark_flap = (r_c < 72) & (g_c < 82) & (b_c < 142) & ((b_c - r_c) > 15)
    # Keep pixels that are either bright crystal/gold OR within 2px of bright crystal/gold (outline!)
    bright_core = ((raw_c[:, :, 3] > 60) & (~is_dark_flap) & (pm > 0.3)).astype(np.uint8)
    bright_core = cv2.morphologyEx(bright_core, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    outline_band = cv2.dilate(bright_core, np.ones((5, 5), np.uint8), iterations=1).astype(np.float32)
    clean_m = pm * outline_band * (raw_c[:, :, 3].astype(np.float32) / 255.0)
    return keep_largest_k(mask_rgba(tor, clean_m), k=2, min_area=35)

charm_r_poly = [(356, 520), (376, 528), (350, 616), (324, 666), (294, 656), (320, 580)]
charm_l_poly = [(476, 520), (456, 528), (482, 616), (508, 666), (538, 656), (512, 580)]
parts_rgba['waist_charm_R'] = clean_waist_charm(charm_r_poly, (292, 518, 378, 668))
parts_rgba['waist_charm_L'] = clean_waist_charm(charm_l_poly, (454, 518, 540, 668))

# 7c. Vertical Hanging Navy-Gold Ribbon Straps
strap_r = diff_extract(tor, bod, (324, 526, 386, 772), thresh=30.0, feather=1, min_area=35, use_alpha_diff=False)
strap_l = diff_extract(tor, bod, (446, 526, 508, 772), thresh=30.0, feather=1, min_area=35, use_alpha_diff=False)
strap_r_cor = poly_mask(H, W, [(362, 528), (384, 532), (354, 770), (326, 768)], feather=2)
strap_l_cor = poly_mask(H, W, [(448, 532), (470, 528), (506, 768), (478, 770)], feather=2)
parts_rgba['skirt_strap_R'] = keep_largest_k(mask_rgba(strap_r, strap_r_cor), k=1, min_area=80)
parts_rgba['skirt_strap_L'] = keep_largest_k(mask_rgba(strap_l, strap_l_cor), k=1, min_area=80)

# -------------------------------------------------------------------------
# 8. ARMS, SLEEVES, HANDS & SLEEVE CHAINS
# -------------------------------------------------------------------------
arms = keep_components(rgba['arms'], min_area=20)
arm_r_full = mask_rgba(arms, (xx < 416).astype(np.float32))
arm_l_full = mask_rgba(arms, (xx >= 416).astype(np.float32))

chain_r_poly = poly_mask(H, W, [(275, 456), (278, 474), (212, 570), (178, 558), (198, 516)], feather=1)
chain_l_poly = poly_mask(H, W, [(557, 456), (554, 474), (620, 570), (654, 558), (634, 516)], feather=1)
parts_rgba['sleeve_chain_R'] = keep_components(mask_rgba(arm_r_full, chain_r_poly), min_area=18)
parts_rgba['sleeve_chain_L'] = keep_components(mask_rgba(arm_l_full, chain_l_poly), min_area=18)

arm_r_nochain = mask_rgba(arm_r_full, 1.0 - np.clip(parts_rgba['sleeve_chain_R'][:, :, 3] / 255.0, 0, 1))
arm_l_nochain = mask_rgba(arm_l_full, 1.0 - np.clip(parts_rgba['sleeve_chain_L'][:, :, 3] / 255.0, 0, 1))

parts_rgba['arm_R_upper'] = keep_largest_k(mask_rgba(arm_r_nochain, vert_feather_mask(H, W, 310, 502, 0, 18)), k=1, min_area=100)
parts_rgba['arm_R_sleeve_hand'] = keep_largest_k(mask_rgba(arm_r_nochain, vert_feather_mask(H, W, 466, 710, 18, 0)), k=1, min_area=100)
parts_rgba['arm_L_upper'] = keep_largest_k(mask_rgba(arm_l_nochain, vert_feather_mask(H, W, 310, 502, 0, 18)), k=1, min_area=100)
parts_rgba['arm_L_sleeve_hand'] = keep_largest_k(mask_rgba(arm_l_nochain, vert_feather_mask(H, W, 466, 710, 18, 0)), k=1, min_area=100)

# -------------------------------------------------------------------------
# 9. FACE BASE
# -------------------------------------------------------------------------
fc = keep_components(rgba['face_clean'], min_area=30)
r_fc, g_fc, b_fc = fc[:, :, 0].astype(np.float32), fc[:, :, 1].astype(np.float32), fc[:, :, 2].astype(np.float32)
head_roi = box_mask(H, W, 336, 130, 496, 308)
is_skin = ((r_fc > 165) & (r_fc >= b_fc + 6) & (g_fc >= b_fc - 4)) | ((r_fc > 110) & (r_fc > b_fc + 12) & (g_fc > 75))
skin_bin = (is_skin & (head_roi > 0.5) & (fc[:, :, 3] > 100)).astype(np.uint8)
num, lbl, stats, _ = cv2.connectedComponentsWithStats(skin_bin, connectivity=8)
best = max(range(1, num), key=lambda i: stats[i, cv2.CC_STAT_AREA])
face_core = cv2.morphologyEx((lbl == best).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
jaw_clip = poly_mask(H, W, [(335, 130), (497, 130), (497, 258), (464, 286), (416, 305), (368, 286), (335, 258)], feather=0)
face_core = (face_core * (jaw_clip > 0.5)).astype(np.uint8)
face_dil = cv2.dilate(face_core, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)), iterations=1)
is_blue_hair = (b_fc > r_fc + 12) & (b_fc > 110)
face_mask = cv2.GaussianBlur((face_dil & (~is_blue_hair)).astype(np.float32), (3, 3), 0)
face_rgba = mask_rgba(fc, face_mask)
forehead_color = np.median(fc[165:185, 395:437, :3].reshape(-1, 3), axis=0).astype(np.uint8)
fh_im = Image.new('RGBA', (W, H), (0, 0, 0, 0))
ImageDraw.Draw(fh_im).ellipse([352, 126, 480, 210], fill=(int(forehead_color[0]), int(forehead_color[1]), int(forehead_color[2]), 255))
parts_rgba['face_base'] = alpha_composite(cv2.GaussianBlur(np.array(fh_im), (5, 5), 0), face_rgba)

# -------------------------------------------------------------------------
# 10. FRONT HAIR, SIDE LOCKS, AHOGE & 7 HEAD ORNAMENTS
# -------------------------------------------------------------------------
f_acc = keep_components(rgba['front_acc'], min_area=15)
f_hair = keep_components(rgba['bangs'], min_area=20)

parts_rgba['ahoge'] = keep_largest_k(mask_rgba(f_hair, poly_mask(H, W, [(392, 62), (462, 62), (462, 114), (400, 114)], feather=2)), k=1, min_area=30)
parts_rgba['hair_bangs'] = keep_largest_k(mask_rgba(f_hair, poly_mask(H, W, [
    (335, 96), (497, 96), (512, 240), (470, 265), (416, 260), (362, 265), (320, 240)
], feather=4)), k=1, min_area=200)
parts_rgba['hair_side_R'] = keep_largest_k(mask_rgba(f_hair, poly_mask(H, W, [(308, 175), (378, 175), (392, 268), (382, 368), (308, 368)], feather=5)), k=1, min_area=100)
parts_rgba['hair_side_L'] = keep_largest_k(mask_rgba(f_hair, poly_mask(H, W, [(454, 175), (524, 175), (524, 368), (450, 368), (440, 268)], feather=5)), k=1, min_area=100)

parts_rgba['cat_ear_R'] = keep_largest_k(diff_extract(f_acc, f_hair, (305, 80, 386, 178), thresh=22.0, feather=1, min_area=40), k=1, min_area=100)
parts_rgba['cat_ear_L'] = keep_largest_k(diff_extract(f_acc, f_hair, (446, 80, 526, 178), thresh=22.0, feather=1, min_area=40), k=1, min_area=100)
parts_rgba['ribbon_R'] = keep_largest_k(diff_extract(f_acc, f_hair, (280, 165, 348, 250), thresh=22.0, feather=1, min_area=30), k=1, min_area=80)

right_acc = diff_extract(f_acc, f_hair, (448, 146, 554, 252), thresh=22.0, feather=1, min_area=30)
star_poly = poly_mask(H, W, [(496, 146), (508, 176), (528, 192), (504, 212), (496, 234), (476, 206), (448, 192), (480, 176)], feather=1)
r_ra, g_ra, b_ra = right_acc[:, :, 0].astype(np.float32), right_acc[:, :, 1].astype(np.float32), right_acc[:, :, 2].astype(np.float32)
is_navy_ribbon = (r_ra < 78) & (g_ra < 88) & (b_ra < 135) & (xx > 498)
parts_rgba['star_hairpin'] = keep_largest_k(mask_rgba(right_acc, star_poly * (1.0 - (is_navy_ribbon & (xx > 514)).astype(np.float32))), k=1, min_area=120)

# Clean ribbon_L: strictly keep the navy-gold bow on x >= 496 (zero stray fragment!)
rib_l_poly = poly_mask(H, W, [(500, 168), (554, 168), (554, 248), (496, 248)], feather=1)
rib_l_mask = rib_l_poly * (1.0 - np.clip(parts_rgba['star_hairpin'][:, :, 3] / 255.0, 0, 1) * 0.92)
parts_rgba['ribbon_L'] = keep_largest_k(mask_rgba(right_acc, rib_l_mask), k=1, min_area=80)

parts_rgba['earring_R'] = keep_components(diff_extract(f_acc, f_hair, (352, 268, 390, 330), thresh=22.0, feather=1, min_area=20), min_area=20)
parts_rgba['earring_L'] = keep_components(diff_extract(f_acc, f_hair, (474, 228, 510, 308), thresh=22.0, feather=1, min_area=20), min_area=20)

# -------------------------------------------------------------------------
# 11. RAZOR-CLEAN INK EYEBROWS, NOSE, 18-LAYER JELLY EYES & 6-LAYER MOUTH!
# -------------------------------------------------------------------------
unocc = rgba['unocc']
happy = rgba['happy']
pout_s = rgba['pout_starry']

# 11a. Zero-halo ink eyebrows!
parts_rgba['brow_R'] = keep_largest_k(ink_extract(unocc, fc, (363, 198, 402, 214), dark_floor=8.0, dark_ceil=48.0, min_area=8), k=1, min_area=10)
parts_rgba['brow_L'] = keep_largest_k(ink_extract(unocc, fc, (430, 198, 469, 214), dark_floor=8.0, dark_ceil=48.0, min_area=8), k=1, min_area=10)

# 11b. Ultra-subtle anime nose highlight dot
nose_im = Image.new('RGBA', (W, H), (0, 0, 0, 0))
ImageDraw.Draw(nose_im).ellipse([414, 255, 417, 258], fill=(215, 165, 158, 70))
parts_rgba['nose_dot'] = cv2.GaussianBlur(np.array(nose_im), (3, 3), 0)

# 11c. 18-Layer Jelly Eyes (v3 Zero-Ghosting Precision: exact iris centers, inpainted speculars, zero hair bleed!)
def extract_jelly_eye(side, eye_box, iris_cx, iris_cy, iris_rx, iris_ry, is_pink):
    x0, y0, x1, y1 = eye_box
    ell_dist = np.hypot((xx - iris_cx) / iris_rx, (yy - iris_cy) / iris_ry)
    in_iris_core = ell_dist <= 0.92

    # Helper: exclude any cool blue/purple hair pixels (B > R + 4) so outer hair strands NEVER bleed into eye parts!
    def not_purple_hair(src_img):
        sr = src_img[:, :, 0].astype(np.float32)
        sg = src_img[:, :, 1].astype(np.float32)
        sb = src_img[:, :, 2].astype(np.float32)
        return ~((sb > sr + 4.0) & (sb > sg + 6.0))

    # 1. Eyelid crease (zero-halo ink line!)
    crease_raw = ink_extract(unocc, fc, (x0 + 5, y0, x1 - 5, y0 + 10), dark_floor=7.0, dark_ceil=42.0, min_area=5)
    parts_rgba[f'eye_{side}_crease'] = keep_largest_k(
        mask_rgba(crease_raw, not_purple_hair(unocc).astype(np.float32)),
        k=1, min_area=5
    )

    # 2. Upper & lower eyelashes (zero-halo ink + strictly dark lash pixels, ZERO iris color or purple hair!)
    all_lash_ink = ink_extract(unocc, fc, (x0, y0 + 7, x1, y1), dark_floor=18.0, dark_ceil=94.0, min_area=6)
    warm_lash_m = not_purple_hair(unocc).astype(np.float32)
    ur, ug, ub = unocc[:, :, 0].astype(np.float32), unocc[:, :, 1].astype(np.float32), unocc[:, :, 2].astype(np.float32)
    ulum = 0.299 * ur + 0.587 * ug + 0.114 * ub
    # Exclude bright saturated pink/gold iris pixels completely from upper eyelashes!
    is_iris_hue = ((ur - ug > 50.0) & (ur > 130.0)) | ((ur - ub > 68.0) & (ug > 100.0))
    not_iris_pixels = (ell_dist > 1.15) | ((ulum < 118.0) & (~is_iris_hue))
    upper_m = ((yy <= iris_cy + 0.5) & not_iris_pixels).astype(np.float32) * warm_lash_m
    parts_rgba[f'eye_{side}_lashes_upper'] = keep_largest_k(mask_rgba(all_lash_ink, upper_m), k=1, min_area=18)

    # Lower lash strictly beneath the iris (avoid outer hair strands!)
    lower_x_ok = (xx >= x0 + 6) & (xx <= x1 - 6)
    lower_m = ((yy >= iris_cy + 7) & lower_x_ok & (ell_dist > 0.96)).astype(np.float32) * warm_lash_m
    parts_rgba[f'eye_{side}_lashes_lower'] = keep_components(mask_rgba(all_lash_ink, lower_m), min_area=5)

    # 3. Sclera (tight almond aperture strictly matching the lash span, ZERO bleed!)
    u_ys, u_xs = np.where(parts_rgba[f'eye_{side}_lashes_upper'][:, :, 3] > 80)
    ex_min = int(u_xs.min()) + 3 if len(u_xs) else int(iris_cx - 16)
    ex_max = int(u_xs.max()) - 3 if len(u_xs) else int(iris_cx + 16)
    ey_top = int(round(iris_cy - 7.5))
    ey_bot = int(round(iris_cy + 8.5))
    sclera_im = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(sclera_im).ellipse([ex_min, ey_top, ex_max, ey_bot], fill=(250, 245, 250, 255))
    sclera_arr = np.array(sclera_im, dtype=np.float32)
    shadow_t = np.clip((iris_cy - 0.5 - yy) / 7.0, 0.0, 1.0)
    sclera_arr[:, :, 0] -= shadow_t * 24.0
    sclera_arr[:, :, 1] -= shadow_t * 30.0
    sclera_arr[:, :, 2] -= shadow_t * 12.0
    sclera_arr[:, :, 3] = cv2.GaussianBlur(sclera_arr[:, :, 3], (3, 3), 0)
    parts_rgba[f'eye_{side}_sclera'] = np.clip(sclera_arr, 0, 255).astype(np.uint8)

    # 4. Pure Jewel Iris (tight exact ellipse, ZERO sclera crescent, ZERO baked upper-lash strip, ZERO double catchlight!)
    # Crop local patch around iris to cleanly inpaint baked white specular dots & dark top lash band
    px0, py0 = int(iris_cx - 14), int(iris_cy - 14)
    px1, py1 = int(iris_cx + 15), int(iris_cy + 15)
    patch = unocc[py0:py1, px0:px1, :3].copy()
    ph, pw = patch.shape[:2]
    pr, pg, pb = patch[:, :, 0].astype(np.float32), patch[:, :, 1].astype(np.float32), patch[:, :, 2].astype(np.float32)
    plum = 0.299 * pr + 0.587 * pg + 0.114 * pb
    psat = np.maximum(np.maximum(pr, pg), pb) - np.minimum(np.minimum(pr, pg), pb)
    pyy, pxx = np.mgrid[0:ph, 0:pw]
    lcx, lcy = iris_cx - px0, iris_cy - py0
    # Mask out baked bright white catchlight dots (high lum & low sat) AND top dark lash pixels (y < lcy - 5 & low lum)
    baked_hl = ((plum > 218) & (psat < 75) & (np.hypot(pxx - lcx, pyy - lcy) < iris_rx * 0.88)).astype(np.uint8)
    baked_top_lash = ((pyy < lcy - 5.0) & (plum < 115)).astype(np.uint8)
    inpaint_m = cv2.dilate((baked_hl | baked_top_lash), np.ones((3, 3), np.uint8), iterations=1)
    patch_clean = cv2.inpaint(patch, inpaint_m * 255, 3, cv2.INPAINT_TELEA)

    # Also ensure upper rim of iris has rich jewel tone (not dark brown lash) so looking down shows clean iris!
    iris_rgb_full = unocc[:, :, :3].copy()
    iris_rgb_full[py0:py1, px0:px1] = patch_clean
    iris_soft = np.clip((1.02 - ell_dist) / 0.16, 0.0, 1.0)
    # Exclude any bright white sclera pixel right at the outer rim of the iris ellipse
    full_lum = 0.299 * iris_rgb_full[:, :, 0].astype(np.float32) + 0.587 * iris_rgb_full[:, :, 1].astype(np.float32) + 0.114 * iris_rgb_full[:, :, 2].astype(np.float32)
    full_sat = np.maximum(np.maximum(iris_rgb_full[:, :, 0], iris_rgb_full[:, :, 1]), iris_rgb_full[:, :, 2]).astype(np.float32) - np.minimum(np.minimum(iris_rgb_full[:, :, 0], iris_rgb_full[:, :, 1]), iris_rgb_full[:, :, 2]).astype(np.float32)
    rim_sclera = (ell_dist > 0.72) & (full_lum > 205) & (full_sat < 42)
    iris_soft = iris_soft * (~rim_sclera).astype(np.float32)
    iris_soft = cv2.GaussianBlur(iris_soft, (3, 3), 0)

    iris_out = np.zeros((H, W, 4), dtype=np.uint8)
    iris_out[:, :, :3] = iris_rgb_full
    iris_out[:, :, 3] = np.clip(iris_soft * 255.0, 0, 255).astype(np.uint8)
    parts_rgba[f'eye_{side}_iris'] = iris_out

    # 5. Glossy Main & Sub Highlights (now the SOLE crisp speculars — zero double highlight!)
    hl_main = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    hx, hy = int(round(iris_cx - 3.5)), int(round(iris_cy - 3.0))
    ImageDraw.Draw(hl_main).ellipse([hx - 2, hy - 2, hx + 2, hy + 2], fill=(255, 255, 255, 245))
    parts_rgba[f'eye_{side}_highlight_main'] = cv2.GaussianBlur(np.array(hl_main), (3, 3), 0)

    hl_sub = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    sx, sy = int(round(iris_cx + 3.5)), int(round(iris_cy + 3.5))
    ImageDraw.Draw(hl_sub).ellipse([sx - 1, sy - 1, sx + 2, sy + 2], fill=(255, 248, 255, 215) if is_pink else (255, 252, 225, 215))
    parts_rgba[f'eye_{side}_highlight_sub'] = cv2.GaussianBlur(np.array(hl_sub), (3, 3), 0)

    # 6. Starry Eye Overlay
    star_im = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(star_im).ellipse([iris_cx - 7, iris_cy - 7, iris_cx + 7, iris_cy + 7], fill=(255, 190, 240, 165) if is_pink else (255, 232, 150, 165))
    star_arr = cv2.GaussianBlur(np.array(star_im), (7, 7), 0)
    star_core = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    cx, cy = int(round(iris_cx)), int(round(iris_cy))
    star_pts = [(cx, cy - 7), (cx + 2, cy - 2), (cx + 7, cy), (cx + 2, cy + 2), (cx, cy + 7), (cx - 2, cy + 2), (cx - 7, cy), (cx - 2, cy - 2)]
    ImageDraw.Draw(star_core).polygon(star_pts, fill=(255, 255, 255, 250))
    parts_rgba[f'eye_{side}_starry'] = alpha_composite(star_arr, np.array(star_core))

    # 7. Closed Smiling Eye (zero-halo ink + strictly ZERO purple hair strands or outer hair curls!)
    closed_x0 = x0 + (3 if side == 'R' else 1)
    closed_x1 = x1 - (1 if side == 'R' else 5)
    closed_ink = ink_extract(happy, fc, (closed_x0, 224, closed_x1, 245), dark_floor=18.0, dark_ceil=84.0, min_area=10)
    parts_rgba[f'eye_{side}_closed'] = keep_largest_k(
        mask_rgba(closed_ink, not_purple_hair(happy).astype(np.float32)),
        k=1, min_area=15
    )


extract_jelly_eye('R', (359, 214, 402, 251), iris_cx=384.0, iris_cy=237.5, iris_rx=8.6, iris_ry=9.2, is_pink=True)
extract_jelly_eye('L', (430, 214, 473, 251), iris_cx=448.0, iris_cy=237.5, iris_rx=8.6, iris_ry=9.2, is_pink=False)

# -------------------------------------------------------------------------
# 12. 6-LAYER STENCIL MOUTH (v2 ZERO-HALO POLISH)
# -------------------------------------------------------------------------
# 12a. Zero-halo closed mouth line!
parts_rgba['mouth_closed'] = keep_largest_k(
    ink_extract(unocc, fc, (400, 272, 432, 285), dark_floor=8.0, dark_ceil=44.0, min_area=5),
    k=1, min_area=5
)

# 12b. Cute Pout O/U Mouth (clean soft edge!)
m_pout = diff_extract(pout_s, fc, (404, 270, 428, 290), thresh=18.0, feather=1, min_area=12, use_alpha_diff=False)
parts_rgba['mouth_pout'] = keep_largest_k(m_pout, k=1, min_area=14)

# 12c. 4-Layer Open Mouth from pass2_happy (refined cavity, teeth, tongue, soft rose-brown outline!)
m_open_all = keep_largest_k(diff_extract(happy, fc, (396, 268, 436, 292), thresh=18.0, feather=0, min_area=15, use_alpha_diff=False), k=1, min_area=30)
m_bin = (m_open_all[:, :, 3] > 80).astype(np.uint8)
m_filled = cv2.morphologyEx(m_bin, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
m_inner = cv2.erode(m_filled, np.ones((3, 3), np.uint8), iterations=1)

cav = np.zeros((H, W, 4), dtype=np.uint8)
cav[m_inner > 0] = (142, 66, 78, 255)
cav[:, :, 3] = cv2.GaussianBlur(cav[:, :, 3], (3, 3), 0)
parts_rgba['mouth_cavity'] = cav

teeth = np.zeros((H, W, 4), dtype=np.uint8)
t_mask = (m_inner > 0) & (yy <= 276)
teeth[t_mask] = (255, 250, 252, 255)
parts_rgba['mouth_teeth'] = teeth

tongue_im = Image.new('RGBA', (W, H), (0, 0, 0, 0))
ImageDraw.Draw(tongue_im).ellipse([402, 276, 430, 293], fill=(244, 152, 160, 255))
parts_rgba['mouth_tongue'] = cv2.GaussianBlur(np.array(tongue_im), (3, 3), 0)

# Smooth warm rose-brown anime lip contour around the open mouth
lip_ring = ((m_filled > 0) & (m_inner == 0)).astype(np.float32)
lip_ring = cv2.GaussianBlur(lip_ring, (3, 3), 0)
lip_out = np.zeros((H, W, 4), dtype=np.uint8)
lip_out[:, :, 0] = 138
lip_out[:, :, 1] = 74
lip_out[:, :, 2] = 78
lip_out[:, :, 3] = np.clip(lip_ring * 245.0, 0, 255).astype(np.uint8)
parts_rgba['mouth_lip_open'] = lip_out

# -------------------------------------------------------------------------
# 13. SAVE ALL 71 PARTS + RIG.JSON MANIFEST
# -------------------------------------------------------------------------
def norm(x, y):
    return [x / W, y / H]

PART_SPECS = [
    ('tail', 'Fluffy Cat Tail', '蓬松渐变猫尾（摇尾物理）', 'accessory', 0, norm(506, 772), 12, 12, None),
    ('back_hair_center', 'Back Hair Center Curtain', '紫粉大波浪后发·中层', 'hair', 1, norm(416, 220), 14, 16, None),
    ('back_hair_outer_R', 'Back Hair Right Curls', '紫粉卷发后发·左侧外摆', 'hair', 2, norm(345, 260), 14, 16, None),
    ('back_hair_outer_L', 'Back Hair Left Curls', '紫粉卷发后发·右侧外摆', 'hair', 3, norm(487, 260), 14, 16, None),
    ('cape_center', 'Starry Cape Center Lining', '星空披风内衬·中层', 'body', 4, norm(416, 390), 12, 14, None),
    ('cape_wing_R', 'Starry Cape Right Wing', '星空披风燕尾·左翼', 'body', 5, norm(340, 420), 12, 16, None),
    ('cape_wing_L', 'Starry Cape Left Wing', '星空披风燕尾·右翼', 'body', 6, norm(492, 420), 12, 16, None),

    ('hip_shorts', 'Starry Safety Shorts', '星纹打底安全裤', 'body', 7, norm(416, 650), 8, 8, None),
    ('leg_R', 'Right Leg & Thigh-High', '右腿与星纹过膝袜', 'body', 8, norm(368, 700), 10, 18, None),
    ('leg_L', 'Left Leg & Thigh-High', '左腿与星纹过膝袜', 'body', 9, norm(464, 700), 10, 18, None),
    ('shoe_R', 'Right Star-Buckle Heel', '右脚星扣玛丽珍鞋', 'body', 10, norm(372, 1180), 8, 8, None),
    ('shoe_L', 'Left Star-Buckle Heel', '左脚星扣玛丽珍鞋', 'body', 11, norm(460, 1180), 8, 8, None),

    ('skirt_ruffle_lower', 'Lower Petticoat Ruffles', '下层蓝白荷叶蓬蓬裙摆', 'body', 12, norm(416, 635), 16, 10, None),
    ('skirt_ruffle_upper', 'Upper Petticoat Ruffles', '上层荷叶花边裙摆', 'body', 13, norm(416, 540), 14, 10, None),
    ('skirt_panel_R', 'Right Starry Hip Flap', '左腰星轨深蓝裙片', 'body', 14, norm(365, 528), 10, 10, None),
    ('skirt_panel_L', 'Left Starry Hip Flap', '右腰星轨深蓝裙片', 'body', 15, norm(467, 528), 10, 10, None),
    ('skirt_apron_center', 'Center Front Apron Panel', '中央金边白色前裙片', 'body', 16, norm(416, 526), 8, 10, None),

    ('neck_body', 'Neck & Bare Shoulders', '颈部与露肩底图', 'body', 17, norm(416, 326), 12, 12, None),
    ('neck_shadow', 'Dynamic Chin Shadow', '动态下颌颈影', 'body', 18, norm(416, 304), 6, 4, 'neck_body'),
    ('torso_bodice', 'Starry Gothic Bodice', '星空哥特挂脖紧身衣', 'body', 19, norm(416, 420), 12, 14, None),
    ('waist_belt', 'Layered Gold Waist Belt', '蓝金多层腰封', 'accessory', 20, norm(416, 514), 10, 6, None),

    ('skirt_strap_R', 'Right Hanging Skirt Strap', '左侧垂坠蓝金星纹飘带', 'accessory', 21, norm(372, 534), 6, 14, None),
    ('skirt_strap_L', 'Left Hanging Skirt Strap', '右侧垂坠蓝金星纹飘带', 'accessory', 22, norm(460, 534), 6, 14, None),
    ('waist_charm_R', 'Right Diamond Tassel Charm', '左侧幻彩菱晶金穗挂坠', 'accessory', 23, norm(364, 526), 8, 12, None),
    ('waist_charm_L', 'Left Diamond Tassel Charm', '右侧幻彩菱晶金穗挂坠', 'accessory', 24, norm(468, 526), 8, 12, None),
    ('chest_star_brooch', 'Iridescent Chest Star Brooch', '胸前幻彩四芒星胸针', 'accessory', 25, norm(416, 378), 10, 10, None),

    ('arm_R_sleeve_hand', 'Right Bell Sleeve & Hand', '右臂星轨喇叭袖与手', 'body', 26, norm(286, 466), 10, 14, None),
    ('arm_R_upper', 'Right Upper Arm & Star Cuff', '右上臂与星饰露肩袖口', 'body', 27, norm(338, 355), 10, 10, None),
    ('sleeve_chain_R', 'Right Dangling Sleeve Chain', '右袖垂坠金链星饰', 'accessory', 28, norm(272, 462), 6, 10, None),
    ('arm_L_sleeve_hand', 'Left Bell Sleeve & Hand', '左臂星轨喇叭袖与手', 'body', 29, norm(546, 466), 10, 14, None),
    ('arm_L_upper', 'Left Upper Arm & Star Cuff', '左上臂与星饰露肩袖口', 'body', 30, norm(494, 355), 10, 10, None),
    ('sleeve_chain_L', 'Left Dangling Sleeve Chain', '左袖垂坠金链星饰', 'accessory', 31, norm(560, 462), 6, 10, None),

    ('cat_ear_R', 'Right Cat Ear (Fluffy)', '右猫耳（毛绒弹性）', 'head', 32, norm(355, 142), 8, 8, None),
    ('cat_ear_L', 'Left Cat Ear (Fluffy)', '左猫耳（毛绒弹性）', 'head', 33, norm(477, 142), 8, 8, None),
    ('ribbon_R', 'Right Temple Ribbon Bow', '左侧蓝金蝴蝶结', 'accessory', 34, norm(332, 200), 8, 8, None),
    ('ribbon_L', 'Left Temple Ribbon Bow', '右侧蓝金蝴蝶结', 'accessory', 35, norm(498, 200), 8, 8, None),
    ('earring_R', 'Right Diamond Earring', '左侧菱框蓝珠耳坠', 'accessory', 36, norm(372, 274), 6, 10, None),
    ('earring_L', 'Left Diamond Earring', '右侧菱框蓝珠耳坠', 'accessory', 37, norm(492, 234), 6, 10, None),

    ('face_base', 'Face & Jaw Base (4x4 FFD)', '面部与下颌底图（4×4贝塞尔）', 'head', 38, norm(416, 250), 16, 16, None),
    ('nose_dot', 'Anime Nose Highlight', '鼻尖微光', 'face', 39, norm(416, 256), 4, 4, None),

    ('eye_R_sclera', 'Right Eye Sclera (Stencil)', '右眼眼白（粉瞳遮罩）', 'face', 40, norm(380, 236), 8, 8, None),
    ('eye_R_iris', 'Right Eye Pink Iris', '右眼粉紫虹膜（果冻物理）', 'face', 41, norm(382, 237), 8, 8, 'eye_R_sclera'),
    ('eye_R_highlight_main', 'Right Eye Main Specular', '右眼主高光（果冻晃动）', 'face', 42, norm(378, 233), 4, 4, 'eye_R_sclera'),
    ('eye_R_highlight_sub', 'Right Eye Sub Sparkle', '右眼副高光（反相晃动）', 'face', 43, norm(386, 241), 4, 4, 'eye_R_sclera'),
    ('eye_R_starry', 'Right Eye Pink Starry FX', '右眼粉芒星星眼', 'face', 44, norm(382, 237), 6, 6, 'eye_R_sclera'),
    ('eye_R_lashes_lower', 'Right Eye Lower Lashes', '右眼下睫毛', 'face', 45, norm(380, 246), 8, 4, None),
    ('eye_R_lashes_upper', 'Right Eye Upper Lashes', '右眼上睫毛（眼尾微颤）', 'face', 46, norm(380, 230), 10, 6, None),
    ('eye_R_crease', 'Right Eye Eyelid Crease', '右眼双眼皮褶', 'face', 47, norm(380, 220), 8, 4, None),
    ('eye_R_closed', 'Right Eye Closed Arc', '右眼微笑闭眼', 'face', 48, norm(380, 234), 8, 6, None),

    ('eye_L_sclera', 'Left Eye Sclera (Stencil)', '左眼眼白（金瞳遮罩）', 'face', 49, norm(452, 236), 8, 8, None),
    ('eye_L_iris', 'Left Eye Gold Iris', '左眼琥珀金虹膜（果冻物理）', 'face', 50, norm(450, 237), 8, 8, 'eye_L_sclera'),
    ('eye_L_highlight_main', 'Left Eye Main Specular', '左眼主高光（果冻晃动）', 'face', 51, norm(446, 233), 4, 4, 'eye_L_sclera'),
    ('eye_L_highlight_sub', 'Left Eye Sub Sparkle', '左眼副高光（反相晃动）', 'face', 52, norm(454, 241), 4, 4, 'eye_L_sclera'),
    ('eye_L_starry', 'Left Eye Gold Starry FX', '左眼金芒星星眼', 'face', 53, norm(450, 237), 6, 6, 'eye_L_sclera'),
    ('eye_L_lashes_lower', 'Left Eye Lower Lashes', '左眼下睫毛', 'face', 54, norm(452, 246), 8, 4, None),
    ('eye_L_lashes_upper', 'Left Eye Upper Lashes', '左眼上睫毛（眼尾微颤）', 'face', 55, norm(452, 230), 10, 6, None),
    ('eye_L_crease', 'Left Eye Eyelid Crease', '左眼双眼皮褶', 'face', 56, norm(452, 220), 8, 4, None),
    ('eye_L_closed', 'Left Eye Closed Arc', '左眼微笑闭眼', 'face', 57, norm(452, 234), 8, 6, None),

    ('brow_R', 'Right Eyebrow', '右眉毛（支持透眉）', 'face', 58, norm(379, 206), 8, 4, None),
    ('brow_L', 'Left Eyebrow', '左眉毛（支持透眉）', 'face', 59, norm(453, 206), 8, 4, None),

    ('mouth_closed', 'Closed Lip Line', '闭口唇线', 'face', 60, norm(416, 278), 8, 4, None),
    ('mouth_pout', 'Pout O/U Mouth', '嘟嘴/圆唇 O 型口', 'face', 61, norm(416, 280), 8, 8, None),
    ('mouth_cavity', 'Open Mouth Cavity (Stencil)', '张口口腔内壁（遮罩）', 'face', 62, norm(416, 279), 8, 8, None),
    ('mouth_tongue', 'Pink Inner Tongue', '粉色舌头', 'face', 63, norm(416, 282), 8, 6, 'mouth_cavity'),
    ('mouth_teeth', 'Upper Anime Teeth', '上排贝齿', 'face', 64, norm(416, 274), 8, 4, 'mouth_cavity'),
    ('mouth_lip_open', 'Open Mouth Lip Outline', '张口唇缘描边', 'face', 65, norm(416, 279), 8, 8, None),

    ('hair_side_R', 'Right Cheek Side Lock', '右侧鬓角卷发（二段物理）', 'hair', 66, norm(352, 210), 10, 14, None),
    ('hair_side_L', 'Left Cheek Side Lock', '左侧鬓角卷发（二段物理）', 'hair', 67, norm(480, 210), 10, 14, None),
    ('hair_bangs', 'Front Layered Bangs', '层次渐变前刘海（投影+透眉）', 'hair', 68, norm(416, 130), 14, 14, None),
    ('ahoge', 'Bouncy Crown Ahoge', '头顶弹性呆毛', 'hair', 69, norm(412, 110), 8, 10, None),
    ('star_hairpin', 'Iridescent Star Hairpin', '幻彩四芒星发夹（微光弹性）', 'accessory', 70, norm(493, 193), 10, 10, None),
]

manifest_parts = []
for pid, name, name_zh, group, z_idx, pivot, cols, rows, clip_by in PART_SPECS:
    bounds = save_part(parts_rgba[pid], pid, pad=6)
    entry = {
        'id': pid,
        'name': name,
        'nameZh': name_zh,
        'group': group,
        'zIndex': z_idx,
        'pivot': pivot,
        'meshCols': cols,
        'meshRows': rows,
        'src': f'./model/parts/{pid}.png',
        'bounds': bounds,
        'visible': True,
        'opacity': 1,
    }
    if clip_by:
        entry['clipBy'] = clip_by
    manifest_parts.append(entry)

rig_manifest = {
    'modelName': '星穹猫娘 · Full-Body Live2D Rig (71 Parts)',
    'version': '3.1.0-starcat-fullbody-71-polished',
    'canvasWidth': W,
    'canvasHeight': H,
    'headPivot': norm(416, 294),
    'neckPivot': norm(416, 326),
    'eyeLCenter': norm(448, 237.5),
    'eyeRCenter': norm(384, 237.5),
    'mouthCenter': norm(416, 279),
    'parts': manifest_parts,
}

with open(os.path.join(OUT_MODEL_DIR, 'rig.json'), 'w', encoding='utf-8') as f:
    json.dump(rig_manifest, f, ensure_ascii=False, indent=2)

print(f'Successfully built {len(manifest_parts)} QA-polished pixel-aligned Live2D parts -> {OUT_MODEL_DIR}/rig.json')

# QA visual checks
def composite_parts(skip_ids=()):
    canvas = np.zeros((H, W, 4), dtype=np.uint8)
    for pid, *_ in PART_SPECS:
        if pid in skip_ids:
            continue
        p = parts_rgba[pid]
        spec = [s for s in PART_SPECS if s[0] == pid][0]
        if spec[8]:
            m_src = parts_rgba[spec[8]][:, :, 3].astype(np.float32) / 255.0
            p = mask_rgba(p, m_src)
        canvas = alpha_composite(canvas, p)
    return canvas

bg_dark = np.zeros((H, W, 4), dtype=np.uint8)
bg_dark[:, :, :3] = (20, 24, 38)
bg_dark[:, :, 3] = 255

comp_rest = composite_parts(skip_ids=(
    'eye_R_closed', 'eye_L_closed', 'eye_R_starry', 'eye_L_starry',
    'mouth_pout', 'mouth_cavity', 'mouth_tongue', 'mouth_teeth', 'mouth_lip_open'
))
comp_happy = composite_parts(skip_ids=(
    'eye_R_sclera', 'eye_R_iris', 'eye_R_highlight_main', 'eye_R_highlight_sub', 'eye_R_starry',
    'eye_R_lashes_lower', 'eye_R_lashes_upper',
    'eye_L_sclera', 'eye_L_iris', 'eye_L_highlight_main', 'eye_L_highlight_sub', 'eye_L_starry',
    'eye_L_lashes_lower', 'eye_L_lashes_upper',
    'mouth_closed', 'mouth_pout'
))
comp_starry = composite_parts(skip_ids=(
    'eye_R_closed', 'eye_L_closed',
    'mouth_closed', 'mouth_cavity', 'mouth_tongue', 'mouth_teeth', 'mouth_lip_open'
))

orig_on_dark = alpha_composite(bg_dark, rgba['master'])
rest_on_dark = alpha_composite(bg_dark, comp_rest)
happy_on_dark = alpha_composite(bg_dark, comp_happy)
starry_on_dark = alpha_composite(bg_dark, comp_starry)

head_strip = np.concatenate([
    orig_on_dark[68:350, 280:552],
    rest_on_dark[68:350, 280:552],
    happy_on_dark[68:350, 280:552],
    starry_on_dark[68:350, 280:552],
], axis=1)
Image.fromarray(head_strip, 'RGBA').save(os.path.join(QA_DIR, 'qa_head_v2.png'))

cols_n, rows_n = 10, 8
cw, ch = 150, 165
sheet = Image.new('RGBA', (cols_n * cw, rows_n * ch), (24, 28, 42, 255))
sdr = ImageDraw.Draw(sheet)
for idx, (pid, *_) in enumerate(PART_SPECS):
    r_i, c_i = divmod(idx, cols_n)
    x0, y0 = c_i * cw, r_i * ch
    sdr.rectangle([x0 + 2, y0 + 2, x0 + cw - 3, y0 + ch - 3], outline=(58, 66, 95, 255))
    pim = Image.open(os.path.join(OUT_PARTS_DIR, f'{pid}.png')).convert('RGBA')
    pim.thumbnail((cw - 14, ch - 30), Image.Resampling.LANCZOS)
    px = x0 + (cw - pim.width) // 2
    py = y0 + 6 + (ch - 30 - pim.height) // 2
    sheet.alpha_composite(pim, (px, py))
    sdr.text((x0 + 6, y0 + ch - 20), f'{idx+1}.{pid[:16]}', fill=(210, 222, 255, 255))

sheet.save(os.path.join(QA_DIR, 'qa_parts_v2.png'))
print('Saved v2 QA images.')
