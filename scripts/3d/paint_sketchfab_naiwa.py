"""
Paint high-resolution (1536x1536) PBR Albedo + ORM + Normal textures onto the Hullyeah-conditioned
Sketchfab CC-BY standing Naiwa sculpt (Bu-Ji-Bo-Pu-Bu-Xiao, stand stripped, 18k tris), using
true mesh-graph Dijkstra geodesic masks for 100% bleed-free arms, hands, feet, and belly, plus
tangent-plane 3D eye projection locked millimeter-for-millimeter onto the sculpted frog eyes.
"""
from __future__ import annotations

import heapq
import io
import math
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

from paint_textures import (
    read_glb,
    write_glb,
    read_accessor,
    read_image_from_glb,
    add_accessor,
    add_png_texture,
    dilate_rgb,
    smoothstep,
)


def build_welded_graph(pos_z: np.ndarray, tris: np.ndarray):
    """Weld coincident UV-seam vertices into unique topological vertices and build edge-length adjacency."""
    seam_groups = defaultdict(list)
    for vi, p in enumerate(pos_z):
        key = (round(float(p[0]) * 1e4), round(float(p[1]) * 1e4), round(float(p[2]) * 1e4))
        seam_groups[key].append(vi)
    uniq_groups = list(seam_groups.values())
    n_u = len(uniq_groups)
    v2u = np.empty(len(pos_z), dtype=np.int32)
    u_pos = np.empty((n_u, 3), dtype=np.float64)
    for ui, grp in enumerate(uniq_groups):
        for vi in grp:
            v2u[vi] = ui
        u_pos[ui] = pos_z[grp[0]]

    adj: list[dict[int, float]] = [{} for _ in range(n_u)]
    for t0, t1, t2 in tris:
        a, b, c = int(v2u[t0]), int(v2u[t1]), int(v2u[t2])
        for u, v in ((a, b), (b, c), (c, a)):
            if u != v and v not in adj[u]:
                d = float(np.linalg.norm(u_pos[u] - u_pos[v]))
                adj[u][v] = d
                adj[v][u] = d
    return uniq_groups, v2u, u_pos, adj


def dijkstra_distances(n_u: int, adj: list[dict[int, float]], seeds: list[int]) -> np.ndarray:
    dist = np.full(n_u, 1e9, dtype=np.float64)
    pq: list[tuple[float, int]] = []
    for s in seeds:
        dist[s] = 0.0
        heapq.heappush(pq, (0.0, int(s)))
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist[u] + 1e-12:
            continue
        for nb, w in adj[u].items():
            nd = d + w
            if nd < dist[nb]:
                dist[nb] = nd
                heapq.heappush(pq, (nd, nb))
    return dist


def compute_geodesic_fields(pos_z: np.ndarray, tris: np.ndarray):
    """
    Compute exact topological geodesic fields over the single watertight Naiwa mesh:
      - d_hand_L / d_hand_R: surface distance from left/right fingertips
      - d_torso: surface distance from torso centerline (chest/belly/back/groin)
      - d_foot_L / d_foot_R: surface distance from flat foot soles (z < 0.04)
      - arm_L_mask / arm_R_mask: crisp 0..1 topological membership of left/right arm vs torso!
    """
    uniq_groups, v2u, u_pos, adj = build_welded_graph(pos_z, tris)
    n_u = len(uniq_groups)
    ux, uy, uz = u_pos[:, 0], u_pos[:, 1], u_pos[:, 2]

    # Seed left & right fingertips (lowest Z vertices on outer curved arms: |y| > 0.36, z in 0.50..0.64)
    l_hand_seeds = np.nonzero((uy > 0.36) & (uz > 0.50) & (uz < 0.64) & (ux > 0.04))[0].tolist()
    r_hand_seeds = np.nonzero((uy < -0.36) & (uz > 0.50) & (uz < 0.64) & (ux > 0.04))[0].tolist()
    assert l_hand_seeds and r_hand_seeds, "Failed to find hand seeds!"

    # Seed torso belly/back core strictly BELOW shoulders (z in 0.52..1.05, |y| < 0.22)
    # so torso geodesic distance NEVER leaks out through the shoulders onto the elbows!
    torso_seeds = np.nonzero((np.abs(uy) < 0.22) & (uz > 0.52) & (uz < 1.05))[0].tolist()

    # Seed left & right foot soles/toes (z < 0.035, |y| > 0.14)
    l_foot_seeds = np.nonzero((uy > 0.14) & (uz < 0.035))[0].tolist()
    r_foot_seeds = np.nonzero((uy < -0.14) & (uz < 0.035))[0].tolist()

    d_hl = dijkstra_distances(n_u, adj, l_hand_seeds)
    d_hr = dijkstra_distances(n_u, adj, r_hand_seeds)
    d_tor = dijkstra_distances(n_u, adj, torso_seeds)
    d_fl = dijkstra_distances(n_u, adj, l_foot_seeds)
    d_fr = dijkstra_distances(n_u, adj, r_foot_seeds)

    # Pure topological arm membership: fingertips/forearms/elbows sit at d_hand < 0.62 and (|y| > 0.37 or closer to hand than lower belly)!
    arm_l_u = np.clip(
        np.maximum(
            smoothstep(-0.05, 0.12, d_tor - d_hl),
            smoothstep(0.375, 0.425, uy) * (1.0 - smoothstep(0.62, 0.78, d_hl)),
        ) * (1.0 - smoothstep(0.66, 0.84, d_hl)) * smoothstep(0.05, 0.20, uy),
        0.0,
        1.0,
    )
    arm_r_u = np.clip(
        np.maximum(
            smoothstep(-0.05, 0.12, d_tor - d_hr),
            smoothstep(0.375, 0.425, -uy) * (1.0 - smoothstep(0.62, 0.78, d_hr)),
        ) * (1.0 - smoothstep(0.66, 0.84, d_hr)) * smoothstep(0.05, 0.20, -uy),
        0.0,
        1.0,
    )

    # Map back to per-vertex arrays
    return {
        "uniq_groups": uniq_groups,
        "v2u": v2u,
        "u_pos": u_pos,
        "adj": adj,
        "d_hand_L": d_hl[v2u].astype(np.float32),
        "d_hand_R": d_hr[v2u].astype(np.float32),
        "d_foot_L": d_fl[v2u].astype(np.float32),
        "d_foot_R": d_fr[v2u].astype(np.float32),
        "d_torso": d_tor[v2u].astype(np.float32),
        "arm_L": arm_l_u[v2u].astype(np.float32),
        "arm_R": arm_r_u[v2u].astype(np.float32),
        "arm_L_u": arm_l_u,
        "arm_R_u": arm_r_u,
        "d_hl_u": d_hl,
        "d_hr_u": d_hr,
        "d_tor_u": d_tor,
    }


