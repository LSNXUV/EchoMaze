"""
Paint seamless 3D-space PBR Albedo + Roughness/ORM textures onto Hullyeah's UV atlas
and merge UVs, Tangents, Normal/ORM/Albedo textures back into BoneDry's skinned animated GLB.

Requires only stdlib + numpy + scipy + PIL.
"""
from __future__ import annotations
import io
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage


def read_glb(path: Path):
    data = path.read_bytes()
    magic, version, length = struct.unpack_from("<4sII", data, 0)
    assert magic == b"glTF" and version == 2, f"Not GLB v2: {path}"
    offset = 12
    gltf_json = None
    bin_chunk = b""
    while offset < len(data):
        chunk_len, chunk_type = struct.unpack_from("<I4s", data, offset)
        offset += 8
        chunk_data = data[offset : offset + chunk_len]
        offset += chunk_len
        if chunk_type == b"JSON":
            gltf_json = json.loads(chunk_data.decode("utf-8"))
        elif chunk_type == b"BIN\x00":
            bin_chunk = chunk_data
    return gltf_json, bin_chunk


def write_glb(path: Path, gltf_json: dict, bin_chunk: bytes):
    # Pad BIN to 4 bytes with 0x00
    bin_pad = (4 - (len(bin_chunk) % 4)) % 4
    bin_bytes = bin_chunk + (b"\x00" * bin_pad)
    if gltf_json.get("buffers"):
        gltf_json["buffers"][0]["byteLength"] = len(bin_bytes)

    json_bytes = json.dumps(gltf_json, separators=(",", ":")).encode("utf-8")
    json_pad = (4 - (len(json_bytes) % 4)) % 4
    json_bytes += b" " * json_pad

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_bytes)
    header = struct.pack("<4sII", b"glTF", 2, total_len)
    j_hdr = struct.pack("<I4s", len(json_bytes), b"JSON")
    b_hdr = struct.pack("<I4s", len(bin_bytes), b"BIN\x00")
    path.write_bytes(header + j_hdr + json_bytes + b_hdr + bin_bytes)


