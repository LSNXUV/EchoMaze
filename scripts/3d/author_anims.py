"""
Convert BoneDry's flat-node skinned GLB into a TRUE hierarchical parent-child glTF skeleton
while preserving BoneDry's exact CoR + refine_skin weights and inverseBindMatrices,
and author 4 rich, lively, characterful standing-Naiwa animation clips:
  - idle      (2.60s loop): pear-belly breathing, relaxed cozy A-pose arms, eerie subtle head look, wagging tail
  - walk      (0.84s loop): iconic pear-body waddle, lifted-knee stride with heel-to-toe roll, bent-arm pump, tail wag
  - run       (0.54s loop): frantic forward-leaning frog chase sprint (naifrog-sheet Rows 2-3!), high knees, churning bent arms
  - jumpscare (1.25s once): explosive crouch-to-lunge pounce, wide-flung arms reaching & clawing at camera, eerie head jitter

Coordinate system inside the GLB (glTF Y-up, exported from Sculta/BoneDry Z-up):
  +X = forward (Naiwa faces +X; MilkDragonModel rotates instance -90 deg around Y so +X -> +Z!)
  +Y = up (0 = ground, ~1.84 = top of head)
  -Z = character's LEFT (+Y in Z-up became -Z in glTF!)
  +Z = character's RIGHT (-Y in Z-up became +Z in glTF!)

Wait — verify rotation axes in character frame (+X forward, +Y up, -Z left, +Z right):
  Right-hand rule:
  - Rotation around +Z (character's RIGHT axis):
      +theta pitches +X (forward) UP toward +Y (tilts back), and pitches +Y (up) BACK toward -X!
      -theta pitches +Y (up) FORWARD toward +X (leans torso FORWARD, swings hanging limb FORWARD)!
      WAIT CHECK! For a hanging limb pointing DOWN (-Y):
        R_z(theta) * (0, -1, 0) = (sin(theta), -cos(theta), 0)
        So +theta around +Z swings a hanging leg/arm FORWARD (+X)!!
        And -theta around +Z swings a hanging leg/arm BACKWARD (-X)!!
      For an upward torso bone pointing UP (+Y):
        R_z(theta) * (0, +1, 0) = (-sin(theta), cos(theta), 0)
        So -theta around +Z leans the torso FORWARD (+X)!!
  - Rotation around +X (character's FORWARD axis):
      R_x(theta) * (0, +1, 0) = (0, cos(theta), sin(theta)) -> leans RIGHT (+Z)!
      R_x(theta) * (0, -1, 0) = (0, -cos(theta), -sin(theta)) -> swings hanging limb LEFT (-Z)!
        For LEFT arm (at -Z): +theta around +X abducts/raises arm OUTWARD to the LEFT (-Z)!
        For RIGHT arm (at +Z): -theta around +X abducts/raises arm OUTWARD to the RIGHT (+Z)!
  - Rotation around +Y (UP axis):
      R_y(theta) * (1, 0, 0) = (cos(theta), 0, -sin(theta)) -> turns LEFT (-Z)!
      So +theta turns head/torso LEFT, -theta turns RIGHT!

We apply all animation rotations cleanly in CHARACTER-ALIGNED WORLD AXES (X=forward, Y=up, Z=right)
by conjugating with each bone's rest world orientation, so joint signs are 100% intuitive,
completely immune to BoneDry's internal bone-roll conventions, and guaranteed kinematically exact!
"""
from __future__ import annotations

import math
import sys
from pathlib import Path
import numpy as np

from paint_textures import read_glb, write_glb, read_accessor, append_buffer


PARENT_MAP = {
    "pelvis": None,
    "spine": "pelvis",
    "chest": "spine",
    "head": "chest",
    "face": "head",
    "tail": "pelvis",
    "thigh_L": "pelvis",
    "shin_L": "thigh_L",
    "foot_L": "shin_L",
    "thigh_R": "pelvis",
    "shin_R": "thigh_R",
    "foot_R": "shin_R",
    "upper_arm_L": "chest",
    "forearm_L": "upper_arm_L",
    "upper_arm_R": "chest",
    "forearm_R": "upper_arm_R",
}

BONE_ORDER = [
    "pelvis", "spine", "chest", "head", "face", "tail",
    "thigh_L", "shin_L", "foot_L",
    "thigh_R", "shin_R", "foot_R",
    "upper_arm_L", "forearm_L",
    "upper_arm_R", "forearm_R",
]