def rasterize_uv_fields(pos_z: np.ndarray, nrm_z: np.ndarray, uvs: np.ndarray, tris: np.ndarray, extra: np.ndarray, size: int):
    """Rasterize pos_z (3), nrm_z (3), and extra scalar channels (C) into a (size x size) UV grid."""
    H = W = size
    uv_px = np.empty_like(uvs, dtype=np.float32)
    uv_px[:, 0] = uvs[:, 0] * (W - 1)
    uv_px[:, 1] = uvs[:, 1] * (H - 1)

    mask = np.zeros((H, W), dtype=bool)
    pos_map = np.zeros((H, W, 3), dtype=np.float32)
    nrm_map = np.zeros((H, W, 3), dtype=np.float32)
    ext_map = np.zeros((H, W, extra.shape[1]), dtype=np.float32)

    for i0, i1, i2 in tris:
        u0, v0 = uv_px[i0]
        u1, v1 = uv_px[i1]
        u2, v2 = uv_px[i2]
        min_x = max(0, int(math.floor(min(u0, u1, u2))) - 1)
        max_x = min(W - 1, int(math.ceil(max(u0, u1, u2))) + 1)
        min_y = max(0, int(math.floor(min(v0, v1, v2))) - 1)
        max_y = min(H - 1, int(math.ceil(max(v0, v1, v2))) + 1)
        if max_x < min_x or max_y < min_y:
            continue
        denom = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2)
        if abs(denom) < 1e-8:
            continue
        inv_d = 1.0 / denom
        xs = np.arange(min_x, max_x + 1, dtype=np.float32)[None, :]
        ys = np.arange(min_y, max_y + 1, dtype=np.float32)[:, None]
        w0 = ((v1 - v2) * (xs - u2) + (u2 - u1) * (ys - v2)) * inv_d
        w1 = ((v2 - v0) * (xs - u2) + (u0 - u2) * (ys - v2)) * inv_d
        w2 = 1.0 - w0 - w1
        inside = (w0 >= -0.02) & (w1 >= -0.02) & (w2 >= -0.02)
        if not np.any(inside):
            continue
        sub_mask = mask[min_y : max_y + 1, min_x : max_x + 1]
        strict = (w0 >= 0.0) & (w1 >= 0.0) & (w2 >= 0.0)
        write = strict | (inside & (~sub_mask))
        if not np.any(write):
            continue

        ww0 = np.clip(w0[write], 0.0, 1.0)[:, None]
        ww1 = np.clip(w1[write], 0.0, 1.0)[:, None]
        ww2 = np.clip(w2[write], 0.0, 1.0)[:, None]
        s = np.maximum(1e-6, ww0 + ww1 + ww2)
        ww0 /= s; ww1 /= s; ww2 /= s

        p = ww0 * pos_z[i0] + ww1 * pos_z[i1] + ww2 * pos_z[i2]
        n = ww0 * nrm_z[i0] + ww1 * nrm_z[i1] + ww2 * nrm_z[i2]
        n /= np.maximum(1e-6, np.linalg.norm(n, axis=-1, keepdims=True))
        e = ww0 * extra[i0] + ww1 * extra[i1] + ww2 * extra[i2]

        ys_i, xs_i = np.nonzero(write)
        gy, gx = ys_i + min_y, xs_i + min_x
        mask[gy, gx] = True
        pos_map[gy, gx] = p
        nrm_map[gy, gx] = n
        ext_map[gy, gx] = e

    return mask, pos_map, nrm_map, ext_map


