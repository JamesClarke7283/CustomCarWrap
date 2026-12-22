"""Work out how a generated car sits in space, where its wheels are and what colour it is.

The AI returns a mesh in arbitrary orientation. The studio expects +X forward, +Y up,
wheels on y=0, centred, and one unit long, so this returns the matrix that gets it there.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np
import trimesh


class BadModel(ValueError):
    pass


def analyse(path: Path) -> dict:
    mesh = trimesh.load(path, file_type="glb", force="mesh", process=False)
    if not isinstance(mesh, trimesh.Trimesh) or len(mesh.faces) < 100:
        raise BadModel("no usable geometry")
    if getattr(mesh.visual, "uv", None) is None:
        raise BadModel("model has no texture coordinates")
    points = np.asarray(mesh.vertices, dtype=np.float64)
    if not np.isfinite(points).all():
        raise BadModel("model has invalid coordinates")

    yaw = _straighten(points)
    rotated = points @ _yaw(yaw).T
    if not _faces_forward(rotated):
        yaw += np.pi
        rotated = points @ _yaw(yaw).T

    low, high = rotated.min(0), rotated.max(0)
    ground = np.quantile(rotated[:, 1], 0.0005)
    scale = 1.0 / (high[0] - low[0])
    shift = np.array([-(low[0] + high[0]) / 2, -ground, -(low[2] + high[2]) / 2])
    matrix = np.eye(4)
    matrix[:3, :3] = scale * _yaw(yaw)
    matrix[:3, 3] = scale * shift
    placed = (rotated + shift) * scale

    colours, roughness, metalness = _surface(mesh)
    corners = placed[mesh.faces]
    cross = np.cross(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0])
    centres = corners.mean(1)

    return {
        "matrix": [float(v) for v in matrix.T.ravel()],  # column-major, as three.js reads it
        "size": [float(v) for v in (high - low) * scale],
        "wheels": _wheels(placed),
        **_paint(centres, cross, colours, roughness, metalness),
        "triangles": int(len(mesh.faces)),
    }


def _yaw(angle: float) -> np.ndarray:
    c, s = np.cos(angle), np.sin(angle)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def _straighten(points: np.ndarray) -> float:
    """Yaw that puts the length of the car on X: the tightest box around its footprint."""
    rng = np.random.default_rng(0)
    flat = points[:, [0, 2]]
    if len(flat) > 20_000:
        flat = flat[rng.choice(len(flat), 20_000, replace=False)]

    def spans(angles: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        c, s = np.cos(angles), np.sin(angles)
        x = flat[:, :1] * c + flat[:, 1:] * s
        z = -flat[:, :1] * s + flat[:, 1:] * c
        # Quantiles, so an aerial or a mirror doesn't tilt the whole car.
        return tuple(np.subtract(*np.quantile(v, [0.995, 0.005], axis=0)) for v in (x, z))

    coarse = np.radians(np.arange(0, 180, 2.0))
    x, z = spans(coarse)
    best = coarse[np.argmin(np.where(x >= z, x * z, np.inf))]
    fine = best + np.radians(np.arange(-2, 2.01, 0.1))
    x, z = spans(fine)
    return float(fine[np.argmin(x * z)])


def _faces_forward(points: np.ndarray) -> bool:
    """The bonnet is lower than the tail on nearly every car. The studio has a flip button."""
    low, high = points[:, 0].min(), points[:, 0].max()
    along = (points[:, 0] - low) / (high - low)

    def deck(start: float, end: float) -> float:
        bins = np.linspace(start, end, 9)
        tops = [
            np.quantile(points[(along >= a) & (along < b), 1], 0.99)
            for a, b in zip(bins[:-1], bins[1:], strict=True)
            if ((along >= a) & (along < b)).sum() > 10
        ]
        return float(np.mean(tops)) if tops else 0.0

    return deck(0.72, 0.97) <= deck(0.03, 0.28)


def _surface(mesh: trimesh.Trimesh) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Base colour (sRGB 0-1), roughness and metalness at the centre of each triangle."""
    uv = np.asarray(mesh.visual.uv)[mesh.faces].mean(1)
    material = mesh.visual.material

    def sample(image, channels: int) -> np.ndarray | None:
        if image is None:
            return None
        pixels = np.asarray(image.convert("RGB"))
        height, width = pixels.shape[:2]
        column = np.clip((uv[:, 0] % 1 * width).astype(int), 0, width - 1)
        # trimesh flips V on load, so V=1 is the top row.
        row = np.clip(((1 - uv[:, 1] % 1) * height).astype(int), 0, height - 1)
        # Only the picked pixels become floats. All of a 4096 px texture would take 200 MB.
        return pixels[row, column, :channels].astype(np.float32) / 255

    colours = sample(getattr(material, "baseColorTexture", None), 3)
    if colours is None:
        colours = np.full((len(uv), 3), 0.6, dtype=np.float32)
    packed = sample(getattr(material, "metallicRoughnessTexture", None), 3)
    if packed is None:
        return colours, np.full(len(uv), 0.3, np.float32), np.zeros(len(uv), np.float32)
    return colours, packed[:, 1], packed[:, 2]


