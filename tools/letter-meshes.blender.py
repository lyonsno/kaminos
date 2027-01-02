"""Cut a line of text into one solid mesh per letter, from a real font file.

Run with Blender in the background (geometry only, no GPU):

  Blender -b --factory-startup --python tools/letter-meshes.blender.py -- \
    --text LYONS --font "/path/to/Face.ttf" --out-dir <dir> [--preview <png>]

Each inked character becomes its own closed, extruded GLB whose outer outline
is the font's own outline. The pivot sits on the baseline at the centre of the
letter's ink, so the positions in manifest.json lay the word out exactly as the
font sets it, kerning included. Letters stand in the XY plane, Y up, front
facing +Z, scaled by --size.

Re-running with the same arguments overwrites the same files.
"""
import argparse
import hashlib
import json
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

SCHEMA = 'kaminos.letter-meshes.v0'


def arguments():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--text', required=True)
    p.add_argument('--font', required=True, help='font file; a .ttc collection yields its first face')
    p.add_argument('--out-dir', required=True)
    p.add_argument('--size', type=float, default=1.0, help='Blender text size; capitals of a typical face stand about half of it')
    p.add_argument('--depth', type=float, default=0.24, help='front-to-back thickness, as a fraction of --size')
    p.add_argument('--bevel', type=float, default=0.012, help='edge bevel, as a fraction of --size; cut inward, the outline stays true')
    p.add_argument('--bevel-segments', type=int, default=2)
    p.add_argument('--curve-resolution', type=int, default=12)
    p.add_argument('--color', default='#c9b79a')
    p.add_argument('--roughness', type=float, default=0.78)
    p.add_argument('--metallic', type=float, default=0.0)
    p.add_argument('--preview', default=None, help='optional PNG of the set word, rendered on the CPU')
    return p.parse_args(argv)


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for block in iter(lambda: handle.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def text_object(body, font, args, solid):
    curve = bpy.data.curves.new('letters', 'FONT')
    curve.body = body
    curve.font = font
    curve.size = args.size
    curve.align_x = 'LEFT'
    curve.align_y = 'BOTTOM_BASELINE'
    curve.resolution_u = args.curve_resolution
    if solid:
        # A plain prism of the outline. The curve's own bevel leaves the caps
        # open wherever an inset serif folds over itself, so the edge is cut
        # afterwards on the closed mesh.
        curve.extrude = args.depth * args.size / 2
    obj = bpy.data.objects.new('letters', curve)
    bpy.context.collection.objects.link(obj)
    return obj


def discard(obj):
    data = obj.data
    bpy.data.objects.remove(obj, do_unlink=True)
    if data.users == 0:
        if isinstance(data, bpy.types.Mesh):
            bpy.data.meshes.remove(data)
        else:
            bpy.data.curves.remove(data)


def outline_starts(body, font, args):
    """First point of every outline contour of `body`, in the order the font sets them."""
    obj = text_object(body, font, args, solid=False)
    bpy.context.view_layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    curve = obj.evaluated_get(graph).to_curve(graph)
    starts = []
    for spline in curve.splines:
        if spline.bezier_points:
            starts.append(Vector(spline.bezier_points[0].co))
        else:
            starts.append(Vector(spline.points[0].co.xyz))
    obj.evaluated_get(graph).to_curve_clear()
    discard(obj)
    return starts


def letter_mesh(char, font, args):
    obj = text_object(char, font, args, solid=True)
    bpy.context.view_layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(obj.evaluated_get(graph))
    discard(obj)
    work = bmesh.new()
    work.from_mesh(mesh)
    # Caps and walls arrive as separate sheets whose rims agree only to float precision.
    bmesh.ops.remove_doubles(work, verts=work.verts, dist=1e-4 * args.size)
    bmesh.ops.dissolve_degenerate(work, edges=work.edges, dist=1e-7 * args.size)
    bmesh.ops.recalc_face_normals(work, faces=work.faces)
    if args.bevel > 0 and all(len(edge.link_faces) == 2 for edge in work.edges):
        rim = [edge for edge in work.edges if edge.calc_face_angle(0.0) > 1.0
               and abs(abs(edge.verts[0].co.z) - args.depth * args.size / 2) < 1e-5 * args.size
               and abs(edge.verts[0].co.z - edge.verts[1].co.z) < 1e-5 * args.size]
        bmesh.ops.bevel(work, geom=rim, offset=args.bevel * args.size, offset_type='OFFSET',
                        segments=args.bevel_segments, profile=0.5, affect='EDGES', clamp_overlap=True)
    bmesh.ops.triangulate(work, faces=work.faces)
    bmesh.ops.recalc_face_normals(work, faces=work.faces)
    open_edges = sum(1 for edge in work.edges if len(edge.link_faces) != 2)
    if open_edges and os.environ.get('LETTER_MESHES_DEBUG'):
        for edge in [e for e in work.edges if len(e.link_faces) != 2][:12]:
            a, b = edge.verts
            print('open', len(edge.link_faces), [round(v, 5) for v in a.co], [round(v, 5) for v in b.co])
    for face in work.faces:
        face.smooth = True
    for edge in work.edges:
        # Keep the face of the letter flat and its bevel round.
        edge.smooth = len(edge.link_faces) == 2 and edge.calc_face_angle(0.0) < 0.5
    work.to_mesh(mesh)
    work.free()
    return mesh, open_edges


def bounds(mesh):
    low = Vector((float('inf'),) * 3)
    high = Vector((float('-inf'),) * 3)
    for vertex in mesh.vertices:
        for axis in range(3):
            low[axis] = min(low[axis], vertex.co[axis])
            high[axis] = max(high[axis], vertex.co[axis])
    return low, high


def material(args):
    rgb = [int(args.color.lstrip('#')[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in rgb]
    mat = bpy.data.materials.new('letter')
    if mat.node_tree is None:
        mat.use_nodes = True
    shader = mat.node_tree.nodes['Principled BSDF']
    shader.inputs['Base Color'].default_value = (*linear, 1.0)
    shader.inputs['Roughness'].default_value = args.roughness
    shader.inputs['Metallic'].default_value = args.metallic
    return mat


def looking_back_along(direction):
    """Orientation of a camera or lamp sitting out along `direction`, facing the
    origin, with the letters' up (+Y) kept up. Blender's own tracking keeps +Z
    up, which lays a word standing in XY on its side."""
    z = direction.normalized()
    x = Vector((0.0, 1.0, 0.0)).cross(z).normalized()
    y = z.cross(x)
    return Matrix((x, y, z)).transposed()


def render_preview(path, objects, args):
    scene = bpy.context.scene
    low = Vector((float('inf'),) * 3)
    high = Vector((float('-inf'),) * 3)
    for obj in objects:
        for corner in obj.bound_box:
            point = obj.matrix_world @ Vector(corner)
            for axis in range(3):
                low[axis] = min(low[axis], point[axis])
                high[axis] = max(high[axis], point[axis])
    centre = (low + high) / 2
    width, height = high.x - low.x, high.y - low.y
    camera_data = bpy.data.cameras.new('preview')
    camera_data.type = 'ORTHO'
    camera_data.ortho_scale = max(width * 1.2, height * 3.6)
    camera = bpy.data.objects.new('preview', camera_data)
    scene.collection.objects.link(camera)
    # Three-quarter view, so depth and bevel show as well as the outline.
    direction = Vector((0.45, 0.28, 1.0)).normalized()
    camera.location = centre + direction * (width + height) * 3
    camera.rotation_euler = looking_back_along(direction).to_euler()
    scene.camera = camera
    sun_data = bpy.data.lights.new('key', 'SUN')
    sun_data.energy = 3.0
    sun = bpy.data.objects.new('key', sun_data)
    sun.rotation_euler = looking_back_along(Vector((-0.5, 0.6, 1.0)).normalized()).to_euler()
    scene.collection.objects.link(sun)
    world = bpy.data.worlds.new('preview')
    if world.node_tree is None:
        world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.02, 0.02, 0.024, 1.0)
    scene.world = world
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 24
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 480
    scene.render.filepath = path
    scene.render.image_settings.file_format = 'PNG'
    bpy.ops.render.render(write_still=True)


def main():
    args = arguments()
    font_path = os.path.abspath(args.font)
    out_dir = os.path.abspath(args.out_dir)
    os.makedirs(out_dir, exist_ok=True)
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    font = bpy.data.fonts.load(font_path)
    shared_material = material(args)

    word = outline_starts(args.text, font, args)
    cursor = 0
    letters, placed = [], []
    for index, char in enumerate(args.text):
        alone = outline_starts(char, font, args)
        if not alone:
            continue  # whitespace, or a character this face does not draw
        if cursor + len(alone) > len(word):
            raise SystemExit(f'Outline count of {char!r} does not fit the set line; the face may substitute glyphs in context')
        offsets = [word[cursor + k] - alone[k] for k in range(len(alone))]
        cursor += len(alone)
        if any((offset - offsets[0]).length > 1e-5 * args.size for offset in offsets):
            raise SystemExit(f'Contours of {char!r} at position {index} moved separately; the set line does not match the single glyph')
        mesh, open_edges = letter_mesh(char, font, args)
        if open_edges:
            raise SystemExit(f'{char!r} at position {index} is not a closed solid ({open_edges} open edges)')
        low, high = bounds(mesh)
        pivot = Vector(((low.x + high.x) / 2, 0.0, 0.0))
        mesh.transform(Matrix.Translation(-pivot))
        mesh.materials.append(shared_material)
        name = f'{index:02d}-U+{ord(char):04X}'
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        position = Vector((offsets[0].x + pivot.x, offsets[0].y, 0.0))
        path = os.path.join(out_dir, name + '.glb')
        for other in bpy.data.objects:
            other.select_set(other is obj)
        bpy.context.view_layer.objects.active = obj
        # Blender's XY text plane is written unchanged: glTF X right, Y up, +Z front.
        bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=False,
                                  export_apply=True, export_animations=False, export_cameras=False, export_lights=False)
        obj.location = position
        placed.append(obj)
        low, high = bounds(mesh)
        letters.append({
            'index': index, 'character': char, 'codepoint': f'U+{ord(char):04X}', 'file': name + '.glb',
            'sha256': sha256(path), 'position': [round(v, 6) for v in position],
            'bounds': {'min': [round(v, 6) for v in low], 'max': [round(v, 6) for v in high]},
            'triangles': len(mesh.polygons), 'vertices': len(mesh.vertices),
        })
    if cursor != len(word):
        raise SystemExit(f'{len(word) - cursor} outline contours of the set line belong to no single character')
    if not letters:
        raise SystemExit('The face draws none of the requested characters')

    preview = None
    if args.preview:
        preview = os.path.abspath(args.preview)
        bpy.context.view_layer.update()
        render_preview(preview, placed, args)

    manifest = {
        'schema': SCHEMA, 'text': args.text,
        'font': {'path': font_path, 'sha256': sha256(font_path), 'name': font.name},
        'frame': 'X right, Y up, front faces +Z; pivot on the baseline at the centre of each letter\'s ink',
        'size': args.size, 'depth': args.depth, 'bevel': args.bevel, 'bevelSegments': args.bevel_segments,
        'curveResolution': args.curve_resolution,
        'material': {'color': args.color, 'roughness': args.roughness, 'metallic': args.metallic},
        'blender': bpy.app.version_string, 'preview': preview, 'letters': letters,
    }
    with open(os.path.join(out_dir, 'manifest.json'), 'w') as handle:
        json.dump(manifest, handle, indent=2, ensure_ascii=False)
        handle.write('\n')
    print(f'letter-meshes: {len(letters)} letters of {args.text!r} in {font.name} -> {out_dir}')


main()
