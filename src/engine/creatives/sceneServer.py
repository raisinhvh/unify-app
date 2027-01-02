"""One Blender process per creative; stdout replies are isolated from user scripts."""
import contextlib
import io
import json
import math
import os
import random
import sys
import time
import traceback
import warnings

import bpy
import mathutils
from mathutils import Euler, Vector
from bpy_extras.object_utils import world_to_camera_view

PREFIX = '@@unify '
REAL_STDOUT = sys.stdout
WIDTH = 1920
HEIGHT = 1080
NAMESPACE = {}
GEOMETRY = {'MESH', 'CURVE', 'SURFACE', 'FONT', 'META', 'VOLUME', 'POINTCLOUD'}
EDGES = ((0, 1), (0, 3), (0, 4), (1, 2), (1, 5), (2, 3), (2, 6),
         (3, 7), (4, 5), (4, 7), (5, 6), (6, 7))


def size():
    render = bpy.context.scene.render
    render.resolution_x = WIDTH
    render.resolution_y = HEIGHT
    render.resolution_percentage = 100
    render.pixel_aspect_x = 1
    render.pixel_aspect_y = 1


def camera():
    scene = bpy.context.scene
    if scene.camera and scene.camera.name in bpy.data.objects:
        return scene.camera
    for obj in scene.objects:
        if obj.type == 'CAMERA':
            scene.camera = obj
            return obj
    return None


def visible(obj):
    return not obj.hide_render and not obj.hide_get() and not obj.hide_viewport


def subject(name, objects=(), backdrop=False):
    scene = bpy.context.scene
    collection = bpy.data.collections.get(name)
    if collection is None or not collection.get('_unify_subject', False):
        collection = bpy.data.collections.new(name)
        scene.collection.children.link(collection)
    elif collection.name not in scene.collection.children:
        scene.collection.children.link(collection)
    collection['_unify_subject'] = True
    collection['_unify_backdrop'] = bool(backdrop)
    additions = set()
    for obj in objects:
        additions.add(obj)
        additions.update(obj.children_recursive)
    for obj in additions:
        for old in tuple(obj.users_collection):
            old.objects.unlink(obj)
        collection.objects.link(obj)
    return collection