def _wheels(placed: np.ndarray) -> list[dict]:
    """Measure each tyre's width at a few heights below the sills, where nothing else hangs.

    A circle resting on the ground and cut at height h has half-width c, so
    r = (c^2 + h^2) / 2h and every cut is an independent estimate. Squashed tyres read up to
    about 15% large; the studio's zone detection allows for that.
    """
    half_width = np.abs(placed[:, 2]).max()
    fits: dict[bool, list[tuple[float, float]]] = {True: [], False: []}
    for front in (True, False):
        for side in (1, -1):
            corner = placed[
                ((placed[:, 0] > 0) == front) & (placed[:, 2] * side > half_width * 0.4)
            ]
            low = corner[corner[:, 1] < 0.05]
            if len(low) < 50:
                continue
            ground = np.quantile(low[:, 1], 0.002)
            hub = np.median(low[low[:, 1] < ground + 0.012, 0])
            for h in (0.020, 0.026, 0.032, 0.038, 0.044):
                level = np.abs(corner[:, 1] - ground - h) < 0.003
                xs = corner[level & (np.abs(corner[:, 0] - hub) < 0.12), 0]
                if len(xs) < 20:
                    continue
                left, right = np.quantile(xs, [0.02, 0.98])
                r = (((right - left) / 2) ** 2 + h * h) / (2 * h)
                if 0.055 < r < 0.115:
                    fits[front].append(((left + right) / 2, r))
    wheels = []
    for front in (True, False):
        # One end can be hidden or badly formed; both axles nearly always wear the same size.
        own = fits[front]
        x = np.median([f[0] for f in own]) if own else (0.31 if front else -0.29)
        r = np.median([f[1] for f in own or fits[not front] or [(0, 0.074)]])
        wheels.append({"x": float(x), "y": float(r), "r": float(r)})
    return wheels


def _outermost(across: np.ndarray, along: np.ndarray, out: np.ndarray) -> np.ndarray:
    """Which points have nothing further out in front of them, on a 6 mm grid (car length 1)."""
    cells = np.round(np.stack([across, along], 1) / 0.006).astype(int)
    _, cell = np.unique(cells, axis=0, return_inverse=True)
    cell = cell.ravel()
    limit = np.full(cell.max() + 1, -np.inf)
    np.maximum.at(limit, cell, out)
    return out > limit[cell] - 0.006


def _paint(centres, cross, colours, roughness, metalness) -> dict:
    """The colour covering most of the doors and hood.

    Those are painted on every car. Counting the whole surface instead lets black win on a dark
    car, because tyres, grille, cabin and underside add up to more than the paint does. So do
    the dark inner layers that generated models often have just beneath each panel.

    Also returns the paint's usual roughness and metalness. Reflections baked into the
    texture change its colour but not those, which is how the studio recognises them. The doors'
    own finish comes separately: on a black car it's the only thing that tells paint from glass.
    """
    areas = np.linalg.norm(cross, axis=1)
    facing = cross / np.maximum(areas, 1e-12)[:, None]
    x, y, z = centres.T
    height, half_width = y.max(), np.abs(z).max()
    doors = (
        _outermost(x, y + 10 * (z > 0), np.abs(z))
        & (facing[:, 2] * np.sign(z) > 0.75)
        & (np.abs(z) > half_width * 0.72)
        & (np.abs(x) < 0.19)
        & (y > height * 0.35)
        & (y < height * 0.6)
    )
    hood = (
        _outermost(x, z, y)
        & (facing[:, 1] > 0.75)
        & (np.abs(z) < half_width * 0.7)
        & (x > 0.24)
        & (x < 0.42)
        & (y > height * 0.5)
        & (y < height * 0.8)
    )
    panel = doors | hood
    if areas[panel].sum() < areas.sum() * 0.002:
        panel = y > height * 0.2
    chosen, weight = colours[panel], areas[panel]
    keys = np.minimum((chosen * 10).astype(int), 9) @ np.array([100, 10, 1])
    votes = np.bincount(keys, weights=weight, minlength=1000)

    # Shading spreads one paint over several bins, so score each by all the area close to it.
    def close_to(key: int, reach: float = 0.13) -> np.ndarray:
        centre = (np.array([key // 100, key // 10 % 10, key % 10]) + 0.5) / 10
        return np.linalg.norm(chosen - centre, axis=1) < reach

    best = max(np.argsort(votes)[-12:], key=lambda k: weight[close_to(k)].sum())
    near = close_to(best, 0.2)
    colour = np.average(chosen[near], axis=0, weights=weight[near])
    painted = np.flatnonzero(panel)[near]
    door = painted[doors[painted]]
    if len(door) < 50:
        door = painted
    return {
        "paint": "#" + "".join(f"{round(float(c) * 255):02x}" for c in colour),
        "surface": [float(np.median(roughness[painted])), float(np.median(metalness[painted]))],
        "door": [float(np.median(roughness[door])), float(np.median(metalness[door]))],
    }