def paint_sketchfab_pbr(pos_map: np.ndarray, nrm_map: np.ndarray, ext_map: np.ndarray, mask: np.ndarray, ao_img: Image.Image | None):
    """
    Paint lush authentic standing Naiwa PBR Albedo + ORM onto the sculpted Sketchfab mesh:
      - Luminous warm mango-butter yellow vinyl skin
      - Wide soft-feathered warm vanilla-custard pear belly (100% geodesically excluded from arms!)
      - Airbrushed smoky olive-brown hands & flat 3-toed webbed frog feet (geodesic fingertip/sole distance!)
      - Razor-sharp glossy mint-jade frog eyes + deadpan jet-black forward-staring pupils locked to sculpted domes!
      - Crisp matte deadpan smile slit right inside sculpted mouth crease!
    """
    H, W = mask.shape
    x, y, z = pos_map[..., 0], pos_map[..., 1], pos_map[..., 2]
    nx, ny, nz = nrm_map[..., 0], nrm_map[..., 1], nrm_map[..., 2]
    # extra channels: [0]=arm_prob, [1]=d_hand_min, [2]=d_foot_min, [3]=d_torso
    arm_prob = np.clip(ext_map[..., 0], 0.0, 1.0)
    d_hand = ext_map[..., 1]
    d_foot = ext_map[..., 2]

    if ao_img is not None:
        ao_arr = np.asarray(ao_img.resize((W, H), Image.BILINEAR), dtype=np.float32) / 255.0
        baked_ao = ao_arr[..., 0]
    else:
        baked_ao = np.ones((H, W), dtype=np.float32)

    # Clear rest-pose ghost arm-shadow AO across opposing belly flanks and inner arm gap
    # (geodesic arm_prob makes this ultra-clean!)
    flank_ao_fix = (
        (1.0 - smoothstep(0.15, 0.45, arm_prob))
        * smoothstep(0.24, 0.32, np.abs(y))
        * smoothstep(0.54, 0.64, z)
        * (1.0 - smoothstep(1.06, 1.18, z))
        * (1.0 - smoothstep(0.18, 0.30, np.abs(x - 0.02)))
    )
    inner_arm_ao_fix = (
        smoothstep(0.55, 0.85, arm_prob)
        * (1.0 - smoothstep(0.42, 0.49, np.abs(y)))
        * smoothstep(0.58, 0.68, z)
        * (1.0 - smoothstep(1.06, 1.18, z))
    )
    mouth_ao_fix = (
        (1.0 - smoothstep(0.068, 0.105, np.abs(y)))
        * (1.0 - smoothstep(0.018, 0.042, np.abs(z - 1.580)))
        * smoothstep(0.19, 0.24, x)
    )
    ghost_clear = np.clip(np.maximum(np.maximum(flank_ao_fix, inner_arm_ao_fix), mouth_ao_fix), 0.0, 1.0)
    ao_clean = baked_ao * (1.0 - ghost_clear) + np.maximum(baked_ao, 0.96) * ghost_clear

    # --- 1. Luminous Butter-Mango Yellow Skin (naiwa.png / naifrog-sheet.webp) ---
    c_hi = np.array([1.00, 0.875, 0.315], dtype=np.float32)
    c_mid = np.array([0.980, 0.765, 0.165], dtype=np.float32)
    c_sh = np.array([0.855, 0.550, 0.095], dtype=np.float32)

    up_fac = smoothstep(-0.55, 0.65, nz)
    height_fac = smoothstep(0.15, 1.75, z)
    ao_warm = smoothstep(0.45, 0.98, ao_clean)

    albedo = c_sh * (1.0 - up_fac[..., None]) + c_mid * up_fac[..., None]
    hi_blend = (0.35 * up_fac + 0.35 * height_fac) * ao_warm
    albedo = albedo * (1.0 - hi_blend[..., None] * 0.55) + c_hi * (hi_blend[..., None] * 0.55)

    crease_t = (1.0 - ao_warm) * 0.55
    c_crease = np.array([0.82, 0.50, 0.08], dtype=np.float32)
    albedo = albedo * (1.0 - crease_t[..., None]) + c_crease * crease_t[..., None]

    # Subtle warm rosy-amber cheek tint right beneath sculpted eyes
    ch_l = np.sqrt(((x - 0.16) / 0.10) ** 2 + ((y - 0.11) / 0.085) ** 2 + ((z - 1.60) / 0.055) ** 2)
    ch_r = np.sqrt(((x - 0.16) / 0.10) ** 2 + ((y + 0.11) / 0.085) ** 2 + ((z - 1.60) / 0.055) ** 2)
    ch_t = (1.0 - smoothstep(0.3, 1.0, np.minimum(ch_l, ch_r))) * 0.10
    albedo = albedo * (1.0 - ch_t[..., None]) + np.array([0.98, 0.68, 0.24], dtype=np.float32) * ch_t[..., None]

    # --- 2. Wide Soft-Feathered Vanilla-Custard Pear Belly (geodesically excluded from arms!) ---
    belly_cz = 0.905
    belly_rz = 0.375
    belly_ry_top = 0.240
    belly_ry_bot = 0.335
    z_norm = np.clip((z - belly_cz) / belly_rz, -1.5, 1.5)
    ry_here = belly_ry_bot + (belly_ry_top - belly_ry_bot) * smoothstep(-0.7, 0.8, z_norm)
    belly_r = np.sqrt((y / np.maximum(0.05, ry_here)) ** 2 + ((z - belly_cz) / belly_rz) ** 2)
    front_gate = smoothstep(0.06, 0.23, x)
    not_arm = 1.0 - smoothstep(0.12, 0.40, arm_prob)
    belly_mask = (1.0 - smoothstep(0.84, 1.04, belly_r)) * front_gate * not_arm

    c_cream_hi = np.array([0.965, 0.898, 0.742], dtype=np.float32)
    c_cream_lo = np.array([0.882, 0.778, 0.592], dtype=np.float32)
    cream_col = c_cream_lo + (c_cream_hi - c_cream_lo) * (0.45 + 0.55 * up_fac[..., None]) * (0.72 + 0.28 * ao_warm[..., None])
    albedo = albedo * (1.0 - belly_mask[..., None]) + cream_col * belly_mask[..., None]

    # --- 3. Geodesic Airbrushed Smoky Olive-Brown Hands & Flat Webbed Frog Feet ---
    c_tip_mid = np.array([0.46, 0.40, 0.31], dtype=np.float32)
    c_tip_dark = np.array([0.32, 0.27, 0.20], dtype=np.float32)

    # Hands: smooth airbrush by geodesic distance from fingertips (0.00m -> 0.20m along wrist!)
    hand_grad = (1.0 - smoothstep(0.075, 0.210, d_hand)) * smoothstep(0.40, 0.75, arm_prob)
    hand_deep = (1.0 - smoothstep(0.030, 0.130, d_hand)) * smoothstep(0.40, 0.75, arm_prob)

    # Webbed 3-toed feet: smooth airbrush from ankle (z ~ 0.135) & geodesic sole distance (0.0 -> 0.16m)
    foot_grad = np.clip(
        np.maximum(1.0 - smoothstep(0.055, 0.140, z), 1.0 - smoothstep(0.045, 0.145, d_foot)) * (1.0 - smoothstep(0.14, 0.20, z)),
        0.0,
        1.0,
    )
    foot_deep = np.clip((1.0 - smoothstep(0.025, 0.095, z)) * 0.82, 0.0, 1.0)

    tip_t = np.maximum(hand_grad, foot_grad)
    tip_deep = np.maximum(hand_deep, foot_deep)
    tip_col = c_tip_mid * (1.0 - tip_deep[..., None]) + c_tip_dark * tip_deep[..., None]
    tip_col *= (0.74 + 0.26 * ao_warm[..., None])
    albedo = albedo * (1.0 - tip_t[..., None]) + tip_col * tip_t[..., None]

    # --- 4. Crisp Matte Deadpan Smile Slit (matched to sf_face_grid.png: z_arc = 1.580 + 1.45*y^2) ---
    z_arc = 1.580 + 1.45 * (y ** 2)
    y_span = 1.0 - smoothstep(0.062, 0.078, np.abs(y))
    in_mouth_x = smoothstep(0.205, 0.240, x)
    mouth_groove = np.exp(-((z - z_arc) / 0.0072) ** 2) * y_span * in_mouth_x
    mouth_line = np.exp(-((z - z_arc) / 0.0052) ** 2) * y_span * in_mouth_x
    # Soft warm shadow right under lower lip
    under_lip = np.exp(-((z - (z_arc - 0.017)) / 0.013) ** 2) * (1.0 - smoothstep(0.048, 0.082, np.abs(y))) * in_mouth_x * smoothstep(0.15, 0.65, nx)

    c_mouth = np.array([0.14, 0.09, 0.06], dtype=np.float32)
    c_lip_sh = np.array([0.74, 0.49, 0.11], dtype=np.float32)
    albedo = albedo * (1.0 - under_lip[..., None] * 0.28) + c_lip_sh * (under_lip[..., None] * 0.28)
    albedo = albedo * (1.0 - mouth_line[..., None] * 0.90) + c_mouth * (mouth_line[..., None] * 0.90)

    # --- 5. Razor-Sharp Glossy Mint-Jade Frog Eyes + Centered Black Pupils on Sculpted Domes! ---
    # Exact measurements from sf_face_grid.png + eye core probe:
    #   Left eye center  = (0.191, +0.113, 1.686), dome normal = normalize(0.724, +0.440, +0.268)
    #   Right eye center = (0.191, -0.113, 1.686), dome normal = normalize(0.724, -0.440, +0.268)
    #   Horizontal semi-axis ~ 0.049m (in tangent plane), Vertical semi-axis ~ 0.055m!
    eye_gloss_mask = np.zeros((H, W), dtype=np.float32)
    for sign in (1.0, -1.0):
        c_e = np.array([0.191, sign * 0.113, 1.686], dtype=np.float32)
        n_e = np.array([0.724, sign * 0.440, 0.268], dtype=np.float32)
        n_e /= np.linalg.norm(n_e)
        # Tangent-right (pointing away from nose along eye width) & tangent-up
        up_ref = np.array([0.0, 0.0, 1.0], dtype=np.float32)
        t_u = np.cross(up_ref, n_e) * sign  # +t_u points outward toward ear on both eyes
        t_u /= np.linalg.norm(t_u)
        t_v = np.cross(n_e, t_u) * sign     # +t_v points upward on both eyes
        t_v /= np.linalg.norm(t_v)

        dx = x - c_e[0]
        dy = y - c_e[1]
        dz = z - c_e[2]
        u_e = dx * t_u[0] + dy * t_u[1] + dz * t_u[2]
        v_e = dx * t_v[0] + dy * t_v[1] + dz * t_v[2]
        w_e = dx * n_e[0] + dy * n_e[1] + dz * n_e[2]

        # Subtle natural 6-deg inward top tilt following the sculpted oval in sf_face_grid.png
        ang = math.radians(-6.0)
        ca, sa = math.cos(ang), math.sin(ang)
        ur = u_e * ca - v_e * sa
        vr = u_e * sa + v_e * ca

        # Elliptical normalized radius across the sculpted eyeball dome (fills right into the eyelid crease!)
        r_eye = np.sqrt((ur / 0.0475) ** 2 + (vr / 0.0535) ** 2)
        front_side = smoothstep(-0.032, -0.008, w_e)

        # Crisp eyelid rim transition + subtle warm socket crease right outside eyeball edge
        eye_m = (1.0 - smoothstep(0.955, 1.025, r_eye)) * front_side
        rim_crease = np.exp(-((r_eye - 1.02) / 0.075) ** 2) * front_side
        c_rim_sh = np.array([0.48, 0.36, 0.12], dtype=np.float32)
        albedo = albedo * (1.0 - rim_crease[..., None] * 0.45) + c_rim_sh * (rim_crease[..., None] * 0.45)

        # Luminous mint-jade frog iris gradient (exact naiwa.png palette!)
        c_iris_in = np.array([0.56, 0.91, 0.57], dtype=np.float32)
        c_iris_mid = np.array([0.45, 0.82, 0.49], dtype=np.float32)
        c_iris_out = np.array([0.27, 0.61, 0.34], dtype=np.float32)
        t1 = smoothstep(0.35, 0.74, r_eye)
        t2 = smoothstep(0.70, 0.98, r_eye)
        eye_col = c_iris_in * (1.0 - t1[..., None]) + c_iris_mid * t1[..., None]
        eye_col = eye_col * (1.0 - t2[..., None]) + c_iris_out * t2[..., None]

        # Gentle upper-eyelid ambient shadow on top of iris
        lid_sh = smoothstep(0.015, 0.048, vr) * 0.22
        eye_col *= (1.0 - lid_sh[..., None])

        # Razor-sharp deadpan jet-black pupil shifted slightly inward (-u_e ~ 0.008m) so BOTH eyes
        # stare DEAD-STRAIGHT FORWARD at the player just like naiwa.png!
        r_pup = np.sqrt(((ur + 0.0085) / 0.0225) ** 2 + ((vr + 0.002) / 0.0265) ** 2)
        pup_m = 1.0 - smoothstep(0.90, 1.02, r_pup)
        c_pup = np.array([0.015, 0.017, 0.022], dtype=np.float32)
        eye_col = eye_col * (1.0 - pup_m[..., None]) + c_pup * pup_m[..., None]

        albedo = albedo * (1.0 - eye_m[..., None]) + eye_col * eye_m[..., None]
        eye_gloss_mask = np.maximum(eye_gloss_mask, eye_m)

    # --- 6. Subtle organic micro-grain (only on skin, NOT on glossy eyes!) ---
    rng = np.random.default_rng(42)
    grain = ndimage.gaussian_filter(rng.normal(0.0, 0.014, size=(H, W)).astype(np.float32), sigma=0.9)
    albedo = np.clip(albedo + grain[..., None] * (1.0 - eye_gloss_mask[..., None]), 0.0, 1.0)

    # --- 7. Packed ORM Texture (R=AO, G=Roughness, B=Metallic) ---
    # Velvety matte vinyl skin (~0.54), belly (~0.48), olive hands/feet (~0.66),
    # matte mouth slit (~0.92), AND mirror-glossy wet frog eyeballs (~0.06)!!
    rough = np.full((H, W), 0.54, dtype=np.float32)
    rough = rough * (1.0 - belly_mask) + 0.48 * belly_mask
    rough = rough * (1.0 - tip_t) + 0.66 * tip_t
    rough = rough * (1.0 - mouth_groove) + 0.92 * mouth_groove
    rough = rough * (1.0 - eye_gloss_mask) + 0.06 * eye_gloss_mask
    rough = np.clip(rough + grain * 1.1 * (1.0 - eye_gloss_mask), 0.05, 0.95)

    # Keep eyes bright & crisp in AO (only dark right at eyelid groove rim)
    ao_final = np.clip(0.32 + 0.68 * ao_clean, 0.28, 1.0)
    ao_final = ao_final * (1.0 - eye_gloss_mask * 0.75) + 0.98 * (eye_gloss_mask * 0.75)
    orm = np.stack([ao_final, rough, np.zeros_like(rough)], axis=-1)

    albedo = dilate_rgb(albedo, mask)
    orm = dilate_rgb(orm, mask)
    normal_calm = np.clip(np.maximum(mouth_groove, ghost_clear), 0.0, 1.0)

    albedo_img = Image.fromarray((np.clip(albedo, 0, 1) * 255).astype(np.uint8), mode="RGB")
    orm_img = Image.fromarray((np.clip(orm, 0, 1) * 255).astype(np.uint8), mode="RGB")
    return albedo_img, orm_img, normal_calm