def remove_subject(name):
    collection = bpy.data.collections.get(name)
    if not collection or not collection.get('_unify_subject', False):
        return
    for obj in tuple(collection.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.collections.remove(collection)


def import_asset(path, name):
    ext = os.path.splitext(path)[1].lower()
    before = set(bpy.data.objects)
    if ext == '.fbx':
        bpy.ops.import_scene.fbx(filepath=path)
    elif ext == '.obj':
        if hasattr(bpy.ops.wm, 'obj_import'):
            bpy.ops.wm.obj_import(filepath=path)
        else:
            bpy.ops.import_scene.obj(filepath=path)
    elif ext in ('.gltf', '.glb'):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == '.stl':
        bpy.ops.wm.stl_import(filepath=path)
    elif ext == '.ply':
        bpy.ops.wm.ply_import(filepath=path)
    elif ext in ('.usd', '.usda', '.usdc', '.usdz'):
        bpy.ops.wm.usd_import(filepath=path)
    elif ext == '.blend':
        with bpy.data.libraries.load(path, link=False) as (source, destination):
            destination.objects = list(source.objects)
        for obj in destination.objects:
            if obj and not obj.users_collection:
                bpy.context.scene.collection.objects.link(obj)
    elif ext in ('.rbxm', '.rbxl', '.rbxmx', '.rbxlx'):
        raise ValueError('Roblox files must be exported to FBX, OBJ or GLB first.')
    else:
        raise ValueError('Unsupported model format: %s. Export to FBX, OBJ or GLB first.' % ext)
    added = list(set(bpy.data.objects) - before)
    if not added:
        raise ValueError('The model contains no objects.')
    roots = [obj for obj in added if obj.parent not in added]
    if len(roots) == 1:
        root = roots[0]
    else:
        root = bpy.data.objects.new(name + ' root', None)
        bpy.context.scene.collection.objects.link(root)
        origin = sum((obj.matrix_world.translation for obj in roots), Vector()) / len(roots)
        root.location = origin
        for obj in roots:
            transform = obj.matrix_world.copy()
            obj.parent = root
            obj.matrix_world = transform
        added.append(root)
    subject(name, added)
    return root


def linear_channel(value):
    return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4


def material(name, color, roughness=0.6, metallic=0.0, emission=0.0):
    if isinstance(color, str):
        value = color.lstrip('#')
        if len(value) != 6:
            raise ValueError('A material colour must be six hex digits.')
        # Hex colours are what the eye sees; Blender's shaders expect linear light.
        rgb = tuple(linear_channel(int(value[i:i + 2], 16) / 255) for i in (0, 2, 4))
    else:
        rgb = tuple(color[:3])
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.diffuse_color = (*rgb, 1)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get('Principled BSDF')
    if shader:
        shader.inputs['Base Color'].default_value = (*rgb, 1)
        shader.inputs['Roughness'].default_value = max(0, min(1, roughness))
        shader.inputs['Metallic'].default_value = max(0, min(1, metallic))
        shader.inputs['Emission Color'].default_value = (*rgb, 1)
        shader.inputs['Emission Strength'].default_value = max(0, emission)
    return mat


def look_at(obj, target):
    bpy.context.view_layer.update()
    point = target.matrix_world.translation if isinstance(target, bpy.types.Object) else Vector(target)
    direction = point - obj.matrix_world.translation
    if direction.length < 1e-8:
        return
    axis = '-Z' if obj.type in {'CAMERA', 'LIGHT'} else '-Y'
    rotation = direction.to_track_quat(axis, 'Y').to_matrix().to_4x4()
    desired = mathutils.Matrix.Translation(obj.matrix_world.translation) @ rotation
    obj.matrix_world = desired
    # Local rotation properties are what Blender's render dependency graph evaluates.
    local_rotation = direction.to_track_quat(axis, 'Y')
    if obj.parent:
        local_rotation = obj.parent.matrix_world.to_quaternion().inverted() @ local_rotation
    if obj.rotation_mode == 'QUATERNION':
        obj.rotation_quaternion = local_rotation
    elif obj.rotation_mode == 'AXIS_ANGLE':
        axis, angle = local_rotation.to_axis_angle()
        obj.rotation_axis_angle = (angle, *axis)
    else:
        obj.rotation_euler = local_rotation.to_euler(obj.rotation_mode)
    bpy.context.view_layer.update()


def has_geometry(obj):
    return obj.type in GEOMETRY or bool(obj.instance_collection and any(
        child.type in GEOMETRY for child in obj.instance_collection.all_objects))


def object_bounds(obj, depsgraph):
    if not visible(obj):
        return
    if obj.type in GEOMETRY:
        evaluated = obj.evaluated_get(depsgraph)
        yield [evaluated.matrix_world @ Vector(corner) for corner in evaluated.bound_box]
    if obj.instance_collection:
        for child in obj.instance_collection.all_objects:
            if child.type not in GEOMETRY or not visible(child):
                continue
            evaluated = child.evaluated_get(depsgraph)
            transform = obj.matrix_world @ evaluated.matrix_world
            yield [transform @ Vector(corner) for corner in evaluated.bound_box]


def geometry_points(objects, depsgraph=None):
    depsgraph = depsgraph or bpy.context.evaluated_depsgraph_get()
    for obj in objects:
        for corners in object_bounds(obj, depsgraph):
            yield from corners


def frame_points(cam, points, margin=0.06):
    points = list(points)
    if not points:
        return
    margin = max(0, min(0.4, float(margin)))
    scene = bpy.context.scene
    size()
    if cam.data.type == 'ORTHO':
        centre = sum(points, Vector()) / len(points)
        look_at(cam, centre)
        local = [cam.matrix_world.inverted() @ point for point in points]
        xs = [p.x for p in local]
        ys = [p.y for p in local]
        cam.data.ortho_scale = max((max(xs) - min(xs)) * HEIGHT / WIDTH,
                                   max(ys) - min(ys)) / max(0.01, 1 - 2 * margin) * 1.08
        cam.data.shift_x = -(max(xs) + min(xs)) / (2 * cam.data.ortho_scale * WIDTH / HEIGHT)
        cam.data.shift_y = -(max(ys) + min(ys)) / (2 * cam.data.ortho_scale)
        return
    cam.data.shift_x = 0
    cam.data.shift_y = 0
    bpy.context.view_layer.update()
    centre = sum(points, Vector()) / len(points)
    forward = (cam.matrix_world.to_quaternion() @ Vector((0, 0, -1))).normalized()
    # Slide the camera sideways instead of turning it: the chosen angle stays, and no large lens shift distorts the picture.
    offset = centre - cam.matrix_world.translation
    cam.location += offset - forward * offset.dot(forward)
    bpy.context.view_layer.update()
    for _ in range(12):
        inverse = cam.matrix_world.inverted()
        local = [inverse @ point for point in points]
        depth_min = min(-point.z for point in local)
        if depth_min < cam.data.clip_start * 2:
            cam.location -= forward * (cam.data.clip_start * 2 - depth_min + 0.1)
            bpy.context.view_layer.update()
            continue
        projected = [world_to_camera_view(scene, cam, point) for point in points]
        xs = [p.x for p in projected]
        ys = [p.y for p in projected]
        span = max((max(xs) - min(xs)), (max(ys) - min(ys)))
        desired = 1 - 2 * margin
        ratio = span / desired
        if abs(ratio - 1) < 0.002:
            break
        depth = max(0.1, (centre - cam.matrix_world.translation).dot(forward))
        cam.location -= forward * depth * (ratio - 1) * 0.85
        bpy.context.view_layer.update()
    projected = [world_to_camera_view(scene, cam, point) for point in points]
    xs = [p.x for p in projected]
    ys = [p.y for p in projected]
    cam.data.shift_x += ((max(xs) + min(xs)) / 2 - 0.5) * (WIDTH / HEIGHT if WIDTH > HEIGHT else 1)
    cam.data.shift_y += ((max(ys) + min(ys)) / 2 - 0.5) * (HEIGHT / WIDTH if HEIGHT > WIDTH else 1)


def frame_subjects(names, margin=0.06):
    cam = camera()
    if cam is None:
        raise ValueError('There is no camera.')
    if isinstance(names, str):
        names = [names]
    groups = [bpy.data.collections.get(name) for name in names]
    objects = {obj for group in groups if group for obj in group.all_objects}
    if not objects:
        raise ValueError('No geometry found for the named subjects.')
    frame_points(cam, geometry_points(objects), margin)


def refresh_namespace():
    global NAMESPACE
    NAMESPACE = {'bpy': bpy, 'mathutils': mathutils, 'Vector': Vector, 'Euler': Euler,
                 'math': math, 'random': random, 'subject': subject, 'import_asset': import_asset,
                 'material': material, 'look_at': look_at, 'frame_subjects': frame_subjects,
                 'remove_subject': remove_subject, '__name__': '__creative__'}


def open_scene(command):
    global WIDTH, HEIGHT
    WIDTH, HEIGHT = int(command['width']), int(command['height'])
    if not 128 <= WIDTH <= 4096 or not 128 <= HEIGHT <= 4096:
        raise ValueError('Picture size must be between 128 and 4096 pixels.')
    if command.get('blend'):
        bpy.ops.wm.open_mainfile(filepath=command['blend'], load_ui=False)
    else:
        bpy.ops.wm.read_factory_settings(use_empty=True)
        scene = bpy.context.scene
        bpy.ops.object.camera_add(location=(5, -8, 5))
        cam = bpy.context.object
        cam.name = 'Camera'
        look_at(cam, (0, 0, 0.8))
        scene.camera = cam
        scene.world = bpy.data.worlds.new('Neutral world')
        scene.world.color = (0.17, 0.17, 0.17)
    if command.get('fps'):
        render = bpy.context.scene.render
        fps = float(command['fps'])
        render.fps = round(fps)
        render.fps_base = round(fps) / fps
    size()
    refresh_namespace()


def subject_groups():
    scene = bpy.context.scene
    scene_objects = set(scene.objects)
    assigned = set()
    groups = []
    for group in bpy.data.collections:
        if not group.get('_unify_subject', False):
            continue
        objects = {obj for obj in group.all_objects if obj in scene_objects}
        assigned.update(objects)
        if any(has_geometry(obj) and visible(obj) for obj in objects):
            groups.append((group.name, objects, bool(group.get('_unify_backdrop', False))))
    loose = {}
    for obj in scene_objects:
        if obj in assigned or not has_geometry(obj) or not visible(obj):
            continue
        root = obj
        while root.parent and root.parent not in assigned:
            root = root.parent
        loose.setdefault(root, set()).add(obj)
    for root, members in loose.items():
        groups.append((root.name, members, False))
    return groups


def projected_box(objects, cam, depsgraph):
    if cam is None:
        return None
    scene = bpy.context.scene
    inverse = cam.matrix_world.inverted()
    points = []
    near = max(cam.data.clip_start, 0.001) * 1.001
    for obj in objects:
        for world_corners in object_bounds(obj, depsgraph):
            corners = [inverse @ point for point in world_corners]
            clipped = [p for p in corners if -p.z >= near]
            if cam.data.type != 'ORTHO':
                for a, b in EDGES:
                    first, second = corners[a], corners[b]
                    da, db = -first.z, -second.z
                    if (da >= near) != (db >= near):
                        clipped.append(first.lerp(second, (near - da) / (db - da)))
            for point in clipped:
                projected = world_to_camera_view(scene, cam, cam.matrix_world @ point)
                points.append((projected.x, 1 - projected.y))
    if not points:
        return None
    left = min(point[0] for point in points)
    top = min(point[1] for point in points)
    return {'x': left, 'y': top, 'width': max(point[0] for point in points) - left,
            'height': max(point[1] for point in points) - top}


def lighting():
    scene = bpy.context.scene
    for obj in scene.objects:
        if obj.type == 'LIGHT' and visible(obj):
            return True
    for mat in bpy.data.materials:
        if not mat.use_nodes:
            continue
        for node in mat.node_tree.nodes:
            if node.type == 'EMISSION' and node.inputs['Strength'].default_value > 0:
                return True
            if node.type == 'BSDF_PRINCIPLED' and node.inputs['Emission Strength'].default_value > 0:
                return True
    world = scene.world
    if world and world.use_nodes:
        for node in world.node_tree.nodes:
            if node.type == 'BACKGROUND' and node.inputs['Strength'].default_value > 0.4:
                return True
    return False


def describe():
    # Project checks in the enforced format even if the last script changed render settings.
    size()
    cam = camera()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    subjects = []
    checks = [{'id': 'size', 'level': 'ok', 'text': 'Size is %d x %d' % (WIDTH, HEIGHT)}]
    if cam is None:
        checks.append({'id': 'camera', 'level': 'warn', 'text': 'There is no camera'})
    for name, objects, backdrop in subject_groups():
        box = projected_box(objects, cam, depsgraph)
        item = {'name': name, 'backdrop': backdrop}
        if box:
            item['box'] = box
        subjects.append(item)
        if backdrop or cam is None or len(checks) >= 8:
            continue
        if box is None or box['x'] >= 1 or box['y'] >= 1 or box['x'] + box['width'] <= 0 or box['y'] + box['height'] <= 0:
            text = name + ' is out of view'
        else:
            sides = []
            if box['y'] < -0.005:
                sides.append('top')
            if box['y'] + box['height'] > 1.005:
                sides.append('bottom')
            if box['x'] < -0.005:
                sides.append('left')
            if box['x'] + box['width'] > 1.005:
                sides.append('right')
            if sides:
                text = name + ' is cut off at the ' + ' and '.join(sides)
            elif box['width'] < 0.08 and box['height'] < 0.08:
                text = name + ' is very small in the frame'
            else:
                continue
        checks.append({'id': 'subject:' + name, 'level': 'warn', 'text': text})
    if not lighting() and len(checks) < 8:
        checks.append({'id': 'lighting', 'level': 'warn', 'text': 'There are no lights, so the final picture will be dark'})
    return subjects, checks


def preview_engine(help_view=False):
    scene = bpy.context.scene
    if not help_view and lighting():
        try:
            scene.render.engine = 'BLENDER_EEVEE' if bpy.app.version[0] >= 5 else 'BLENDER_EEVEE_NEXT'
            if hasattr(scene, 'eevee'):
                scene.eevee.taa_render_samples = 16
            return
        except Exception:
            pass
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.color_type = 'MATERIAL'
    scene.display.shading.show_cavity = True
    scene.display.shading.show_shadows = True
    scene.display.shading.background_type = 'VIEWPORT'
    scene.display.shading.background_color = (0.07, 0.09, 0.13)


def object_state(obj):
    """Keep native rotation values too: restoring only a quaternion changes Euler-mode objects."""
    data = obj.data
    state = {'location': obj.location.copy(), 'rotation_mode': obj.rotation_mode,
             'rotation_euler': obj.rotation_euler.copy(), 'rotation_quaternion': obj.rotation_quaternion.copy(),
             'rotation_axis_angle': tuple(obj.rotation_axis_angle), 'scale': obj.scale.copy(),
             'matrix_basis': obj.matrix_basis.copy(), 'matrix_parent_inverse': obj.matrix_parent_inverse.copy(),
             'matrix_world': obj.matrix_world.copy(), 'quaternion': obj.matrix_basis.to_quaternion(),
             'data': data}
    if obj.type == 'CAMERA':
        state['camera'] = (data.lens, data.shift_x, data.shift_y)
    elif obj.type == 'LIGHT':
        state['light'] = (data.energy, tuple(data.color))
    return state


def restore_object(obj, state):
    obj.rotation_mode = state['rotation_mode']
    obj.matrix_parent_inverse = state['matrix_parent_inverse']
    obj.matrix_basis = state['matrix_basis']
    obj.location = state['location']
    obj.rotation_euler = state['rotation_euler']
    obj.rotation_quaternion = state['rotation_quaternion']
    obj.rotation_axis_angle = state['rotation_axis_angle']
    obj.scale = state['scale']
    data = state['data']
    if obj.data == data and 'camera' in state:
        data.lens, data.shift_x, data.shift_y = state['camera']
    if obj.data == data and 'light' in state:
        data.energy, data.color = state['light']


def simple_materials():
    result = {}
    for mat in bpy.data.materials:
        shader = mat.node_tree.nodes.get('Principled BSDF') if mat.use_nodes and mat.node_tree else None
        color = tuple(shader.inputs['Base Color'].default_value) if shader and 'Base Color' in shader.inputs else None
        result[mat] = (tuple(mat.diffuse_color), color)
    return result


def geometry_signature(obj):
    data = obj.data
    if data is None:
        return None
    counts = (len(data.vertices), len(data.edges), len(data.polygons)) if obj.type == 'MESH' else ()
    # Sample positions as well as counts so common in-place mesh edits show up without copying a large mesh.
    sample = tuple(tuple(data.vertices[i].co) for i in range(0, len(data.vertices), max(1, len(data.vertices) // 32))) if obj.type == 'MESH' else ()
    return (data.as_pointer(), data.name, counts, sample)


def scene_state():
    bpy.context.view_layer.update()
    objects = {obj: object_state(obj) for obj in bpy.context.scene.objects}
    materials = simple_materials()
    signatures = {}
    for obj, state in objects.items():
        slots = tuple((slot.material.as_pointer(), slot.material.name, materials.get(slot.material))
                      if slot.material else None for slot in obj.material_slots)
        signatures[obj] = (tuple(state['matrix_basis']), tuple(state['matrix_parent_inverse']),
                           tuple(state['matrix_world']), state['rotation_mode'],
                           tuple(state['location']), tuple(state['scale']),
                           tuple(state['rotation_euler']), tuple(state['rotation_quaternion']),
                           tuple(state['rotation_axis_angle']), geometry_signature(obj), slots,
                           state.get('camera'), state.get('light'))
    groups = {name: set(objects) for name, objects, _ in subject_groups()}
    return objects, materials, signatures, groups


def changed_subjects(before):
    _, _, signatures, groups = before
    current = scene_state()
    result = [name for name in groups if name not in current[3]]
    for name, objects in current[3].items():
        if name not in groups or objects != groups[name] or any(
                signatures.get(obj) != current[2][obj] for obj in objects):
            result.append(name)
    return sorted(result)


def motion_safe(obj):
    data = obj.data
    return not (obj.animation_data or obj.constraints or
                (data and data.animation_data) or
                any(child.animation_data or child.constraints for child in obj.children))


def ease(value):
    return value * value * (3 - 2 * value)


@contextlib.contextmanager
def preview_settings(long_side, help_view=False):
    scene = bpy.context.scene
    render = scene.render
    image = render.image_settings
    previous = (render.engine, render.resolution_x, render.resolution_y, render.resolution_percentage,
                render.pixel_aspect_x, render.pixel_aspect_y, image.file_format, image.quality,
                render.filepath, render.film_transparent, image.color_mode, image.color_depth)
    old_samples = scene.eevee.taa_render_samples if hasattr(scene, 'eevee') else None
    shading = scene.display.shading
    old_shading = (shading.light, shading.color_type, shading.show_cavity, shading.show_shadows,
                   shading.background_type, tuple(shading.background_color))
    try:
        preview_engine(help_view)
        ratio = max(1, min(4096, int(long_side))) / max(WIDTH, HEIGHT)
        render.resolution_x = max(1, round(WIDTH * ratio))
        render.resolution_y = max(1, round(HEIGHT * ratio))
        render.resolution_percentage = 100
        render.pixel_aspect_x = render.pixel_aspect_y = 1
        image.file_format = 'JPEG'
        image.quality = 88
        image.color_mode = 'RGB'
        image.color_depth = '8'
        render.film_transparent = False
        yield render
    finally:
        (render.engine, render.resolution_x, render.resolution_y, render.resolution_percentage,
         render.pixel_aspect_x, render.pixel_aspect_y, image.file_format, image.quality,
         render.filepath, render.film_transparent, image.color_mode, image.color_depth) = previous
        if old_samples is not None:
            scene.eevee.taa_render_samples = old_samples
        (shading.light, shading.color_type, shading.show_cavity, shading.show_shadows,
         shading.background_type, shading.background_color) = old_shading


def preview_picture(render):
    try:
        bpy.ops.render.render(write_still=True)
    except Exception:
        if render.engine == 'BLENDER_WORKBENCH':
            raise
        preview_engine(True)
        bpy.ops.render.render(write_still=True)


def motion_pictures(before, command):
    request = command.get('motion')
    if not request:
        return []
    objects, materials, _, _ = before
    final = {obj: object_state(obj) for obj in objects if obj.name in bpy.context.scene.objects}
    final_materials = simple_materials()
    tint = [(mat, old, final_materials[mat]) for mat, old in materials.items()
            if mat in final_materials and old != final_materials[mat]]
    moving = [(obj, old, final[obj]) for obj, old in objects.items() if obj in final and motion_safe(obj)
              and (old['matrix_basis'] != final[obj]['matrix_basis'] or
                   old.get('camera') != final[obj].get('camera') or old.get('light') != final[obj].get('light'))]
    if not moving or bpy.context.scene.camera is None:
        return []
    count = max(0, min(30, int(request['frames'])))
    if not count:
        return []
    paths = []
    folder = request['folder']
    start = time.perf_counter()
    try:
        os.makedirs(folder, exist_ok=True)
        with preview_settings(request['longSide']) as render:
            for index in range(count):
                t = ease((index + 1) / (count + 1))
                for obj, old, new in moving:
                    obj.location = old['location'].lerp(new['location'], t)
                    obj.rotation_mode = 'QUATERNION'
                    obj.rotation_quaternion = old['quaternion'].slerp(new['quaternion'], t)
                    obj.scale = old['scale'].lerp(new['scale'], t)
                    if 'camera' in old and obj.data == old['data']:
                        obj.data.lens = old['camera'][0] * (1 - t) + new['camera'][0] * t
                        obj.data.shift_x = old['camera'][1] * (1 - t) + new['camera'][1] * t
                        obj.data.shift_y = old['camera'][2] * (1 - t) + new['camera'][2] * t
                    if 'light' in old and obj.data == old['data']:
                        obj.data.energy = old['light'][0] * (1 - t) + new['light'][0] * t
                        obj.data.color = Vector(old['light'][1]).lerp(Vector(new['light'][1]), t)
                for mat, old, new in tint:
                    mat.diffuse_color = Vector(old[0]).lerp(Vector(new[0]), t)
                    if old[1] is not None and new[1] is not None:
                        shader = mat.node_tree.nodes.get('Principled BSDF')
                        if shader and 'Base Color' in shader.inputs:
                            shader.inputs['Base Color'].default_value = Vector(old[1]).lerp(Vector(new[1]), t)
                render.filepath = os.path.join(folder, '%02d.jpg' % index)
                bpy.context.view_layer.update()
                preview_picture(render)
                paths.append(render.filepath)
                elapsed = time.perf_counter() - start
                if elapsed > 1.5:
                    if len(paths) == 1:
                        os.remove(paths.pop())
                    break
                if (elapsed / len(paths)) * (len(paths) + 1) > 1.5:
                    break
    except Exception:
        for path in paths:
            try:
                os.remove(path)
            except OSError:
                pass
        paths = []
    finally:
        for obj, state in final.items():
            restore_object(obj, state)
        for mat, _, state in tint:
            mat.diffuse_color = state[0]
            if state[1] is not None:
                shader = mat.node_tree.nodes.get('Principled BSDF') if mat.use_nodes and mat.node_tree else None
                if shader and 'Base Color' in shader.inputs:
                    shader.inputs['Base Color'].default_value = state[1]
        bpy.context.view_layer.update()
    return paths


def capture(command):
    scene = bpy.context.scene
    size()
    original_camera = scene.camera
    original_frame = scene.frame_current
    temporary = None
    try:
        if command.get('frame') is not None:
            scene.frame_set(int(command['frame']))
        view = command['view']
        target = command.get('subject')
        if view not in ('camera', 'front', 'back', 'left', 'right', 'top'):
            raise ValueError('Unknown camera view: ' + str(view))
        base = camera()
        if base is None and view == 'camera':
            raise ValueError('There is no camera')
        if target:
            groups = [(name, objects) for name, objects, _ in subject_groups() if name == target]
            if not groups:
                raise ValueError('Subject not found: ' + target)
            objects = groups[0][1]
        else:
            objects = {obj for _, members, backdrop in subject_groups() if not backdrop for obj in members}
        if view != 'camera' or target:
            data = bpy.data.cameras.new('_unify_capture_camera')
            temporary = bpy.data.objects.new('_unify_capture_camera', data)
            scene.collection.objects.link(temporary)
            if view == 'camera':
                temporary.matrix_world = base.matrix_world.copy()
                temporary.data.lens = base.data.lens
                temporary.data.type = base.data.type
                temporary.data.ortho_scale = base.data.ortho_scale
                temporary.data.clip_start = base.data.clip_start
                temporary.data.clip_end = base.data.clip_end
                temporary.data.shift_x = base.data.shift_x
                temporary.data.shift_y = base.data.shift_y
                points = list(geometry_points(objects))
                if points:
                    look_at(temporary, sum(points, Vector()) / len(points))
            else:
                vectors = {'front': (0, -1, 0), 'back': (0, 1, 0), 'left': (-1, 0, 0),
                           'right': (1, 0, 0), 'top': (0, 0, 1)}
                points = list(geometry_points(objects))
                centre = sum(points, Vector()) / len(points) if points else Vector()
                temporary.location = centre + Vector(vectors[view]) * 10
                temporary.data.type = 'ORTHO'
                look_at(temporary, centre)
            scene.camera = temporary
            if points:
                frame_points(temporary, points, 0.08)

        with preview_settings(command['longSide'], view != 'camera') as render:
            render.filepath = command['file']
            preview_picture(render)
            return render.resolution_x, render.resolution_y
    finally:
        if temporary:
            data = temporary.data
            bpy.data.objects.remove(temporary, do_unlink=True)
            bpy.data.cameras.remove(data)
        if scene.frame_current != original_frame:
            scene.frame_set(original_frame)
        scene.camera = original_camera
        size()


def drop_metadata(scene):
    """Blender writes the scene's path, among others, into every PNG; a shared picture must not carry it."""
    for name in dir(scene.render):
        if name.startswith('use_stamp_'):
            setattr(scene.render, name, False)


@contextlib.contextmanager
def final_settings(command, names=None):
    """The scene set up for a finished picture, and put back afterwards. With `names` only those subjects are seen."""
    scene = bpy.context.scene
    size()
    if camera() is None:
        raise ValueError('There is no camera')
    image = scene.render.image_settings
    previous_media = getattr(image, 'media_type', None)
    if previous_media is not None:
        image.media_type = 'IMAGE'
    previous = (scene.render.engine, scene.render.film_transparent, image.file_format,
                image.color_mode, image.color_depth, image.quality, scene.render.filepath)
    old_samples = scene.eevee.taa_render_samples if hasattr(scene, 'eevee') else None
    old_cycles_samples = scene.cycles.samples
    stamps = {name: getattr(scene.render, name) for name in dir(scene.render) if name.startswith('use_stamp_')}
    visibility = {}
    try:
        drop_metadata(scene)
        samples = max(1, min(512, int(command.get('samples', 64))))
        if names is not None:
            groups = {name: objects for name, objects, _ in subject_groups()}
            missing = sorted(set(names) - groups.keys())
            if missing:
                raise ValueError('Unknown subjects: %s. Existing subjects: %s' %
                                 (', '.join(missing), ', '.join(sorted(groups)) or '(none)'))
            selected = {obj for name in names for obj in groups[name]}
            # Eevee ignores Cycles' per-ray visible_camera property. Cycles keeps nonselected
            # geometry in shadow/reflection rays while excluding it from camera rays.
            scene.render.engine = 'CYCLES'
            for obj in scene.objects:
                if obj not in selected and hasattr(obj, 'visible_camera'):
                    visibility[obj] = obj.visible_camera
                    obj.visible_camera = False
            scene.cycles.samples = samples
        elif scene.render.engine != 'CYCLES':
            scene.render.engine = 'BLENDER_EEVEE' if bpy.app.version[0] >= 5 else 'BLENDER_EEVEE_NEXT'
            if old_samples is not None:
                scene.eevee.taa_render_samples = samples
        yield scene
    finally:
        for obj, value in visibility.items():
            obj.visible_camera = value
        (scene.render.engine, scene.render.film_transparent, image.file_format,
         image.color_mode, image.color_depth, image.quality, scene.render.filepath) = previous
        if previous_media is not None:
            image.media_type = previous_media
        if old_samples is not None:
            scene.eevee.taa_render_samples = old_samples
        scene.cycles.samples = old_cycles_samples
        for name, value in stamps.items():
            setattr(scene.render, name, value)
        size()


def render(command):
    names = command.get('subjects')
    with final_settings(command, names) as scene:
        scene.render.film_transparent = names is not None
        image = scene.render.image_settings
        image.file_format = 'PNG'
        image.color_mode = 'RGBA' if names is not None else 'RGB'
        image.color_depth = '8'
        scene.render.filepath = command['file']
        bpy.ops.render.render(write_still=True)
    return WIDTH, HEIGHT


def render_frames(command):
    first, count = int(command['first']), int(command['count'])
    scale = max(0.05, min(1.0, float(command['scale'])))
    folder = command['folder']
    os.makedirs(folder, exist_ok=True)
    # Videos need even sides.
    width, height = (max(2, round(side * scale / 2) * 2) for side in (WIDTH, HEIGHT))
    original_frame = bpy.context.scene.frame_current
    try:
        with final_settings(command) as scene:
            if scene.render.engine == 'CYCLES' and command.get('samples'):
                scene.cycles.samples = max(1, min(512, int(command['samples'])))
            image = scene.render.image_settings
            image.file_format = 'JPEG'
            image.color_mode = 'RGB'
            image.color_depth = '8'
            image.quality = 92
            scene.render.film_transparent = False
            scene.render.resolution_x, scene.render.resolution_y = width, height
            for index in range(count):
                scene.frame_set(first + index)
                part = os.path.join(folder, 'part-%06d.jpg' % index)
                scene.render.filepath = part
                bpy.ops.render.render(write_still=True)
                os.replace(part, os.path.join(folder, '%06d.jpg' % index))
    finally:
        bpy.context.scene.frame_set(original_frame)
    return width, height


def short_error(exc, code=None):
    result = type(exc).__name__ + ': ' + str(exc)
    if code is not None:
        lines = code.splitlines()
        if isinstance(exc, SyntaxError):
            number = exc.lineno
        else:
            frames = traceback.extract_tb(exc.__traceback__)
            matches = [frame.lineno for frame in frames if frame.filename == '<creative>']
            number = matches[-1] if matches else None
        if number and 0 < number <= len(lines):
            result += ' (line %d: %s)' % (number, lines[number - 1].strip()[:180])
    return result[:1200]


class BoundedOutput(io.TextIOBase):
    """Keep both ends without retaining arbitrarily large script prints in memory."""

    def __init__(self):
        self.head = ''
        self.tail = ''
        self.total = 0

    def write(self, text):
        self.total += len(text)
        if len(self.head) < 7900:
            take = min(len(text), 7900 - len(self.head))
            self.head += text[:take]
        self.tail = (self.tail + text)[-3900:]
        return len(text)

    def getvalue(self):
        if self.total <= 7900:
            return self.head
        return self.head[:4000] + '\n... output truncated ...\n' + self.tail


def execute(command):
    op = command.get('op')
    if op == 'open':
        open_scene(command)
    elif op == 'run':
        before = scene_state()
        code = command['code']
        try:
            exec(compile(code, '<creative>', 'exec'), NAMESPACE)
        except BaseException as exc:
            raise RuntimeError(short_error(exc, code)) from None
        return {'changed': changed_subjects(before), 'motion': motion_pictures(before, command)}
    elif op == 'capture':
        return capture(command)
    elif op == 'save':
        size()
        preferences = bpy.context.preferences.filepaths
        previous_versions = preferences.save_version
        try:
            preferences.save_version = 0
            bpy.ops.wm.save_as_mainfile(filepath=command['blend'], copy=True, relative_remap=False, compress=True)
        finally:
            preferences.save_version = previous_versions
    elif op == 'render':
        return render(command)
    elif op == 'frames':
        return render_frames(command)
    else:
        raise ValueError('Unknown scene command: ' + str(op))
    return None


def main():
    sys.stdin.reconfigure(encoding='utf-8')
    # Notes about future Blender versions are noise in what the agent reads.
    warnings.simplefilter('ignore', DeprecationWarning)
    refresh_namespace()
    REAL_STDOUT.write(PREFIX + json.dumps({'id': 0, 'ok': True}) + '\n')
    REAL_STDOUT.flush()
    for line in sys.stdin:
        command = {}
        reply = {'id': None, 'ok': True}
        output = BoundedOutput()
        try:
            command = json.loads(line)
            reply['id'] = command.get('id')
            if not isinstance(command, dict):
                raise ValueError('A command must be a JSON object')
            if command.get('op') == 'run':
                reply.update({'changed': [], 'motion': []})
            with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
                result = execute(command)
            if isinstance(result, dict):
                reply.update(result)
            elif result:
                reply['width'], reply['height'] = result
        except BaseException as exc:
            reply['ok'] = False
            reply['error'] = str(exc)[:1200] if isinstance(exc, RuntimeError) else short_error(exc)
        if output.getvalue():
            reply['output'] = output.getvalue()
        try:
            with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
                reply['subjects'], reply['checks'] = describe()
        except BaseException as exc:
            reply['checks'] = [{'id': 'size', 'level': 'ok', 'text': 'Size is %d x %d' % (WIDTH, HEIGHT)}]
            if reply['ok']:
                reply['ok'] = False
                reply['error'] = short_error(exc)
        REAL_STDOUT.write(PREFIX + json.dumps(reply) + '\n')
        REAL_STDOUT.flush()


if __name__ == '__main__':
    main()