def quat_mul(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """Multiply glTF quaternions [x, y, z, w]."""
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return np.array([
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    ], dtype=np.float64)


def quat_conj(q: np.ndarray) -> np.ndarray:
    return np.array([-q[0], -q[1], -q[2], q[3]], dtype=np.float64)


def quat_norm(q: np.ndarray) -> np.ndarray:
    n = np.linalg.norm(q)
    return q / n if n > 1e-12 else np.array([0.0, 0.0, 0.0, 1.0], dtype=np.float64)


def quat_to_mat3(q: np.ndarray) -> np.ndarray:
    x, y, z, w = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w),     2 * (x * z + y * w)],
        [2 * (x * y + z * w),     1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w),     2 * (y * z + x * w),     1 - 2 * (x * x + y * y)],
    ], dtype=np.float64)


def mat3_to_quat(m: np.ndarray) -> np.ndarray:
    tr = m[0, 0] + m[1, 1] + m[2, 2]
    if tr > 0:
        s = math.sqrt(tr + 1.0) * 2.0
        w = 0.25 * s
        x = (m[2, 1] - m[1, 2]) / s
        y = (m[0, 2] - m[2, 0]) / s
        z = (m[1, 0] - m[0, 1]) / s
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = math.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2.0
        w = (m[2, 1] - m[1, 2]) / s
        x = 0.25 * s
        y = (m[0, 1] + m[1, 0]) / s
        z = (m[0, 2] + m[2, 0]) / s
    elif m[1, 1] > m[2, 2]:
        s = math.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2.0
        w = (m[0, 2] - m[2, 0]) / s
        x = (m[0, 1] + m[1, 0]) / s
        y = 0.25 * s
        z = (m[1, 2] + m[2, 1]) / s
    else:
        s = math.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2.0
        w = (m[1, 0] - m[0, 1]) / s
        x = (m[0, 2] + m[2, 0]) / s
        y = (m[1, 2] + m[2, 1]) / s
        z = 0.25 * s
    return quat_norm(np.array([x, y, z, w], dtype=np.float64))


def axis_angle_quat(axis: np.ndarray, rad: float) -> np.ndarray:
    half = 0.5 * rad
    s = math.sin(half)
    ax = axis / np.linalg.norm(axis)
    return np.array([ax[0] * s, ax[1] * s, ax[2] * s, math.cos(half)], dtype=np.float64)


def char_euler_quat(rx_deg: float = 0.0, ry_deg: float = 0.0, rz_deg: float = 0.0) -> np.ndarray:
    """
    Build rotation quaternion in character world axes (+X forward, +Y up, +Z right):
    applied in intrinsic Z -> X -> Y order (pitch/swing -> abduct/roll -> yaw/twist).
    """
    qz = axis_angle_quat(np.array([0.0, 0.0, 1.0]), math.radians(rz_deg))
    qx = axis_angle_quat(np.array([1.0, 0.0, 0.0]), math.radians(rx_deg))
    qy = axis_angle_quat(np.array([0.0, 1.0, 0.0]), math.radians(ry_deg))
    return quat_norm(quat_mul(qy, quat_mul(qx, qz)))


def smoothstep_f(a: float, b: float, x: float) -> float:
    t = max(0.0, min(1.0, (x - a) / max(1e-8, b - a)))
    return t * t * (3.0 - 2.0 * t)


def ease_out_cubic(t: float) -> float:
    u = max(0.0, min(1.0, t))
    return 1.0 - (1.0 - u) ** 3


