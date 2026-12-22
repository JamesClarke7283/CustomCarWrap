import numpy as np
import pytest
import trimesh
from PIL import Image

from customcarwrap.analysis import analyse


def block(size, at, u):
    """A box whose whole surface takes its colour from one column of the texture."""
    mesh = trimesh.creation.box(size).subdivide().subdivide().subdivide()
    mesh.apply_translation(at)
    return mesh, np.tile([u, 0.5], (len(mesh.vertices), 1))


def write_car(path, paint):
    """Painted shell over a lot of black: tyres, cabin and floor outweigh the paint."""
    parts = [block((1.8, 0.6, 4.4), (0, 0.6, 0), 0.25), block((1.5, 0.5, 2.0), (0, 1.1, -0.6), 0.75)]
    parts += [block((1.6, 0.02, 4.2), (0, 0.32 + i * 0.05, 0), 0.75) for i in range(5)]
    # Generated models also hide dark layers just under the hood and behind the doors.
    for i in range(6):
        parts.append(block((1.6, 0.01, 4.2), (0, 0.70 + i * 0.03, 0), 0.75))
        parts += [block((0.01, 0.55, 4.2), (s * (0.86 - i * 0.03), 0.6, 0), 0.75) for s in (1, -1)]
    skin = Image.new("RGB", (2, 1), "#0a0a0a")
    skin.putpixel((0, 0), paint)
    finish = Image.new("RGB", (2, 1), (0, 100, 0))
    finish.putpixel((0, 0), (0, 12, 100))  # very shiny, slightly metallic
    mesh = trimesh.util.concatenate([m for m, _ in parts])
    mesh.visual = trimesh.visual.TextureVisuals(
        uv=np.vstack([uv for _, uv in parts]),
        material=trimesh.visual.material.PBRMaterial(
            baseColorTexture=skin, metallicRoughnessTexture=finish
        ),
    )
    path.write_bytes(mesh.export(file_type="glb"))


@pytest.mark.parametrize("paint", [(4, 30, 86), (200, 20, 28), (214, 220, 228), (12, 12, 12)])
def test_paint_is_read_from_the_panels_not_the_black_parts(tmp_path, paint):
    write_car(tmp_path / "car.glb", paint)
    meta = analyse(tmp_path / "car.glb")
    found = [int(meta["paint"][i : i + 2], 16) for i in (1, 3, 5)]
    assert found == pytest.approx(paint, abs=4)
    if max(paint) > 50:
        assert meta["surface"] == pytest.approx([12 / 255, 100 / 255], abs=0.01)