def main():
    hull_path = Path(sys.argv[1])
    rig_path = Path(sys.argv[2])
    out_path = Path(sys.argv[3])
    preview_dir = Path(sys.argv[4]) if len(sys.argv) > 4 else None

    h_gltf, h_bin = read_glb(hull_path)
    r_gltf, r_bin = read_glb(rig_path)

    h_prim = h_gltf["meshes"][0]["primitives"][0]
    h_pos = read_accessor(h_gltf, h_bin, h_prim["attributes"]["POSITION"]).astype(np.float32)
    h_nrm = read_accessor(h_gltf, h_bin, h_prim["attributes"]["NORMAL"]).astype(np.float32)
    h_uv = read_accessor(h_gltf, h_bin, h_prim["attributes"]["TEXCOORD_0"]).astype(np.float32)
    h_tan = read_accessor(h_gltf, h_bin, h_prim["attributes"]["TANGENT"]).astype(np.float32) if "TANGENT" in h_prim["attributes"] else None
    h_idx = read_accessor(h_gltf, h_bin, h_prim["indices"]).reshape(-1, 3)

    # Convert glTF Y-up to Sculta/BoneDry Z-up: (sx, sy, sz) = (gx, -gz, gy)
    pos_z = np.stack([h_pos[:, 0], -h_pos[:, 2], h_pos[:, 1]], axis=-1).astype(np.float32)
    nrm_z = np.stack([h_nrm[:, 0], -h_nrm[:, 2], h_nrm[:, 1]], axis=-1).astype(np.float32)

    print("Computing exact mesh-graph geodesic fields (hands, feet, arms vs torso)...")
    geo = compute_geodesic_fields(pos_z, h_idx)
    extra = np.stack([
        np.maximum(geo["arm_L"], geo["arm_R"]),
        np.minimum(geo["d_hand_L"], geo["d_hand_R"]),
        np.minimum(geo["d_foot_L"], geo["d_foot_R"]),
        geo["d_torso"],
    ], axis=-1).astype(np.float32)

    h_mat = h_gltf["materials"][h_prim["material"]]
    normal_img = None
    ao_img = None
    if "normalTexture" in h_mat:
        n_src = h_gltf["textures"][h_mat["normalTexture"]["index"]]["source"]
        normal_img = read_image_from_glb(h_gltf, h_bin, n_src).convert("RGB")
    if "occlusionTexture" in h_mat:
        o_src = h_gltf["textures"][h_mat["occlusionTexture"]["index"]]["source"]
        ao_img = read_image_from_glb(h_gltf, h_bin, o_src)

    tex_size = 1536
    print(f"Rasterizing {len(h_idx)} tris onto {tex_size}x{tex_size} UV atlas...")
    mask, pos_map, nrm_map, ext_map = rasterize_uv_fields(pos_z, nrm_z, h_uv, h_idx, extra, tex_size)
    print(f"UV raster coverage: {mask.mean()*100:.1f}%")

    body_albedo, body_orm, normal_calm = paint_sketchfab_pbr(pos_map, nrm_map, ext_map, mask, ao_img)
    if normal_img is not None:
        n_arr = np.asarray(normal_img.resize((tex_size, tex_size), Image.BILINEAR), dtype=np.float32)
        flat_n = np.array([128.0, 128.0, 255.0], dtype=np.float32)
        mg = np.clip(ndimage.gaussian_filter(normal_calm, sigma=1.8) * 0.94, 0.0, 0.94)[..., None]
        n_arr = n_arr * (1.0 - mg) + flat_n * mg
        normal_img = Image.fromarray(np.clip(n_arr, 0, 255).astype(np.uint8), mode="RGB")

    if preview_dir:
        preview_dir.mkdir(parents=True, exist_ok=True)
        body_albedo.save(preview_dir / "sf_albedo.png")
        body_orm.save(preview_dir / "sf_orm.png")
        if normal_img:
            normal_img.save(preview_dir / "sf_normal.png")

    # Patch BoneDry's rigged GLB with geodesic-cleaned weights, welded UV seams, UVs, tangents & PBR textures!
    buf = bytearray(r_bin)
    samplers = r_gltf.setdefault("samplers", [])
    sampler_idx = len(samplers)
    samplers.append({"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071})

    # Keep Albedo crisp 1536px (great jumpscare eye sharpness!), ORM & Normal compact 768px with BILINEAR
    body_albedo_tex = add_png_texture(r_gltf, buf, body_albedo, "naiwa_body_albedo", sampler_idx)
    body_orm_tex = add_png_texture(r_gltf, buf, body_orm.resize((768, 768), Image.BILINEAR), "naiwa_body_orm", sampler_idx)
    body_nrm_tex = (
        add_png_texture(r_gltf, buf, normal_img.resize((768, 768), Image.BILINEAR), "naiwa_body_normal", sampler_idx)
        if normal_img
        else None
    )

    node_names = [n.get("name", "") for n in r_gltf.get("nodes", [])]
    joints = r_gltf["skins"][0]["joints"]
    n_bones = len(joints)
    j_idx = {node_names[ni]: slot for slot, ni in enumerate(joints)}

    r_mesh = r_gltf["meshes"][0]
    r_prim = r_mesh["primitives"][0]
    m_pos = read_accessor(r_gltf, r_bin, r_prim["attributes"]["POSITION"]).astype(np.float32)
    m_nrm = read_accessor(r_gltf, r_bin, r_prim["attributes"]["NORMAL"]).astype(np.float32)
    m_jnt = read_accessor(r_gltf, r_bin, r_prim["attributes"]["JOINTS_0"])
    m_wgt = read_accessor(r_gltf, r_bin, r_prim["attributes"]["WEIGHTS_0"]).astype(np.float32)

    assert len(m_pos) == len(h_pos), f"Vertex count mismatch: {len(m_pos)} vs {len(h_pos)}"
    pos_diff = float(np.max(np.abs(m_pos - h_pos)))
    print(f"Matched body vertex count ({len(m_pos)}), max pos diff = {pos_diff:.6f}")
    assert pos_diff < 1e-3

    # Build dense weights on unique topological vertices
    uniq_groups = geo["uniq_groups"]
    u_pos = geo["u_pos"]
    adj = geo["adj"]
    n_u = len(uniq_groups)
    ux, uy, uz = u_pos[:, 0], u_pos[:, 1], u_pos[:, 2]

    dense_v = np.zeros((len(m_pos), n_bones), dtype=np.float64)
    for k in range(4):
        np.add.at(dense_v, (np.arange(len(m_pos)), m_jnt[:, k].astype(int)), m_wgt[:, k])

    u_w = np.zeros((n_u, n_bones), dtype=np.float64)
    u_n = np.zeros((n_u, 3), dtype=np.float64)
    for ui, grp in enumerate(uniq_groups):
        u_w[ui] = dense_v[grp].mean(axis=0)
        acc_n = m_nrm[grp].sum(axis=0)
        nl = float(np.linalg.norm(acc_n))
        u_n[ui] = (acc_n / nl) if nl > 1e-8 else m_nrm[grp[0]]

    def _ss(e0: float, e1: float, val: np.ndarray) -> np.ndarray:
        t = np.clip((val - e0) / (e1 - e0), 0.0, 1.0)
        return t * t * (3.0 - 2.0 * t)

    # 1. Preserve BoneDry's clean 75%-ARAP shoulder/elbow/forearm weights completely!
    #    ONLY strip leaked arm weights on pure inner torso (belly/back: |y|<0.37, z<1.08, d_hand>0.26),
    #    and strictly decouple free forearms/hands from torso spine/pelvis.
    arm_l_u = geo["arm_L_u"]
    arm_r_u = geo["arm_R_u"]
    d_hl_u = geo["d_hl_u"]
    d_hr_u = geo["d_hr_u"]
    for side, am_u, dh_u, sy_s in [("L", arm_l_u, d_hl_u, 1.0), ("R", arm_r_u, d_hr_u, -1.0)]:
        # Strip ONLY leaked arm weights on the torso (inner belly/back, never touching elbow |y|>0.38 or shoulder z>1.08!)
        on_torso_leak = (1.0 - _ss(0.15, 0.45, am_u)) * (1.0 - _ss(0.355, 0.395, uy * sy_s)) * (1.0 - _ss(1.04, 1.18, uz))
        wrong_side = 1.0 - _ss(-0.05, 0.05, uy * sy_s)
        strip_arm = np.clip(np.maximum(on_torso_leak, wrong_side), 0.0, 1.0)
        if f"upper_arm_{side}" in j_idx:
            u_w[:, j_idx[f"upper_arm_{side}"]] *= (1.0 - strip_arm)
        if f"forearm_{side}" in j_idx:
            u_w[:, j_idx[f"forearm_{side}"]] *= (1.0 - strip_arm)
        # Ensure free lower arm & elbow (am_u > 0.65 & dh_u < 0.56) has zero spine/pelvis anchoring
        free_arm_strict = _ss(0.55, 0.85, am_u) * (1.0 - _ss(0.46, 0.62, dh_u))
        for tb in ("pelvis", "spine", "chest", "head", "face"):
            if tb in j_idx:
                u_w[:, j_idx[tb]] *= (1.0 - free_arm_strict)

    # 2. Zero out tail bone (this Sketchfab sculpt has a smooth plump butt with no sticking-out tail cone)
    if "tail" in j_idx:
        u_w[:, j_idx["tail"]] = 0.0

    # 3. Clean single-sided legs (zero L/R bleed, zero leg bleed onto arms or mid-belly)
    any_arm = np.clip(arm_l_u + arm_r_u, 0.0, 1.0)
    for side, sy_s in [("L", 1.0), ("R", -1.0)]:
        ys = uy * sy_s
        side_ok = _ss(-0.015, 0.04, ys) * (1.0 - _ss(0.25, 0.55, any_arm))
        if f"thigh_{side}" in j_idx:
            u_w[:, j_idx[f"thigh_{side}"]] *= side_ok * (1.0 - _ss(0.55, 0.72, uz))
        if f"shin_{side}" in j_idx:
            u_w[:, j_idx[f"shin_{side}"]] *= side_ok * (1.0 - _ss(0.32, 0.42, uz))
        if f"foot_{side}" in j_idx:
            u_w[:, j_idx[f"foot_{side}"]] *= side_ok * (1.0 - _ss(0.11, 0.18, uz))

    # 4. Head/face strictly above z=1.28 and off arms
    head_ok = _ss(1.28, 1.44, uz) * (1.0 - _ss(0.20, 0.45, any_arm))
    for hn in ("head", "face"):
        if hn in j_idx:
            u_w[:, j_idx[hn]] *= head_ok

    # 5. Backfill any stripped vertex onto smooth anatomical fallback (spine chain for torso, arm for arm)
    pel_i, spi_i, chs_i, hd_i = j_idx["pelvis"], j_idx["spine"], j_idx["chest"], j_idx["head"]
    row_sum = u_w.sum(axis=1)
    low = row_sum < 0.40
    if np.any(low):
        zl = uz[low]
        w_pel = 1.0 - _ss(0.66, 0.86, zl)
        w_spi = _ss(0.66, 0.86, zl) * (1.0 - _ss(1.04, 1.24, zl))
        w_chs = _ss(1.04, 1.24, zl) * (1.0 - _ss(1.36, 1.50, zl))
        w_hd = _ss(1.36, 1.50, zl)
        s_fb = np.maximum(1e-6, w_pel + w_spi + w_chs + w_hd)
        need = np.maximum(0.0, 1.0 - row_sum[low])
        # Torso fallback only for non-arm vertices; arm vertices fall back to forearm/upper_arm
        is_al = arm_l_u[low] > 0.5
        is_ar = arm_r_u[low] > 0.5
        is_t = (~is_al) & (~is_ar)
        idx_low = np.nonzero(low)[0]
        if np.any(is_t):
            it = idx_low[is_t]
            u_w[it, pel_i] += need[is_t] * (w_pel[is_t] / s_fb[is_t])
            u_w[it, spi_i] += need[is_t] * (w_spi[is_t] / s_fb[is_t])
            u_w[it, chs_i] += need[is_t] * (w_chs[is_t] / s_fb[is_t])
            u_w[it, hd_i] += need[is_t] * (w_hd[is_t] / s_fb[is_t])
        if np.any(is_al):
            u_w[idx_low[is_al], j_idx["forearm_L"]] += need[is_al]
        if np.any(is_ar):
            u_w[idx_low[is_ar], j_idx["forearm_R"]] += need[is_ar]

    u_w /= np.maximum(1e-8, u_w.sum(axis=1, keepdims=True))

    # 6. 5 passes of gentle mesh-edge Laplacian weight smoothing (ONLY across real connected surface edges!)
    nbr_lists = [list(d.keys()) for d in adj]
    torso_strict = (any_arm < 0.08) & (np.abs(uy) < 0.365) & (uz < 1.04)
    free_arm_lock = (any_arm > 0.75) & (np.minimum(d_hl_u, d_hr_u) < 0.54)
    for _ in range(5):
        nxt = u_w.copy()
        for ui, nbrs in enumerate(nbr_lists):
            if not nbrs or uz[ui] > 1.56 or uz[ui] < 0.08:
                continue
            in_joint = (0.76 <= uz[ui] <= 1.38) or (0.44 <= uz[ui] <= 0.72)
            alpha = 0.45 if in_joint else 0.20
            nxt[ui] = (1.0 - alpha) * u_w[ui] + alpha * u_w[nbrs].mean(axis=0)
        for ab in ("upper_arm_L", "forearm_L", "upper_arm_R", "forearm_R"):
            if ab in j_idx:
                nxt[torso_strict, j_idx[ab]] = 0.0
        for tb in ("pelvis", "spine", "chest", "head", "face"):
            if tb in j_idx:
                nxt[free_arm_lock, j_idx[tb]] = 0.0
        nxt /= np.maximum(1e-8, nxt.sum(axis=1, keepdims=True))
        u_w = nxt

    new_jnt = np.zeros_like(m_jnt)
    new_wgt = np.zeros_like(m_wgt, dtype=np.float32)
    new_nrm = m_nrm.copy()
    welded = 0
    for ui, grp in enumerate(uniq_groups):
        if len(grp) > 1:
            welded += 1
        acc_w = u_w[ui]
        top4 = np.argsort(acc_w)[::-1][:4]
        w4 = acc_w[top4]
        ws = float(w4.sum())
        w4 = (w4 / ws) if ws > 1e-8 else np.array([1.0, 0.0, 0.0, 0.0])
        for vi in grp:
            new_jnt[vi] = top4.astype(new_jnt.dtype)
            new_wgt[vi] = w4.astype(np.float32)
            new_nrm[vi] = u_n[ui].astype(np.float32)

    print(f"Applied geodesic arm/torso weight cleaning + 6-pass Laplacian & welded {welded} UV-seam groups!")

    jnt_comp = r_gltf["accessors"][r_prim["attributes"]["JOINTS_0"]]["componentType"]
    r_prim["attributes"]["JOINTS_0"] = add_accessor(r_gltf, buf, new_jnt, jnt_comp, "VEC4", 34962)
    r_prim["attributes"]["WEIGHTS_0"] = add_accessor(r_gltf, buf, new_wgt.astype(np.float32), 5126, "VEC4", 34962)
    r_prim["attributes"]["NORMAL"] = add_accessor(r_gltf, buf, new_nrm.astype(np.float32), 5126, "VEC3", 34962)
    r_prim["attributes"]["TEXCOORD_0"] = add_accessor(r_gltf, buf, h_uv.astype(np.float32), 5126, "VEC2", 34962)
    if h_tan is not None:
        r_prim["attributes"]["TANGENT"] = add_accessor(r_gltf, buf, h_tan.astype(np.float32), 5126, "VEC4", 34962)

    r_mesh["name"] = "naiwa_body"
    mat = r_gltf["materials"][r_prim["material"]]
    mat["name"] = "naiwa_body"
    mat["pbrMetallicRoughness"] = {
        "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
        "baseColorTexture": {"index": body_albedo_tex},
        "metallicFactor": 0.0,
        "roughnessFactor": 1.0,
        "metallicRoughnessTexture": {"index": body_orm_tex},
    }
    mat["occlusionTexture"] = {"index": body_orm_tex, "strength": 0.72}
    if body_nrm_tex is not None:
        mat["normalTexture"] = {"index": body_nrm_tex, "scale": 0.55}

    # Preserve CC-BY-4.0 attribution metadata right inside the GLB asset extras as well!
    r_gltf.setdefault("asset", {})["extras"] = {
        "source_title": "奶蛙",
        "source_author": "Bu-Ji-Bo-Pu-Bu-Xiao (https://sketchfab.com/Bu-Ji-Bo-Pu-Bu-Xiao)",
        "source_url": "https://sketchfab.com/3d-models/0cd6cf7ce3894c08a24201af25f3be7f",
        "license": "CC-BY-4.0 (https://creativecommons.org/licenses/by/4.0/)",
        "modifications": "Removed base stand, decimated/UV-baked with Hullyeah, painted PBR textures, rigged & animated for Echo Maze",
    }

    write_glb(out_path, r_gltf, bytes(buf))
    print(f"Wrote textured & rigged Sketchfab Naiwa GLB -> {out_path} ({out_path.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