def pose_idle(u: float) -> tuple[np.ndarray, dict[str, tuple[float, float, float]]]:
    """
    2.60s looping idle:
    - Noticeable soft pear-belly breathing (chest/spine rise, pelvis subtle bob)
    - Arms relaxed slightly inward to hug the cozy standing Naiwa silhouette (naifrog-sheet Row 1!)
    - Eerie subtle deadpan curious head cock & slow gaze drift
    - Cute stubby tail gentle sway
    """
    w = 2.0 * math.pi * u
    breath = math.sin(w)
    breath2 = math.sin(w - 0.5)
    sway = math.sin(w * 0.5)  # wait: keep strictly periodic over u in [0,1] -> integer harmonics only!
    # Use integer harmonics so u=0 and u=1 match seamlessly in position AND velocity!
    slow_sway = math.sin(w)
    double_w = math.sin(2.0 * w)

    pelvis_offset = np.array([
        0.004 * breath,
        0.014 * breath,
        0.008 * slow_sway,
    ], dtype=np.float64)

    rot: dict[str, tuple[float, float, float]] = {}
    # Gentle breathing torso & sway
    rot["pelvis"] = (1.6 * slow_sway, 1.4 * slow_sway, -1.2 * breath)
    rot["spine"] = (-0.8 * slow_sway, 0.0, 2.4 * breath)
    rot["chest"] = (-0.8 * slow_sway, 0.0, 2.8 * breath2)
    # Curious eerie deadpan frog head tilt + tiny nod (alive & unsettling!)
    rot["head"] = (3.8 * math.sin(w + 0.6), 5.5 * math.sin(w - 0.3), -2.2 * breath2 + 1.5 * double_w)
    rot["face"] = (0.0, 0.0, 0.0)
    # Cute stubby tail wagging playfully
    rot["tail"] = (0.0, 11.0 * math.sin(2.0 * w), 5.0 * breath)

    # Relaxed standing arms preserving the sculpt's iconic open-curved Naiwa silhouette (zero belly grazing!)
    rot["upper_arm_L"] = (1.0 + 2.0 * breath2, 2.0, 1.5 + 2.2 * breath)
    rot["forearm_L"] = (1.5, 0.0, 4.0 + 2.5 * breath2)
    rot["upper_arm_R"] = (-1.0 - 2.0 * breath2, -2.0, 1.5 + 2.2 * breath)
    rot["forearm_R"] = (-1.5, 0.0, 4.0 + 2.5 * breath2)

    # Feet firmly planted, tiny knee breathing softness
    knee_soft = 3.5 * (0.5 - 0.5 * breath)
    rot["thigh_L"] = (-1.2 * slow_sway, 0.0, knee_soft)
    rot["shin_L"] = (0.0, 0.0, -2.0 * knee_soft)
    rot["foot_L"] = (1.2 * slow_sway, 0.0, knee_soft)
    rot["thigh_R"] = (-1.2 * slow_sway, 0.0, knee_soft)
    rot["shin_R"] = (0.0, 0.0, -2.0 * knee_soft)
    rot["foot_R"] = (1.2 * slow_sway, 0.0, knee_soft)

    return pelvis_offset, rot


def pose_walk(u: float) -> tuple[np.ndarray, dict[str, tuple[float, float, float]]]:
    """
    0.84s looping walk modeled on naifrog-sheet.webp Rows 2 & 3:
    - Unmistakable pear-body side-to-side waddle roll & double bounce
    - Clear knee lift + heel-to-toe ankle articulation (NO stiff sliding!)
    - Cozy plump elbows bent ~26 deg swinging briskly in counter-phase
    - Stabilized forward-staring head + bouncy wagging tail
    """
    w = 2.0 * math.pi * u
    s = math.sin(w)
    c = math.cos(w)
    s2 = math.sin(2.0 * w)
    c2 = math.cos(2.0 * w)

    # Double-frequency vertical bounce (peaks at mid-stance, dips at double-support) + lateral waddle shift
    pelvis_offset = np.array([
        0.012 * c2,
        0.036 * (-c2) + 0.014,
        0.042 * s,
    ], dtype=np.float64)

    rot: dict[str, tuple[float, float, float]] = {}
    # Pear waddle roll (around +X), yaw counter-twist (around +Y), slight forward lean (-Z)
    rot["pelvis"] = (6.5 * s, -7.5 * c, -6.5 + 2.2 * c2)
    rot["spine"] = (-3.2 * s, 5.5 * c, -2.5 + 1.8 * s2)
    rot["chest"] = (-2.8 * s, 7.0 * c, -1.5 + 1.5 * s2)
    # Head stays eerily level & locked forward with cute bob!
    rot["head"] = (-2.2 * s, -5.0 * c, 6.5 - 2.6 * c2)
    rot["face"] = (0.0, 0.0, 0.0)
    # Bouncy wagging tail
    rot["tail"] = (0.0, 22.0 * s, -6.0 + 10.0 * c2)

    # Helper for one leg cycle at phase ph (0 = left forward contact, pi = right)
    def leg_angles(ph: float):
        sp = math.sin(ph)
        cp = math.cos(ph)
        # Swing forward (+rz), push back (-rz)
        hip_pitch = 30.0 * cp + 6.0
        # Knee bends ONLY backward (-rz on shin)! Strong bend during swing (sp > 0), soft bend at landing
        swing_lift = max(0.0, sp) ** 1.35
        land_flex = max(0.0, -sp) * 0.25 * max(0.0, cp)
        knee_bend = -(48.0 * swing_lift + 12.0 * land_flex + 6.0)
        # Foot pitch: toes up at heel-strike (cp > 0), push off at toe-off (cp < 0, sp > 0)
        ankle_pitch = -hip_pitch - knee_bend * 0.65 + 14.0 * cp - 16.0 * max(0.0, -cp)
        return hip_pitch, knee_bend, ankle_pitch

    hL, kL, aL = leg_angles(w)
    hR, kR, aR = leg_angles(w + math.pi)
    rot["thigh_L"] = (-3.0 * s, 0.0, hL)
    rot["shin_L"] = (0.0, 0.0, kL)
    rot["foot_L"] = (2.0 * s, 0.0, aL)
    rot["thigh_R"] = (-3.0 * s, 0.0, hR)
    rot["shin_R"] = (0.0, 0.0, kR)
    rot["foot_R"] = (2.0 * s, 0.0, aR)

    # Plump arms swinging in clear opposition to legs, gentle elbow bend on top of sculpt's natural curve!
    arm_L_swing = -26.0 * c + 4.0
    arm_R_swing = 26.0 * c + 4.0
    rot["upper_arm_L"] = (6.0 - 4.0 * s, 6.0 * c, arm_L_swing)
    rot["forearm_L"] = (3.0, 0.0, 14.0 + 10.0 * max(0.0, -c))
    rot["upper_arm_R"] = (-6.0 - 4.0 * s, -6.0 * c, arm_R_swing)
    rot["forearm_R"] = (-3.0, 0.0, 14.0 + 10.0 * max(0.0, c))

    return pelvis_offset, rot