COMPONENT_DTYPES = {
    5120: np.int8,
    5121: np.uint8,
    5122: np.int16,
    5123: np.uint16,
    5125: np.uint32,
    5126: np.float32,
}
TYPE_COUNTS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def read_accessor(gltf: dict, bin_data: bytes, acc_idx: int) -> np.ndarray:
    acc = gltf["accessors"][acc_idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    dtype = COMPONENT_DTYPES[acc["componentType"]]
    ncomp = TYPE_COUNTS[acc["type"]]
    offset = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride")
    count = acc["count"]
    elem_bytes = np.dtype(dtype).itemsize * ncomp
    if not stride or stride == elem_bytes:
        arr = np.frombuffer(bin_data, dtype=dtype, count=count * ncomp, offset=offset)
        return arr.reshape(count, ncomp).copy() if ncomp > 1 else arr.copy()
    out = np.empty((count, ncomp), dtype=dtype)
    for i in range(count):
        off = offset + i * stride
        out[i] = np.frombuffer(bin_data, dtype=dtype, count=ncomp, offset=off)
    return out if ncomp > 1 else out.reshape(count)


def read_image_from_glb(gltf: dict, bin_data: bytes, img_idx: int) -> Image.Image:
    im_def = gltf["images"][img_idx]
    bv = gltf["bufferViews"][im_def["bufferView"]]
    off = bv.get("byteOffset", 0)
    raw = bin_data[off : off + bv["byteLength"]]
    return Image.open(io.BytesIO(raw)).convert("RGBA")


def smoothstep(edge0, edge1, x):
    if isinstance(edge0, (int, float)) and isinstance(edge1, (int, float)) and edge0 > edge1:
        t = np.clip((edge0 - x) / max(1e-8, edge0 - edge1), 0.0, 1.0)
    else:
        t = np.clip((x - edge0) / np.maximum(1e-8, edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def rasterize_uv_attributes(positions: np.ndarray, normals: np.ndarray, uvs: np.ndarray, indices: np.ndarray, size: int):
    """
    Rasterize mesh triangles into a (size x size) UV grid, returning:
      mask: (H, W) bool
      pos_map: (H, W, 3) float32 in Z-up meters (converted from glTF Y-up)
      nrm_map: (H, W, 3) float32 in Z-up
    Note: glTF is Y-up (+X right/forward? Wait: Sculta Z-up (x,y,z) -> glTF Y-up (x, z, -y)).
    We convert back to Sculta Z-up: sx = gx, sy = -gz, sz = gy so painting coords match .sculta 1:1!
    """
    H = W = size
    # Convert glTF Y-up to Sculta Z-up: (sx, sy, sz) = (gx, -gz, gy)
    pos_z = np.stack([positions[:, 0], -positions[:, 2], positions[:, 1]], axis=-1).astype(np.float32)
    nrm_z = np.stack([normals[:, 0], -normals[:, 2], normals[:, 1]], axis=-1).astype(np.float32)

    tris = indices.reshape(-1, 3)
    uv_px = np.empty_like(uvs, dtype=np.float32)
    uv_px[:, 0] = uvs[:, 0] * (W - 1)
    uv_px[:, 1] = uvs[:, 1] * (H - 1)  # glTF UV v=0 is top of image (PIL y=0)

    mask = np.zeros((H, W), dtype=bool)
    pos_map = np.zeros((H, W, 3), dtype=np.float32)
    nrm_map = np.zeros((H, W, 3), dtype=np.float32)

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
        inv_denom = 1.0 / denom

        xs = np.arange(min_x, max_x + 1, dtype=np.float32)[None, :]
        ys = np.arange(min_y, max_y + 1, dtype=np.float32)[:, None]

        w0 = ((v1 - v2) * (xs - u2) + (u2 - u1) * (ys - v2)) * inv_denom
        w1 = ((v2 - v0) * (xs - u2) + (u0 - u2) * (ys - v2)) * inv_denom
        w2 = 1.0 - w0 - w1

        inside = (w0 >= -0.02) & (w1 >= -0.02) & (w2 >= -0.02)
        if not np.any(inside):
            continue

        sub_mask = mask[min_y : max_y + 1, min_x : max_x + 1]
        # Prefer interior hits over slight-margin hits
        strict = (w0 >= 0.0) & (w1 >= 0.0) & (w2 >= 0.0)
        write = strict | (inside & (~sub_mask))
        if not np.any(write):
            continue

        ww0 = np.clip(w0[write], 0.0, 1.0)[:, None]
        ww1 = np.clip(w1[write], 0.0, 1.0)[:, None]
        ww2 = np.clip(w2[write], 0.0, 1.0)[:, None]
        s = np.maximum(1e-6, ww0 + ww1 + ww2)
        ww0 /= s
        ww1 /= s
        ww2 /= s

        p = ww0 * pos_z[i0] + ww1 * pos_z[i1] + ww2 * pos_z[i2]
        n = ww0 * nrm_z[i0] + ww1 * nrm_z[i1] + ww2 * nrm_z[i2]
        n_len = np.maximum(1e-6, np.linalg.norm(n, axis=-1, keepdims=True))
        n /= n_len

        ys_i, xs_i = np.nonzero(write)
        gy = ys_i + min_y
        gx = xs_i + min_x
        mask[gy, gx] = True
        pos_map[gy, gx] = p
        nrm_map[gy, gx] = n

    return mask, pos_map, nrm_map


def dilate_rgb(img_f: np.ndarray, mask: np.ndarray, iters: int = 12) -> np.ndarray:
    """Nearest-neighbor UV gutter dilation so mipmaps never bleed black seams."""
    out = img_f.copy()
    if np.all(mask):
        return out
    _, indices = ndimage.distance_transform_edt(~mask, return_indices=True)
    # Only fill within gutter radius (~16px) or everywhere cleanly
    filled = out[indices[0], indices[1]]
    return np.where(mask[..., None], out, filled)


def paint_body_textures(pos_map: np.ndarray, nrm_map: np.ndarray, mask: np.ndarray, ao_img: Image.Image | None, cfg: dict):
    """
    Paint high-res PBR Albedo (sRGB 0..1) and ORM (R=AO, G=Roughness, B=Metallic)
    matched directly to real standing Naiwa (naiwa.png + naifrog-sheet.webp).
    """
    H, W = mask.shape
    x = pos_map[..., 0]
    y = pos_map[..., 1]
    z = pos_map[..., 2]
    nx = nrm_map[..., 0]
    ny = nrm_map[..., 1]
    nz = nrm_map[..., 2]

    # Baked AO from Hullyeah (or fallback 1.0)
    if ao_img is not None:
        ao_arr = np.asarray(ao_img.resize((W, H), Image.BILINEAR), dtype=np.float32) / 255.0
        baked_ao = ao_arr[..., 0]
    else:
        baked_ao = np.ones((H, W), dtype=np.float32)

    # CRITICAL ANIMATION POLISH: Because arms hang close beside the sleek torso in rest pose,
    # Hullyeah's SDF AO bakes an arm-shaped shadow onto the belly flanks (and vice versa on the inner arm).
    # When the arms swing in walk/run/jumpscare, that baked shadow would look like a ghost flap on the belly!
    # Lift baked_ao smoothly across the opposing belly-flank and inner-arm gap surfaces while keeping rich AO
    # in static crevices (eye sockets, fingers/toes, groin, neck).
    flank_ao_fix = (
        smoothstep(0.24, 0.30, np.abs(y))
        * (1.0 - smoothstep(0.355, 0.385, np.abs(y)))
        * smoothstep(0.58, 0.66, z)
        * (1.0 - smoothstep(1.08, 1.18, z))
        * (1.0 - smoothstep(0.20, 0.30, np.abs(x - 0.03)))
    )
    inner_arm_ao_fix = (
        smoothstep(0.375, 0.405, np.abs(y))
        * (1.0 - smoothstep(0.46, 0.50, np.abs(y)))
        * smoothstep(0.62, 0.70, z)
        * (1.0 - smoothstep(1.10, 1.20, z))
    )
    # Also calm noisy triangle-level SDF AO right around the mouth crease so close-up jumpscare
    # gets a silky clean analytical smile + soft under-lip shadow with zero blotchy AO speckles!
    mouth_ao_fix = (
        (1.0 - smoothstep(0.08, 0.12, np.abs(y)))
        * (1.0 - smoothstep(0.025, 0.050, np.abs(z - cfg.get("mouth_z", 1.562))))
        * smoothstep(0.20, 0.26, x)
    )
    ghost_ao_clear = np.clip(np.maximum(np.maximum(flank_ao_fix, inner_arm_ao_fix), mouth_ao_fix), 0.0, 1.0)
    baked_ao = baked_ao * (1.0 - ghost_ao_clear) + np.maximum(baked_ao, 0.96) * ghost_ao_clear

    # --- 1. Base luminous butter-mango yellow skin with warm golden-amber subsurface warmth ---
    # Matched directly to naiwa.png & naifrog-sheet.webp under ACES Filmic tone mapping
    c_hi = np.array([1.00, 0.870, 0.310], dtype=np.float32)
    c_mid = np.array([0.980, 0.760, 0.160], dtype=np.float32)
    c_sh = np.array([0.855, 0.545, 0.095], dtype=np.float32)

    # Soft vertical + normal-Z + AO warmth modulation
    up_fac = smoothstep(-0.55, 0.65, nz)
    height_fac = smoothstep(0.15, 1.75, z)
    ao_warm = smoothstep(0.45, 0.98, baked_ao)

    albedo = c_sh * (1.0 - up_fac[..., None]) + c_mid * up_fac[..., None]
    hi_blend = (0.35 * up_fac + 0.35 * height_fac) * ao_warm
    albedo = albedo * (1.0 - hi_blend[..., None] * 0.55) + c_hi * (hi_blend[..., None] * 0.55)

    # Warm orange-gold tint in deep creases (armpits, groin, chin-neck fold) via AO
    crease_t = (1.0 - ao_warm) * 0.62
    c_crease = np.array([0.82, 0.49, 0.08], dtype=np.float32)
    albedo = albedo * (1.0 - crease_t[..., None]) + c_crease * crease_t[..., None]

    # Subtle cheek warmth right below eyes (v6.2 fuller head proportions)
    cheek_d_l = np.sqrt(((x - 0.160) / 0.105) ** 2 + ((y - 0.128) / 0.092) ** 2 + ((z - 1.595) / 0.060) ** 2)
    cheek_d_r = np.sqrt(((x - 0.160) / 0.105) ** 2 + ((y + 0.128) / 0.092) ** 2 + ((z - 1.595) / 0.060) ** 2)
    cheek_t = (1.0 - smoothstep(0.3, 1.0, np.minimum(cheek_d_l, cheek_d_r))) * 0.12
    c_cheek = np.array([0.98, 0.68, 0.24], dtype=np.float32)
    albedo = albedo * (1.0 - cheek_t[..., None]) + c_cheek * cheek_t[..., None]

    # --- 2. Tall smooth feathered Egg-Shaped Cream Belly (100% flush!) ---
    # Matched to naifrog-sheet.webp Row 1 on v6.2 short-neck high-chest pear torso (z ~ 0.58..1.35)
    belly_cz = cfg.get("belly_cz", 0.960)
    belly_rz = cfg.get("belly_rz", 0.380)
    belly_ry_top = cfg.get("belly_ry_top", 0.220)
    belly_ry_bot = cfg.get("belly_ry_bot", 0.285)
    # Pear-tapered horizontal radius along belly height (smooth 3D ellipsoid mask, zero wavy normal edge!)
    z_norm = np.clip((z - belly_cz) / belly_rz, -1.5, 1.5)
    ry_here = belly_ry_bot + (belly_ry_top - belly_ry_bot) * smoothstep(-0.7, 0.8, z_norm)
    belly_r = np.sqrt((y / np.maximum(0.05, ry_here)) ** 2 + ((z - belly_cz) / belly_rz) ** 2)
    # Silky front-half spatial gate (smooth wrap across the pear curve with no side kink)
    front_gate = smoothstep(0.06, 0.22, x)
    # Exclude arms cleanly (v6.2 belly half-width ~0.34, inner arm ~0.39)
    arm_excl = 1.0 - smoothstep(0.315, 0.365, np.abs(y))
    belly_mask = (1.0 - smoothstep(0.84, 1.04, belly_r)) * front_gate * arm_excl

    # Warm soft vanilla-custard cream matching naiwa.png & naifrog-sheet (not stark paper white!)
    c_cream_hi = np.array([0.962, 0.892, 0.728], dtype=np.float32)
    c_cream_lo = np.array([0.875, 0.768, 0.578], dtype=np.float32)
    cream_col = c_cream_lo + (c_cream_hi - c_cream_lo) * (0.45 + 0.55 * up_fac[..., None]) * (0.7 + 0.3 * ao_warm[..., None])
    albedo = albedo * (1.0 - belly_mask[..., None]) + cream_col * belly_mask[..., None]

    # --- 3. Seamless Airbrushed Smoky Olive-Taupe Hands & Feet (naiwa.png / naifrog-sheet!) ---
    c_tip_mid = np.array([0.48, 0.43, 0.34], dtype=np.float32)
    c_tip_dark = np.array([0.34, 0.30, 0.23], dtype=np.float32)

    # Hands (v6.2): arms sit at |y| > 0.36, smooth airbrush starting around wrist z ~ 0.84 down to fingertips z ~ 0.64
    is_arm = smoothstep(0.355, 0.398, np.abs(y)) * smoothstep(0.56, 0.63, z) * (1.0 - smoothstep(0.89, 0.98, z))
    hand_grad = (1.0 - smoothstep(0.695, 0.835, z)) * is_arm
    hand_deep = (1.0 - smoothstep(0.650, 0.750, z)) * is_arm

    # Feet (v6.2): sit low z < 0.15, smooth airbrush from ankle z ~ 0.145 down to sole/toes z ~ 0.03
    foot_grad = (1.0 - smoothstep(0.055, 0.148, z)) * smoothstep(0.06, 0.11, np.abs(y))
    # Stronger darken toward forward toe tips (x > 0.08)
    toe_front = smoothstep(0.05, 0.16, x) * (1.0 - smoothstep(0.055, 0.13, z))
    foot_grad = np.clip(foot_grad * 0.88 + toe_front * 0.38, 0.0, 1.0)
    foot_deep = np.clip((1.0 - smoothstep(0.02, 0.080, z)) * 0.6 + toe_front * 0.5, 0.0, 1.0)

    tip_t = np.maximum(hand_grad, foot_grad)
    tip_deep = np.maximum(hand_deep, foot_deep)
    tip_col = c_tip_mid * (1.0 - tip_deep[..., None]) + c_tip_dark * tip_deep[..., None]
    # Darken slightly in inter-finger / inter-toe AO crevices
    tip_col *= (0.72 + 0.28 * ao_warm[..., None])
    albedo = albedo * (1.0 - tip_t[..., None]) + tip_col * tip_t[..., None]

    # --- 4. Soft Mouth Crease & Under-Lip Shadow (exact naiwa.png expression!) ---
    mz = cfg.get("mouth_z", 1.562)
    # Distance to the curved smile arc z_arc(y) = mz + 1.55 * y^2
    z_arc = mz + 1.55 * (y ** 2)
    y_span = 1.0 - smoothstep(0.078, 0.104, np.abs(y))
    in_front_face = smoothstep(0.20, 0.26, x) * smoothstep(0.10, 0.55, nx)
    # Cover the entire recessed mouth cavity cleanly so no bright yellow crease glints show inside
    mouth_groove = np.exp(-((z - z_arc) / 0.0115) ** 2) * y_span * smoothstep(0.20, 0.26, x)
    mouth_line = np.exp(-((z - z_arc) / 0.0085) ** 2) * y_span * in_front_face
    # Soft warm shadow directly beneath lower lip (signature naiwa.png look!)
    under_lip = np.exp(-((z - (z_arc - 0.015)) / 0.016) ** 2) * (1.0 - smoothstep(0.056, 0.096, np.abs(y))) * in_front_face

    c_mouth = np.array([0.20, 0.13, 0.08], dtype=np.float32)
    c_lip_sh = np.array([0.74, 0.49, 0.11], dtype=np.float32)
    albedo = albedo * (1.0 - under_lip[..., None] * 0.34) + c_lip_sh * (under_lip[..., None] * 0.34)
    mouth_blend = np.clip(np.maximum(mouth_line * 0.88, mouth_groove * 0.72), 0.0, 0.90)
    albedo = albedo * (1.0 - mouth_blend[..., None]) + c_mouth * mouth_blend[..., None]

    # --- 5. Soft Eye-Socket Rim Warm Shading ---
    ex = cfg.get("eye_x", 0.177)
    ey = cfg.get("eye_y", 0.144)
    ez = cfg.get("eye_z", 1.676)
    d_eye_l = np.sqrt(((x - ex) / 0.85) ** 2 + (y - ey) ** 2 + ((z - ez) / 1.10) ** 2)
    d_eye_r = np.sqrt(((x - ex) / 0.85) ** 2 + (y + ey) ** 2 + ((z - ez) / 1.10) ** 2)
    d_eye = np.minimum(d_eye_l, d_eye_r)
    socket_sh = (1.0 - smoothstep(0.056, 0.076, d_eye)) * smoothstep(0.11, 0.18, x)
    c_sock = np.array([0.76, 0.56, 0.14], dtype=np.float32)
    albedo = albedo * (1.0 - socket_sh[..., None] * 0.38) + c_sock * (socket_sh[..., None] * 0.38)

    # --- 6. Subtle organic micro-grain (breaks flat CG plastic look) ---
    rng = np.random.default_rng(42)
    grain = ndimage.gaussian_filter(rng.normal(0.0, 0.016, size=(H, W)).astype(np.float32), sigma=0.8)
    albedo = np.clip(albedo + grain[..., None], 0.0, 1.0)

    # --- 7. Packed ORM Texture (R=AO, G=Roughness, B=Metallic) ---
    # Soft matte velvety vinyl skin (~0.56), slightly smoother face/belly (~0.48), drier toes/hands (~0.68),
    # and pure matte (~0.92) inside the mouth crease so close-up jumpscare never catches lip glints!
    rough = np.full((H, W), 0.56, dtype=np.float32)
    rough = rough * (1.0 - belly_mask) + 0.50 * belly_mask
    rough = rough * (1.0 - tip_t) + 0.68 * tip_t
    rough = rough * (1.0 - mouth_groove) + 0.92 * mouth_groove
    rough = np.clip(rough + grain * 1.4, 0.35, 0.95)

    ao_final = np.clip(0.28 + 0.72 * baked_ao, 0.25, 1.0)
    orm = np.stack([ao_final, rough, np.zeros_like(rough)], axis=-1)

    # Dilate gutters so mipmaps stay 100% seam-free
    albedo = dilate_rgb(albedo, mask)
    orm = dilate_rgb(orm, mask)

    albedo_img = Image.fromarray((np.clip(albedo, 0, 1) * 255).astype(np.uint8), mode="RGB")
    orm_img = Image.fromarray((np.clip(orm, 0, 1) * 255).astype(np.uint8), mode="RGB")
    normal_calm = np.clip(np.maximum(mouth_groove, ghost_ao_clear), 0.0, 1.0)
    return albedo_img, orm_img, normal_calm


def paint_eye_texture(size: int = 512) -> Image.Image:
    """
    Paint a lush glossy mint-jade frog eye texture (used with planar front-projection UV on eyeballs):
    centered jet-black pupil, luminous jade-mint iris gradient, darker outer limbal ring,
    and subtle upper-eyelid ambient shadow.
    """
    H = W = size
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    # u, v in [-1, 1], center (0, 0) is straight forward (+X)
    u = (xx / (W - 1)) * 2.0 - 1.0
    v = (yy / (H - 1)) * 2.0 - 1.0  # -1 top, +1 bottom
    r = np.sqrt(u * u + v * v)

    # Iris gradient matched to naiwa.png: luminous soft mint-jade center -> richer green outer rim
    c_inner = np.array([0.55, 0.90, 0.56], dtype=np.float32)  # #8CE68F
    c_mid = np.array([0.45, 0.82, 0.49], dtype=np.float32)    # #73D17D
    c_rim = np.array([0.29, 0.63, 0.36], dtype=np.float32)    # #4AA15C

    t1 = smoothstep(0.38, 0.76, r)
    t2 = smoothstep(0.72, 0.98, r)
    col = c_inner * (1.0 - t1[..., None]) + c_mid * t1[..., None]
    col = col * (1.0 - t2[..., None]) + c_rim * t2[..., None]

    # Soft subtle upper-eyelid ambient shadow across very top of iris (matches naiwa.png!)
    lid_sh = smoothstep(0.38, 0.92, -v) * 0.24
    col *= (1.0 - lid_sh[..., None])

    # Crisp deadpan jet-black pupil (slightly oval vertically, centered cleanly forward!)
    r_pup = np.sqrt((u / 0.49) ** 2 + ((v - 0.02) / 0.54) ** 2)
    pup_mask = 1.0 - smoothstep(0.92, 1.01, r_pup)
    c_pup = np.array([0.018, 0.020, 0.026], dtype=np.float32)
    col = col * (1.0 - pup_mask[..., None]) + c_pup * pup_mask[..., None]

    return Image.fromarray((np.clip(col, 0, 1) * 255).astype(np.uint8), mode="RGB")


def append_buffer(buf: bytearray, raw: bytes, align: int = 4) -> tuple[int, int]:
    rem = len(buf) % align
    if rem:
        buf.extend(b"\x00" * (align - rem))
    offset = len(buf)
    buf.extend(raw)
    return offset, len(raw)


def add_accessor(gltf: dict, buf: bytearray, arr: np.ndarray, comp_type: int, acc_type: str, target: int | None = None) -> int:
    raw = arr.tobytes()
    off, length = append_buffer(buf, raw, 4)
    bv = {"buffer": 0, "byteOffset": off, "byteLength": length}
    if target is not None:
        bv["target"] = target
    bv_idx = len(gltf["bufferViews"])
    gltf["bufferViews"].append(bv)
    acc = {
        "bufferView": bv_idx,
        "componentType": comp_type,
        "count": len(arr),
        "type": acc_type,
    }
    acc_idx = len(gltf["accessors"])
    gltf["accessors"].append(acc)
    return acc_idx


def add_png_texture(gltf: dict, buf: bytearray, img: Image.Image, name: str, sampler_idx: int) -> int:
    bio = io.BytesIO()
    img.save(bio, format="PNG", optimize=True)
    png_bytes = bio.getvalue()
    off, length = append_buffer(buf, png_bytes, 4)
    bv_idx = len(gltf["bufferViews"])
    gltf["bufferViews"].append({"buffer": 0, "byteOffset": off, "byteLength": length})
    img_idx = len(gltf.setdefault("images", []))
    gltf["images"].append({"name": name, "mimeType": "image/png", "bufferView": bv_idx})
    tex_idx = len(gltf.setdefault("textures", []))
    gltf["textures"].append({"sampler": sampler_idx, "source": img_idx})
    return tex_idx


def compute_eye_uvs(positions: np.ndarray, eye_x: float, eye_y: float, eye_z: float, eye_r: float) -> np.ndarray:
    """
    Compute clean front-projected planar-ellipsoid UVs for both flush lens-domed eyeballs so
    each eyeball maps the mint-jade iris & centered jet-black pupil squarely onto its visible front face!
    glTF coords: (gx, gy, gz) <-> Sculta Z-up (sx=gx, sy=-gz, sz=gy).
    """
    sx = positions[:, 0]
    sy = -positions[:, 2]
    sz = positions[:, 1]
    # Pick nearest eye center (left sy > 0, right sy < 0)
    cy = np.where(sy >= 0.0, eye_y, -eye_y)
    dx = sx - eye_x
    dy = sy - cy
    dz = sz - eye_z
    # Rotate into eyeball's gentle outward-facing local frame (~5 deg) so pupils gaze dead-straight ahead!
    ang = np.where(sy >= 0.0, math.radians(-5.0), math.radians(5.0))
    ca, sa = np.cos(ang), np.sin(ang)
    lx = dx * ca - dy * sa
    ly = dx * sa + dy * ca
    lz = dz
    # Normalize by the flush eyeball's ellipsoid semi-axes (rx=0.68*r, ry=0.99*r, rz=1.12*r)
    ex_n = lx / max(1e-5, eye_r * 0.68)
    ey_n = ly / max(1e-5, eye_r * 0.99)
    ez_n = lz / max(1e-5, eye_r * 1.12)
    # Project visible forward dome squarely into [0.04..0.96] so green iris fills right up to socket rim
    rad = np.maximum(1e-5, np.sqrt(ey_n * ey_n + ez_n * ez_n))
    scale = np.where(ex_n >= -0.15, 0.50, 0.50 / np.maximum(0.55, rad))
    u = np.clip(0.5 + ey_n * scale, 0.02, 0.98)
    v = np.clip(0.5 - (ez_n + 0.03) * scale, 0.02, 0.98)
    return np.stack([u, v], axis=-1).astype(np.float32)


def main():
    if len(sys.argv) < 5:
        print("Usage: paint_textures.py <hullyeah_body.glb> <bonedry_rigged.glb> <out_final.glb> <cfg_json> [preview_dir]")
        sys.exit(1)

    hull_path = Path(sys.argv[1])
    rig_path = Path(sys.argv[2])
    out_path = Path(sys.argv[3])
    cfg_arg = sys.argv[4]
    cfg = json.loads(Path(cfg_arg).read_text(encoding="utf-8")) if Path(cfg_arg).exists() else json.loads(cfg_arg)
    preview_dir = Path(sys.argv[5]) if len(sys.argv) > 5 else None

    h_gltf, h_bin = read_glb(hull_path)
    r_gltf, r_bin = read_glb(rig_path)

    # Locate conditioned body primitive in Hullyeah GLB
    h_mesh = h_gltf["meshes"][0]
    h_prim = h_mesh["primitives"][0]
    h_pos = read_accessor(h_gltf, h_bin, h_prim["attributes"]["POSITION"])
    h_nrm = read_accessor(h_gltf, h_bin, h_prim["attributes"]["NORMAL"])
    h_uv = read_accessor(h_gltf, h_bin, h_prim["attributes"]["TEXCOORD_0"])
    h_tan = read_accessor(h_gltf, h_bin, h_prim["attributes"]["TANGENT"]) if "TANGENT" in h_prim["attributes"] else None
    h_idx = read_accessor(h_gltf, h_bin, h_prim["indices"])

    # Extract Hullyeah's baked normal & AO/ORM images
    h_mat = h_gltf["materials"][h_prim["material"]]
    normal_img = None
    ao_img = None
    if "normalTexture" in h_mat:
        n_src = h_gltf["textures"][h_mat["normalTexture"]["index"]]["source"]
        normal_img = read_image_from_glb(h_gltf, h_bin, n_src).convert("RGB")
    if "occlusionTexture" in h_mat:
        o_src = h_gltf["textures"][h_mat["occlusionTexture"]["index"]]["source"]
        ao_img = read_image_from_glb(h_gltf, h_bin, o_src)

    tex_size = cfg.get("tex_size", 1024)
    print(f"Rasterizing {len(h_idx)//3} tris onto {tex_size}x{tex_size} UV atlas...")
    mask, pos_map, nrm_map = rasterize_uv_attributes(h_pos, h_nrm, h_uv, h_idx, tex_size)
    cov = mask.mean() * 100.0
    print(f"UV raster coverage: {cov:.1f}%")

    body_albedo, body_orm, normal_calm = paint_body_textures(pos_map, nrm_map, mask, ao_img, cfg)
    if normal_img is not None:
        # Softly calm high-frequency baked normals inside mouth groove & arm-belly gap so lighting stays silky smooth
        n_arr = np.asarray(normal_img.resize((tex_size, tex_size), Image.BILINEAR), dtype=np.float32)
        flat_n = np.array([128.0, 128.0, 255.0], dtype=np.float32)
        mg = np.clip(ndimage.gaussian_filter(normal_calm, sigma=1.5) * 0.94, 0.0, 0.94)[..., None]
        n_arr = n_arr * (1.0 - mg) + flat_n * mg
        normal_img = Image.fromarray(np.clip(n_arr, 0, 255).astype(np.uint8), mode="RGB")
    eye_albedo = paint_eye_texture(512)

    if preview_dir:
        preview_dir.mkdir(parents=True, exist_ok=True)
        body_albedo.save(preview_dir / "body_albedo.png")
        body_orm.save(preview_dir / "body_orm.png")
        eye_albedo.save(preview_dir / "eye_albedo.png")
        if normal_img:
            normal_img.save(preview_dir / "body_normal.png")

    # Now patch BoneDry's skinned GLB with UVs, Tangents, and PBR Textures!
    buf = bytearray(r_bin)
    samplers = r_gltf.setdefault("samplers", [])
    sampler_idx = len(samplers)
    samplers.append({"magFilter": 9729, "minFilter": 9987, "wrapS": 33071, "wrapT": 33071})

    body_albedo_tex = add_png_texture(r_gltf, buf, body_albedo, "naiwa_body_albedo", sampler_idx)
    # 512px for ORM & Normal using BILINEAR (never LANCZOS, avoids negative ringing at UV borders!)
    body_orm_small = body_orm.resize((512, 512), Image.BILINEAR)
    body_orm_tex = add_png_texture(r_gltf, buf, body_orm_small, "naiwa_body_orm", sampler_idx)
    body_nrm_tex = (
        add_png_texture(r_gltf, buf, normal_img.resize((512, 512), Image.BILINEAR), "naiwa_body_normal", sampler_idx)
        if normal_img
        else None
    )
    eye_albedo_tex = add_png_texture(r_gltf, buf, eye_albedo.resize((256, 256), Image.BILINEAR), "naiwa_eye_albedo", sampler_idx)

    # Locate head joint index in skin so rigid eyeballs bind 100% cleanly to 'head' with zero squash
    node_names = [n.get("name", "") for n in r_gltf.get("nodes", [])]
    head_joint_slot = None
    if r_gltf.get("skins"):
        joints = r_gltf["skins"][0]["joints"]
        for slot, n_idx in enumerate(joints):
            if node_names[n_idx] in ("face", "head"):
                head_joint_slot = slot
                if node_names[n_idx] == "head":
                    break

    matched_body = False
    matched_eyes = False

    for mesh in r_gltf["meshes"]:
        prim = mesh["primitives"][0]
        m_pos = read_accessor(r_gltf, r_bin, prim["attributes"]["POSITION"])
        m_nrm = read_accessor(r_gltf, r_bin, prim["attributes"]["NORMAL"]).astype(np.float32)
        m_jnt = read_accessor(r_gltf, r_bin, prim["attributes"]["JOINTS_0"])
        m_wgt = read_accessor(r_gltf, r_bin, prim["attributes"]["WEIGHTS_0"]).astype(np.float32)
        m_name = mesh.get("name", "").lower()

        if len(m_pos) == len(h_pos):
            diff = float(np.max(np.abs(m_pos - h_pos)))
            print(f"Mesh '{mesh['name']}' matches body vertex count ({len(m_pos)}), max pos diff = {diff:.6f}")
            assert diff < 1e-3, f"Vertex mismatch on body: {diff}"

            # ANATOMICAL BONE-DOMAIN MASKING (eliminates voxel/Laplacian arm-on-torso, tail-on-back & cross-leg bleed!)
            # Convert glTF Y-up vertex positions back to Sculta Z-up: (sx, sy, sz) = (gx, -gz, gy)
            sx_v = m_pos[:, 0].astype(np.float64)
            sy_v = -m_pos[:, 2].astype(np.float64)
            sz_v = m_pos[:, 1].astype(np.float64)

            joints = r_gltf["skins"][0]["joints"] if r_gltf.get("skins") else []
            n_bones = len(joints) if joints else 16
            j_idx = {node_names[ni]: slot for slot, ni in enumerate(joints)}

            # Expand sparse top-4 weights to dense (N, n_bones)
            dense_w = np.zeros((len(m_pos), n_bones), dtype=np.float64)
            for k in range(4):
                np.add.at(dense_w, (np.arange(len(m_pos)), m_jnt[:, k].astype(int)), m_wgt[:, k])

            def _ss(e0: float, e1: float, val: np.ndarray) -> np.ndarray:
                t = np.clip((val - e0) / (e1 - e0), 0.0, 1.0)
                return t * t * (3.0 - 2.0 * t)

            # 1. Left & Right Arms (v6.2 high shoulders): STRICTLY zero inside torso below armpit (z < 1.06),
            #    while leaving the connected shoulder/armpit bridge (z > 1.06) smooth for mesh-edge Laplacian!
            for side, sy_s in [("L", 1.0), ("R", -1.0)]:
                ys = sy_v * sy_s
                # Below z=1.08, torso ends at ys<=0.342 and free arm starts cleanly at ys>=0.382;
                # above z=1.08, allow smooth generous ramp into high shoulder/chest (ys in 0.18..0.36).
                y_cut = 0.362 - 0.150 * _ss(1.06, 1.34, sz_v)
                ramp = 0.016 + 0.068 * _ss(1.06, 1.26, sz_v)
                ua_allow = _ss(y_cut - ramp, y_cut + ramp, ys) * _ss(0.58, 0.65, sz_v) * (1.0 - _ss(1.46, 1.54, sz_v))
                fa_allow = _ss(0.358, 0.392, ys) * _ss(0.58, 0.65, sz_v) * (1.0 - _ss(1.08, 1.22, sz_v))
                if f"upper_arm_{side}" in j_idx:
                    dense_w[:, j_idx[f"upper_arm_{side}"]] *= ua_allow
                if f"forearm_{side}" in j_idx:
                    dense_w[:, j_idx[f"forearm_{side}"]] *= fa_allow

            # 2. Tail: STRICTLY confined to lower rear tail cone (x < -0.20, z < 0.72, |y| < 0.14)!
            if "tail" in j_idx:
                tail_allow = (
                    (1.0 - _ss(-0.275, -0.195, sx_v))
                    * (1.0 - _ss(0.655, 0.725, sz_v))
                    * _ss(0.45, 0.51, sz_v)
                    * (1.0 - _ss(0.085, 0.145, np.abs(sy_v)))
                )
                dense_w[:, j_idx["tail"]] *= tail_allow

            # 3. Legs: strictly single-sided (no L/R cross-bleed) & zero shin/foot bleed onto torso!
            for side, sy_s in [("L", 1.0), ("R", -1.0)]:
                ys = sy_v * sy_s
                side_ok = _ss(-0.015, 0.035, ys)
                # Exclude arms cleanly from leg influence
                not_arm = 1.0 - _ss(0.355, 0.395, np.abs(sy_v)) * _ss(0.58, 0.65, sz_v)
                if f"thigh_{side}" in j_idx:
                    dense_w[:, j_idx[f"thigh_{side}"]] *= side_ok * not_arm * (1.0 - _ss(0.62, 0.78, sz_v))
                if f"shin_{side}" in j_idx:
                    dense_w[:, j_idx[f"shin_{side}"]] *= side_ok * (1.0 - _ss(0.36, 0.45, sz_v))
                if f"foot_{side}" in j_idx:
                    dense_w[:, j_idx[f"foot_{side}"]] *= side_ok * (1.0 - _ss(0.11, 0.18, sz_v))

            # 4. Head & Face: never bleed below chest (z < 1.32) or onto arms
            head_allow = _ss(1.32, 1.48, sz_v) * (1.0 - _ss(0.28, 0.36, np.abs(sy_v)))
            for hn in ("head", "face"):
                if hn in j_idx:
                    dense_w[:, j_idx[hn]] *= head_allow

            # 5. Re-normalize & backfill any vertex whose leaked limb weight was stripped onto smooth spine chain
            pel_i = j_idx.get("pelvis", 0)
            spi_i = j_idx.get("spine", 1)
            chs_i = j_idx.get("chest", 2)
            hd_i = j_idx.get("head", 3)
            row_sum = dense_w.sum(axis=1)
            low_mask = row_sum < 0.35
            if np.any(low_mask):
                z_l = sz_v[low_mask]
                w_pel = 1.0 - _ss(0.68, 0.88, z_l)
                w_spi = _ss(0.68, 0.88, z_l) * (1.0 - _ss(1.04, 1.24, z_l))
                w_chs = _ss(1.04, 1.24, z_l) * (1.0 - _ss(1.36, 1.50, z_l))
                w_hd = _ss(1.36, 1.50, z_l)
                need = np.maximum(0.0, 1.0 - row_sum[low_mask])
                s_fb = np.maximum(1e-6, w_pel + w_spi + w_chs + w_hd)
                dense_w[low_mask, pel_i] += need * (w_pel / s_fb)
                dense_w[low_mask, spi_i] += need * (w_spi / s_fb)
                dense_w[low_mask, chs_i] += need * (w_chs / s_fb)
                dense_w[low_mask, hd_i] += need * (w_hd / s_fb)

            dense_w /= np.maximum(1e-8, dense_w.sum(axis=1, keepdims=True))

            # 6. Weld UV-seam coincident vertices FIRST into unique topological vertices, then run
            #    6 passes of pure mesh-edge Laplacian weight smoothing across connected triangles!
            #    (NEVER jumps across air gaps, completely eliminates razor-edge armpit/hip creases!)
            from collections import defaultdict
            seam_groups = defaultdict(list)
            for vi, p in enumerate(m_pos):
                key = (round(float(p[0]) * 1e4), round(float(p[1]) * 1e4), round(float(p[2]) * 1e4))
                seam_groups[key].append(vi)

            uniq_groups = list(seam_groups.values())
            v_to_u = np.empty(len(m_pos), dtype=np.int32)
            for ui, grp in enumerate(uniq_groups):
                for vi in grp:
                    v_to_u[vi] = ui

            n_uniq = len(uniq_groups)
            u_w = np.zeros((n_uniq, n_bones), dtype=np.float64)
            u_n = np.zeros((n_uniq, 3), dtype=np.float64)
            u_z = np.zeros(n_uniq, dtype=np.float64)
            u_y = np.zeros(n_uniq, dtype=np.float64)
            for ui, grp in enumerate(uniq_groups):
                u_w[ui] = dense_w[grp].mean(axis=0)
                acc_n = m_nrm[grp].sum(axis=0)
                n_len = float(np.linalg.norm(acc_n))
                u_n[ui] = (acc_n / n_len) if n_len > 1e-8 else m_nrm[grp[0]]
                u_z[ui] = float(sz_v[grp[0]])
                u_y[ui] = float(sy_v[grp[0]])

            # Build topological adjacency on unique welded vertices from body triangles
            m_idx = read_accessor(r_gltf, r_bin, prim["indices"]).reshape(-1, 3)
            adj = [set() for _ in range(n_uniq)]
            for t0, t1, t2 in m_idx:
                a, b, c = int(v_to_u[t0]), int(v_to_u[t1]), int(v_to_u[t2])
                if a != b:
                    adj[a].add(b); adj[b].add(a)
                if b != c:
                    adj[b].add(c); adj[c].add(b)
                if c != a:
                    adj[c].add(a); adj[a].add(c)

            # Smooth weights gently along real surface edges (strongest at shoulder/hip/neck joints,
            # preserving clean distal fingers/feet/face!)
            arm_l_i = j_idx.get("upper_arm_L", -1)
            arm_r_i = j_idx.get("upper_arm_R", -1)
            for _ in range(6):
                nxt = u_w.copy()
                for ui, nbrs in enumerate(adj):
                    if not nbrs:
                        continue
                    # Smooth everywhere except fingertips/toes/head-top where crisp control is desired
                    if u_z[ui] > 1.56 or u_z[ui] < 0.10:
                        continue
                    nb_mean = u_w[list(nbrs)].mean(axis=0)
                    # Extra smooth around high shoulder & hip junctions
                    in_joint = (1.04 <= u_z[ui] <= 1.44) or (0.48 <= u_z[ui] <= 0.76)
                    alpha = 0.55 if in_joint else 0.25
                    nxt[ui] = (1.0 - alpha) * u_w[ui] + alpha * nb_mean
                # Keep free lower torso (z < 1.04, |y| < 0.352) strictly zero arm weight
                torso_lock = (u_z < 1.04) & (np.abs(u_y) < 0.352)
                if arm_l_i >= 0:
                    nxt[torso_lock, arm_l_i] = 0.0
                if arm_r_i >= 0:
                    nxt[torso_lock, arm_r_i] = 0.0
                if "forearm_L" in j_idx:
                    nxt[torso_lock, j_idx["forearm_L"]] = 0.0
                if "forearm_R" in j_idx:
                    nxt[torso_lock, j_idx["forearm_R"]] = 0.0
                nxt /= np.maximum(1e-8, nxt.sum(axis=1, keepdims=True))
                u_w = nxt

            new_jnt = np.zeros_like(m_jnt)
            new_wgt = np.zeros_like(m_wgt, dtype=np.float32)
            new_nrm = m_nrm.copy()
            welded_count = 0
            for ui, grp in enumerate(uniq_groups):
                if len(grp) > 1:
                    welded_count += 1
                acc_w = u_w[ui]
                n_avg = u_n[ui]
                top4 = np.argsort(acc_w)[::-1][:4]
                w4 = acc_w[top4]
                w_sum = float(w4.sum())
                w4 = (w4 / w_sum) if w_sum > 1e-8 else np.array([1.0, 0.0, 0.0, 0.0])
                for vi in grp:
                    new_jnt[vi] = top4.astype(new_jnt.dtype)
                    new_wgt[vi] = w4.astype(np.float32)
                    new_nrm[vi] = n_avg.astype(np.float32)

            print(f"Applied anatomical masking + 6-pass mesh-Laplacian smoothing & welded {welded_count} UV-seam groups!")
            jnt_comp = r_gltf["accessors"][prim["attributes"]["JOINTS_0"]]["componentType"]
            prim["attributes"]["JOINTS_0"] = add_accessor(r_gltf, buf, new_jnt, jnt_comp, "VEC4", 34962)
            prim["attributes"]["WEIGHTS_0"] = add_accessor(r_gltf, buf, new_wgt.astype(np.float32), 5126, "VEC4", 34962)
            prim["attributes"]["NORMAL"] = add_accessor(r_gltf, buf, new_nrm.astype(np.float32), 5126, "VEC3", 34962)

            uv_acc = add_accessor(r_gltf, buf, h_uv.astype(np.float32), 5126, "VEC2", 34962)
            prim["attributes"]["TEXCOORD_0"] = uv_acc
            if h_tan is not None:
                tan_acc = add_accessor(r_gltf, buf, h_tan.astype(np.float32), 5126, "VEC4", 34962)
                prim["attributes"]["TANGENT"] = tan_acc

            mat = r_gltf["materials"][prim["material"]]
            mat["name"] = "naiwa_body"
            mat["pbrMetallicRoughness"] = {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "baseColorTexture": {"index": body_albedo_tex},
                "metallicFactor": 0.0,
                "roughnessFactor": 1.0,
                "metallicRoughnessTexture": {"index": body_orm_tex},
            }
            mat["occlusionTexture"] = {"index": body_orm_tex, "strength": 0.78}
            if body_nrm_tex is not None:
                mat["normalTexture"] = {"index": body_nrm_tex, "scale": 0.65}
            matched_body = True
        elif "eye" in m_name:
            # Bind eyeballs 100% rigidly to 'head' bone so eyes NEVER shear/detach during animation!
            if head_joint_slot is not None:
                jnt_comp = r_gltf["accessors"][prim["attributes"]["JOINTS_0"]]["componentType"]
                eye_jnt = np.zeros_like(m_jnt)
                eye_jnt[:, 0] = head_joint_slot
                eye_wgt = np.zeros_like(m_wgt, dtype=np.float32)
                eye_wgt[:, 0] = 1.0
                prim["attributes"]["JOINTS_0"] = add_accessor(r_gltf, buf, eye_jnt, jnt_comp, "VEC4", 34962)
                prim["attributes"]["WEIGHTS_0"] = add_accessor(r_gltf, buf, eye_wgt, 5126, "VEC4", 34962)
                print(f"Locked '{mesh['name']}' 100% rigidly to head joint slot {head_joint_slot}")
            eye_uv = compute_eye_uvs(
                m_pos,
                cfg.get("eye_x", 0.177),
                cfg.get("eye_y", 0.144),
                cfg.get("eye_z", 1.676),
                cfg.get("eye_r", 0.060),
            )
            uv_acc = add_accessor(r_gltf, buf, eye_uv, 5126, "VEC2", 34962)
            prim["attributes"]["TEXCOORD_0"] = uv_acc
            mat = r_gltf["materials"][prim["material"]]
            mat["name"] = "naiwa_eye_glossy"
            mat["pbrMetallicRoughness"] = {
                "baseColorFactor": [1.0, 1.0, 1.0, 1.0],
                "baseColorTexture": {"index": eye_albedo_tex},
                "metallicFactor": 0.02,
                "roughnessFactor": 0.06,
            }
            matched_eyes = True

    assert matched_body, "Failed to match conditioned body mesh in BoneDry GLB!"
    print(f"Merged textures cleanly! matched_body={matched_body}, matched_eyes={matched_eyes}")
    write_glb(out_path, r_gltf, bytes(buf))
    print(f"Wrote {out_path} ({out_path.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
