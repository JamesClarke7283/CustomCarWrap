"""Rebuild static/models/sample.glb from Khronos' CarConcept (CC BY 4.0).

    blender -b --python scripts/prepare_sample_car.py -- CarConcept.glb sample.glb

Joins parts by material and gives painted panels and glass one shared, non-overlapping UV
atlas called "wrap", which the studio needs for masking and for baking exports.
"""

import math
import sys

import bpy

source, target = sys.argv[sys.argv.index("--") + 1 :]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=source)

groups = {}
for ob in list(bpy.context.scene.objects):
    if ob.type != "MESH":
        continue
    world = ob.matrix_world.copy()
    ob.parent = None
    ob.data = ob.data.copy()
    ob.data.transform(world)
    ob.matrix_world.identity()
    if world.determinant() < 0:
        ob.data.flip_normals()
    slot = ob.data.materials[0].name if ob.data.materials else "Trim"
    group = "paint" if slot.startswith("Paint") else "glass" if slot.startswith("Glass") else slot
    if group.startswith("Rim"):
        group = "rim"
    uvs = ob.data.uv_layers
    while len(uvs) > 1:
        uvs.remove(uvs[-1])
    if not uvs:
        uvs.new(name="base")
    uvs[0].name = "base"
    groups.setdefault(group, []).append(ob)

for ob in list(bpy.context.scene.objects):
    if ob.type != "MESH":
        bpy.data.objects.remove(ob)

joined = {}
for group, members in groups.items():
    bpy.ops.object.select_all(action="DESELECT")
    for ob in members:
        ob.select_set(True)
    bpy.context.view_layer.objects.active = members[0]
    if len(members) > 1:
        bpy.ops.object.join()
    members[0].name = members[0].data.name = group
    joined[group] = members[0]

bpy.ops.object.select_all(action="DESELECT")
for group in ("paint", "glass"):
    ob = joined[group]
    ob.data.uv_layers.new(name="wrap")
    ob.data.uv_layers.active = ob.data.uv_layers["wrap"]
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
bpy.ops.object.mode_set(mode="EDIT")
bpy.ops.mesh.select_all(action="SELECT")
bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.002)
bpy.ops.object.mode_set(mode="OBJECT")

bpy.ops.export_scene.gltf(
    filepath=target,
    export_format="GLB",
    export_animations=False,
    export_extras=False,
)
for name, ob in joined.items():
    print("GROUP", name, len(ob.data.polygons), [m.name for m in ob.data.materials])