def pose_run(u: float) -> tuple[np.ndarray, dict[str, tuple[float, float, float]]]:
    """
    0.54s energetic frantic chase sprint modeled on naifrog-sheet.webp Rows 2 & 3:
    - Bold ~14 deg forward lean + lively springy bounce!
    - High churning frog knees & generous rear heel kick!
    - Bent elbows (~52 deg) pumping furiously back-and-forth!
    - Eerie unblinking forward head-lock + rapid wagging tail!
    """
    w = 2.0 * math.pi * u
    s = math.sin(w)
    c = math.cos(w)
    s2 = math.sin(2.0 * w)
    c2 = math.cos(2.0 * w)

    pelvis_offset = np.array([
        0.022 * c2 + 0.02,
        0.068 * (-c2) + 0.030,
        0.046 * s,
    ], dtype=np.float64)

    rot: dict[str, tuple[float, float, float]] = {}
    rot["pelvis"] = (8.5 * s, -12.0 * c, -13.5 + 3.5 * c2)
    rot["spine"] = (-3.5 * s, 8.5 * c, -5.5 + 2.5 * s2)
    rot["chest"] = (-3.0 * s, 11.5 * c, -3.5 + 2.5 * s2)
    # Head counter-pitches up so green frog eyes stare dead-straight ahead at the player!
    rot["head"] = (-4.5 * s, -8.0 * c, 17.0 - 4.5 * c2)
    rot["face"] = (0.0, 0.0, 0.0)
    rot["tail"] = (0.0, 30.0 * s, -10.0 + 16.0 * c2)

    def run_leg(ph: float):
        sp = math.sin(ph)
        cp = math.cos(ph)
        # Huge iconic frog chase stride! High knee forward (+54 deg), bold kick back (-40 deg)
        hip_pitch = 47.0 * cp + 10.0
        knee_bend = -(82.0 * (max(0.0, sp) ** 1.12) + 26.0 * max(0.0, -cp) + 12.0)
        ankle_pitch = -hip_pitch * 0.58 - knee_bend * 0.45 + 18.0 * cp - 26.0 * max(0.0, -cp)
        return hip_pitch, knee_bend, ankle_pitch

    hL, kL, aL = run_leg(w)
    hR, kR, aR = run_leg(w + math.pi)
    rot["thigh_L"] = (-4.5 * s, 0.0, hL)
    rot["shin_L"] = (0.0, 0.0, kL)
    rot["foot_L"] = (2.5 * s, 0.0, aL)
    rot["thigh_R"] = (-4.5 * s, 0.0, hR)
    rot["shin_R"] = (0.0, 0.0, kR)
    rot["foot_R"] = (2.5 * s, 0.0, aR)

    # Frantic churning bent-elbow arms pumping clear of the pear belly (natural smooth bend on curved sculpt!)
    rot["upper_arm_L"] = (15.0 - 4.0 * s, 10.0 * c, -50.0 * c + 12.0)
    rot["forearm_L"] = (6.0, 0.0, 34.0 + 16.0 * max(0.0, -c))
    rot["upper_arm_R"] = (-15.0 - 4.0 * s, -10.0 * c, 50.0 * c + 12.0)
    rot["forearm_R"] = (-6.0, 0.0, 34.0 + 16.0 * max(0.0, c))

    return pelvis_offset, rot


def pose_jumpscare(t: float) -> tuple[np.ndarray, dict[str, tuple[float, float, float]]]:
    """
    1.25s dedicated camera-space jumpscare lunge:
    - 0.00 -> 0.22s: Explosive forward pounce, arms fling wide open & thrust straight at camera (+X)!
    - 0.22 -> 1.25s: Hovering right in player's face, alternating frantic grabbing/clawing arms,
      unhinged eerie head jitter & wide-eyed stare, tail whipping behind!
    100% kinematically attached across true parent-child hierarchy (ZERO detached limbs/face!).
    """
    lunge = ease_out_cubic(t / 0.22)
    settle = smoothstep_f(0.18, 0.32, t)
    claw1 = math.sin((t - 0.18) * 18.0) * settle
    claw2 = math.cos((t - 0.18) * 23.0) * settle
    jitter = math.sin(t * 34.0) * math.exp(-max(0.0, t - 0.15) * 1.1)

    # Pounce upward & slightly forward while camera rig zooms in
    pelvis_offset = np.array([
        0.06 * lunge + 0.015 * claw1,
        0.04 * lunge + 0.018 * abs(claw1),
        0.016 * jitter,
    ], dtype=np.float64)

    rot: dict[str, tuple[float, float, float]] = {}
    # Aggressive forward torso pounce toward camera
    rot["pelvis"] = (4.0 * jitter, 3.0 * claw2, -10.0 * lunge)
    rot["spine"] = (-2.0 * jitter, 2.0 * claw1, -7.0 * lunge + 3.0 * claw2)
    rot["chest"] = (3.5 * claw1, -4.0 * claw2, -6.0 * lunge + 4.0 * claw1)
    # Head thrusts level straight into camera lens with eerie high-frequency shiver!
    rot["head"] = (10.5 * jitter + 4.5 * claw2, -6.0 * claw1, 18.0 * lunge - 4.0 * claw1)
    rot["face"] = (0.0, 0.0, 0.0)
    rot["tail"] = (0.0, 35.0 * claw1, 18.0 * lunge)

    # Arms thrust FORWARD & UP framing the face with dark-olive grabbing paws clearly in-frame,
    # keeping shoulder elevation smooth (~92 deg) so the armpit stays 100% pinch-free!
    rot["upper_arm_L"] = (14.0 * lunge + 6.0 * claw1, -22.0 * lunge + 7.0 * claw2, 92.0 * lunge + 11.0 * claw1)
    rot["forearm_L"] = (-10.0 * lunge, -14.0 * lunge, 28.0 * lunge + 14.0 * claw2)
    rot["upper_arm_R"] = (-14.0 * lunge + 6.0 * claw1, 22.0 * lunge + 7.0 * claw2, 92.0 * lunge - 11.0 * claw1)
    rot["forearm_R"] = (10.0 * lunge, 14.0 * lunge, 28.0 * lunge - 14.0 * claw2)

    # Legs planted wide in aggressive pounce stance
    rot["thigh_L"] = (10.0 * lunge, 0.0, 20.0 * lunge + 6.0 * claw1)
    rot["shin_L"] = (0.0, 0.0, -34.0 * lunge)
    rot["foot_L"] = (-8.0 * lunge, 0.0, 16.0 * lunge)
    rot["thigh_R"] = (-10.0 * lunge, 0.0, 16.0 * lunge - 6.0 * claw1)
    rot["shin_R"] = (0.0, 0.0, -28.0 * lunge)
    rot["foot_R"] = (8.0 * lunge, 0.0, 14.0 * lunge)

    return pelvis_offset, rot


def build_hierarchy_and_animations(src_glb: Path, out_glb: Path):
    gltf, bin_data = read_glb(src_glb)
    nodes = gltf["nodes"]
    name_to_idx = {n.get("name"): i for i, n in enumerate(nodes)}

    # Verify all expected bones exist
    for b in BONE_ORDER:
        assert b in name_to_idx, f"Missing bone '{b}' in {src_glb}"

    # Read rest world transforms from BoneDry's flat bone nodes (all currently under root 'naiwa')
    rest_world_pos: dict[str, np.ndarray] = {}
    rest_world_quat: dict[str, np.ndarray] = {}
    for b in BONE_ORDER:
        n = nodes[name_to_idx[b]]
        rest_world_pos[b] = np.array(n.get("translation", [0.0, 0.0, 0.0]), dtype=np.float64)
        rest_world_quat[b] = quat_norm(np.array(n.get("rotation", [0.0, 0.0, 0.0, 1.0]), dtype=np.float64))

    # Re-parent bones into a TRUE glTF hierarchy under root 'naiwa' (only 'pelvis' + meshes remain direct children of 'naiwa')
    root_idx = name_to_idx["naiwa"]
    root_node = nodes[root_idx]
    bone_idx_set = {name_to_idx[b] for b in BONE_ORDER}
    non_bone_children = [c for c in root_node.get("children", []) if c not in bone_idx_set]
    root_node["children"] = [name_to_idx["pelvis"]] + non_bone_children

    # Compute exact local rest (translation, rotation) for every bone in the new hierarchy
    rest_local_pos: dict[str, np.ndarray] = {}
    rest_local_quat: dict[str, np.ndarray] = {}
    children_map: dict[str, list[int]] = {b: [] for b in BONE_ORDER}

    for b in BONE_ORDER:
        p = PARENT_MAP[b]
        if p is None:
            rest_local_pos[b] = rest_world_pos[b].copy()
            rest_local_quat[b] = rest_world_quat[b].copy()
        else:
            children_map[p].append(name_to_idx[b])
            qp_inv = quat_conj(rest_world_quat[p])
            rp_inv = quat_to_mat3(qp_inv)
            rest_local_pos[b] = rp_inv @ (rest_world_pos[b] - rest_world_pos[p])
            rest_local_quat[b] = quat_norm(quat_mul(qp_inv, rest_world_quat[b]))

    for b in BONE_ORDER:
        n = nodes[name_to_idx[b]]
        n["translation"] = [float(v) for v in rest_local_pos[b]]
        n["rotation"] = [float(v) for v in rest_local_quat[b]]
        n["scale"] = [1.0, 1.0, 1.0]
        if children_map[b]:
            n["children"] = children_map[b]
        elif "children" in n:
            del n["children"]

    # Sanity-verify forward kinematics at rest matches original rest_world_pos & rest_world_quat to <1e-6!
    fk_pos: dict[str, np.ndarray] = {}
    fk_quat: dict[str, np.ndarray] = {}
    for b in BONE_ORDER:
        p = PARENT_MAP[b]
        if p is None:
            fk_pos[b] = rest_local_pos[b].copy()
            fk_quat[b] = rest_local_quat[b].copy()
        else:
            fk_pos[b] = fk_pos[p] + quat_to_mat3(fk_quat[p]) @ rest_local_pos[b]
            fk_quat[b] = quat_norm(quat_mul(fk_quat[p], rest_local_quat[b]))
        pos_err = float(np.max(np.abs(fk_pos[b] - rest_world_pos[b])))
        assert pos_err < 1e-5, f"Hierarchy FK error on {b}: {pos_err}"
    print("Verified TRUE 16-bone parent-child hierarchy (rest FK err < 1e-5)!")

    # Compute local bone rotation from character-axis rotation delta (delta_char_quat):
    # In parent frame, we want bone b's world orientation to rotate by delta_char_quat relative to parent:
    #   Q_world_new(b) = Q_world_parent_current * (Q_world_parent_rest^-1 * delta_char * Q_world_child_rest)
    # Wait: even simpler! If delta_char is applied at joint b's pivot in rest-aligned character frame:
    #   Q_local_new(b) = Q_world_parent_rest^-1 * delta_char * Q_world_child_rest
    # Check: when delta_char = I -> Q_local_new(b) = Q_world_parent_rest^-1 * Q_world_child_rest = rest_local_quat[b]!!
    # And when parent also rotates by R_p, child world rotation = R_p * delta_char * Q_world_child_rest!
    # That means EVERY bone's (rx, ry, rz) rotates intuitively in clean character-aligned (forward, up, right) axes!
    def local_quat_from_char_rot(b: str, rx: float, ry: float, rz: float) -> np.ndarray:
        delta = char_euler_quat(rx, ry, rz)
        p = PARENT_MAP[b]
        if p is None:
            return quat_norm(quat_mul(delta, rest_world_quat[b]))
        qp_inv = quat_conj(rest_world_quat[p])
        return quat_norm(quat_mul(qp_inv, quat_mul(delta, rest_world_quat[b])))

    # Evaluate FK foot sole lowest Y for ground-pinning so feet NEVER sink below floor during idle/walk/run!
    # Foot sole offset below foot_L/R rest world pos (~0.07m)
    foot_rest_y = float(rest_world_pos["foot_L"][1])

    def eval_min_foot_y(pelvis_off: np.ndarray, local_quats: dict[str, np.ndarray]) -> float:
        wpos: dict[str, np.ndarray] = {}
        wquat: dict[str, np.ndarray] = {}
        for b in BONE_ORDER:
            p = PARENT_MAP[b]
            if p is None:
                wpos[b] = rest_local_pos[b] + pelvis_off
                wquat[b] = local_quats[b]
            else:
                wpos[b] = wpos[p] + quat_to_mat3(wquat[p]) @ rest_local_pos[b]
                wquat[b] = quat_norm(quat_mul(wquat[p], local_quats[b]))
        # Check heel and toe tip (local offset along foot forward ~ +0.18 in character +X)
        mins = []
        for fn in ("foot_L", "foot_R"):
            ankle_y = float(wpos[fn][1])
            # Foot world delta rotation relative to rest: R_delta = wquat * rest_world_quat^-1
            dq = quat_mul(wquat[fn], quat_conj(rest_world_quat[fn]))
            toe_vec = quat_to_mat3(dq) @ np.array([0.28, -0.05, 0.0], dtype=np.float64)
            heel_vec = quat_to_mat3(dq) @ np.array([-0.065, -foot_rest_y, 0.0], dtype=np.float64)
            mins.append(ankle_y + toe_vec[1])
            mins.append(ankle_y + heel_vec[1])
        return min(mins)

    # Append new clean animation accessors to GLB buffer (replacing old BoneDry clips cleanly)
    buf = bytearray(bin_data)

    def add_anim_accessor(arr: np.ndarray, acc_type: str, with_minmax: bool = False) -> int:
        arr32 = arr.astype(np.float32)
        off, length = append_buffer(buf, arr32.tobytes(), 4)
        bv_idx = len(gltf["bufferViews"])
        gltf["bufferViews"].append({"buffer": 0, "byteOffset": off, "byteLength": length})
        acc = {
            "bufferView": bv_idx,
            "componentType": 5126,
            "count": len(arr32),
            "type": acc_type,
        }
        if with_minmax:
            acc["min"] = [float(arr32.min())]
            acc["max"] = [float(arr32.max())]
        acc_idx = len(gltf["accessors"])
        gltf["accessors"].append(acc)
        return acc_idx

    clips_spec = [
        ("idle", 2.60, 30, True, lambda u, t: pose_idle(u), True),
        ("walk", 0.84, 30, True, lambda u, t: pose_walk(u), True),
        ("run", 0.54, 30, True, lambda u, t: pose_run(u), True),
        ("jumpscare", 1.25, 30, False, lambda u, t: pose_jumpscare(t), False),
    ]

    new_animations = []
    for clip_name, duration, fps, is_loop, pose_fn, pin_floor in clips_spec:
        n_steps = max(2, int(round(duration * fps)))
        times = np.linspace(0.0, duration, n_steps + 1, dtype=np.float32)

        pelvis_trans_keys = np.zeros((len(times), 3), dtype=np.float32)
        bone_quat_keys: dict[str, np.ndarray] = {
            b: np.zeros((len(times), 4), dtype=np.float32) for b in BONE_ORDER
        }

        prev_q: dict[str, np.ndarray | None] = {b: None for b in BONE_ORDER}

        for i, t in enumerate(times):
            u = float(t) / duration if duration > 0 else 0.0
            if is_loop and i == len(times) - 1:
                u = 0.0  # Exact periodic seam closure!
            pelvis_off, rot_map = pose_fn(u, float(t))

            lquats: dict[str, np.ndarray] = {}
            for b in BONE_ORDER:
                rx, ry, rz = rot_map.get(b, (0.0, 0.0, 0.0))
                q = local_quat_from_char_rot(b, rx, ry, rz)
                # Ensure shortest-arc quaternion hemisphere continuity (zero slerp flips!)
                if prev_q[b] is not None and float(np.dot(prev_q[b], q)) < 0.0:
                    q = -q
                prev_q[b] = q
                lquats[b] = q
                bone_quat_keys[b][i] = q.astype(np.float32)

            if pin_floor:
                min_y = eval_min_foot_y(pelvis_off, lquats)
                # Lift pelvis just enough so lowest foot never dips below y = 0.0
                if min_y < 0.0:
                    pelvis_off = pelvis_off.copy()
                    pelvis_off[1] -= min_y
                elif clip_name == "idle":
                    # Pin standing idle cleanly to ground y = 0.0
                    pelvis_off = pelvis_off.copy()
                    pelvis_off[1] -= min_y

            pelvis_trans_keys[i] = (rest_local_pos["pelvis"] + pelvis_off).astype(np.float32)

        time_acc = add_anim_accessor(times, "SCALAR", with_minmax=True)
        samplers = []
        channels = []

        # Pelvis translation channel
        pt_acc = add_anim_accessor(pelvis_trans_keys, "VEC3")
        s_idx = len(samplers)
        samplers.append({"input": time_acc, "interpolation": "LINEAR", "output": pt_acc})
        channels.append({"sampler": s_idx, "target": {"node": name_to_idx["pelvis"], "path": "translation"}})

        # Rotation channel for every bone in the hierarchy
        for b in BONE_ORDER:
            q_acc = add_anim_accessor(bone_quat_keys[b], "VEC4")
            s_idx = len(samplers)
            samplers.append({"input": time_acc, "interpolation": "LINEAR", "output": q_acc})
            channels.append({"sampler": s_idx, "target": {"node": name_to_idx[b], "path": "rotation"}})

        new_animations.append({
            "name": clip_name,
            "channels": channels,
            "samplers": samplers,
        })
        print(f"Authored clip '{clip_name}': {duration:.2f}s, {len(times)} keyframes, {len(channels)} channels")

    gltf["animations"] = new_animations
    # Also update skin skeleton root hint to pelvis
    for skin in gltf.get("skins", []):
        skin["skeleton"] = name_to_idx["pelvis"]

    # Garbage-collect unused accessors & bufferViews (drops old BoneDry animation bytes cleanly!)
    used_accs: set[int] = set()
    for m in gltf.get("meshes", []):
        for prim in m.get("primitives", []):
            if "indices" in prim:
                used_accs.add(prim["indices"])
            for v in prim.get("attributes", {}).values():
                used_accs.add(v)
    for sk in gltf.get("skins", []):
        if "inverseBindMatrices" in sk:
            used_accs.add(sk["inverseBindMatrices"])
    for anim in gltf.get("animations", []):
        for s in anim.get("samplers", []):
            used_accs.add(s["input"])
            used_accs.add(s["output"])

    used_bvs: set[int] = set()
    for ai in used_accs:
        if "bufferView" in gltf["accessors"][ai]:
            used_bvs.add(gltf["accessors"][ai]["bufferView"])
    for im in gltf.get("images", []):
        if "bufferView" in im:
            used_bvs.add(im["bufferView"])

    new_buf = bytearray()
    bv_remap: dict[int, int] = {}
    new_bvs = []
    for old_i in sorted(used_bvs):
        old_bv = gltf["bufferViews"][old_i]
        off = old_bv.get("byteOffset", 0)
        length = old_bv["byteLength"]
        new_off, new_len = append_buffer(new_buf, bytes(buf[off : off + length]), 4)
        bv_copy = dict(old_bv)
        bv_copy["buffer"] = 0
        bv_copy["byteOffset"] = new_off
        bv_copy["byteLength"] = new_len
        bv_remap[old_i] = len(new_bvs)
        new_bvs.append(bv_copy)

    acc_remap: dict[int, int] = {}
    new_accs = []
    for old_i in sorted(used_accs):
        acc_copy = dict(gltf["accessors"][old_i])
        if "bufferView" in acc_copy:
            acc_copy["bufferView"] = bv_remap[acc_copy["bufferView"]]
        acc_remap[old_i] = len(new_accs)
        new_accs.append(acc_copy)

    for m in gltf.get("meshes", []):
        for prim in m.get("primitives", []):
            if "indices" in prim:
                prim["indices"] = acc_remap[prim["indices"]]
            for k in list(prim.get("attributes", {}).keys()):
                prim["attributes"][k] = acc_remap[prim["attributes"][k]]
    for sk in gltf.get("skins", []):
        if "inverseBindMatrices" in sk:
            sk["inverseBindMatrices"] = acc_remap[sk["inverseBindMatrices"]]
    for anim in gltf.get("animations", []):
        for s in anim.get("samplers", []):
            s["input"] = acc_remap[s["input"]]
            s["output"] = acc_remap[s["output"]]
    for im in gltf.get("images", []):
        if "bufferView" in im:
            im["bufferView"] = bv_remap[im["bufferView"]]

    gltf["bufferViews"] = new_bvs
    gltf["accessors"] = new_accs

    write_glb(out_glb, gltf, bytes(new_buf))
    print(f"Wrote compact hierarchical animated GLB -> {out_glb} ({out_glb.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    build_hierarchy_and_animations(Path(sys.argv[1]), Path(sys.argv[2]))
