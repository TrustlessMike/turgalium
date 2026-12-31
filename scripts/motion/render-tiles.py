"""Render the homepage artwork from the repo root with Blender 5.
blender -b -t 6 --factory-startup --python-exit-code 1 -P scripts/motion/render-tiles.py -- /tmp/tiles 960 20
cwebp -q 94 -m 6 /tmp/tiles/sol.png -o public/art/sol-tile.webp
cwebp -q 94 -m 6 /tmp/tiles/usdc.png -o public/art/usdc-tile.webp

For the optional film camera sequence, see export-film.py.
"""
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

args = sys.argv[sys.argv.index('--') + 1:]
folder, size, samples = args[:3]
out = Path(folder).resolve()
out.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
prefs = bpy.context.preferences.addons['cycles'].preferences
if sys.platform == 'darwin':
    prefs.compute_device_type = 'METAL'
    prefs.refresh_devices()
    for device in prefs.devices:
        device.use = device.type == 'METAL'
    if any(device.use for device in prefs.devices):
        scene.cycles.device = 'GPU'
scene.cycles.samples = int(samples)
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 9
scene.render.film_transparent = True
scene.render.resolution_x = scene.render.resolution_y = int(size)
scene.render.resolution_percentage = 100
scene.view_settings.view_transform = 'Khronos PBR Neutral'
scene.world = bpy.data.worlds.new('Studio')
scene.world.color = (0.36, 0.39, 0.55)
bpy.ops.object.camera_add(location=(0, -8, 8.6))
cam = scene.camera = bpy.context.object
cam.data.type = 'ORTHO'
cam.data.ortho_scale = 5.8
cam.rotation_euler = (-cam.location).to_track_quat('-Z','Y').to_euler()


def material(name, color, metal=0, rough=.2, glass=0, light=0):
    mat = bpy.data.materials.new(name)
    if not mat.use_nodes:
        mat.use_nodes = True
    p = mat.node_tree.nodes['Principled BSDF']
    for key, value in [('Base Color', (*color,1)), ('Metallic',metal), ('Roughness',rough),
                       ('Transmission Weight',glass), ('Coat Weight',.32), ('Coat Roughness',.09),
                       ('Emission Color',(*color,1)), ('Emission Strength',light)]:
        p.inputs[key].default_value = value
    return mat


def prism(name, coords, z, height, mat, bevel=.03):
    n = len(coords)
    verts = [(x,y,z+h) for h in [-height/2,height/2] for x,y in coords]
    faces = [tuple(reversed(range(n))), tuple(range(n,2*n))]
    for i in range(n):
        j = (i+1)%n
        faces.append((i,j,j+n,i+n))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    ob = bpy.data.objects.new(name,mesh)
    scene.collection.objects.link(ob)
    ob.data.materials.append(mat)
    for poly in mesh.polygons:
        poly.use_smooth = True
    mod = ob.modifiers.new('Chamfer', 'BEVEL')
    mod.width = bevel
    mod.segments = 7
    mod.harden_normals = True
    ob.modifiers.new('Polish','WEIGHTED_NORMAL')
    return ob


def slab(name, width, z, height, mat, bevel):
    coords = []
    r = width * .18
    offset = (width / 2 - r) * math.sqrt(2)
    for i in range(4):
        t = i * math.pi / 2
        for j in range(25):
            a = t + (j/24 - .5) * math.pi / 2
            coords.append((offset * math.cos(t) + r*math.cos(a),offset*math.sin(t) + r*math.sin(a)))
    return prism(name,coords,z,height,mat,bevel)


def strip(pos, length, width, color, power):
    bpy.ops.object.light_add(type='AREA', location=pos)
    obj = bpy.context.object
    obj.rotation_euler = (-Vector(pos)).to_track_quat('-Z','Y').to_euler()
    obj.data.shape = 'RECTANGLE'
    obj.data.size, obj.data.size_y = length, width
    obj.data.energy, obj.data.color = power, color


strip((-3.8,5.7,5.3),4,1.4,(.63,.73,1),65)
strip((-4,-3,5),5,2,(.85,.91,1),340)
strip((3.5,4,3),5,.8,(.53,.77,1),480)
strip((-4.5,2.8,1),4,.6,(.8,.48,1),340)
strip((5,-1,.7),4,.5,(.37,1,1),220)
strip((0,-4,-1),3,.3,(.47,.33,1),95)
ice = material('Crystal',(.69,.82,1),.1,.083,.86)
indigo = material('Iris',(.083,.032,.85),.45,.18,.28,.13)
chrome = material('Palladium',(.64,.75,.97),.95,.17)
rim = material('Opal',(.51,.83,1),.15,.17,.28,1.65)
dark = material('Obsidian',(.006,.008,.022),.58,.21)
slab('Glass foot',4.35,-.75,.26,ice,.09)
slab('Violet shadow',4.12,-.59,.095,indigo,.04)
slab('Light guide',4.14,-.495,.06,rim,.024)
slab('Prism',4.25,-.30,.30,ice,.065)
slab('Violet core',4.04,-.08,.13,indigo,.055)
slab('Glow',4.04,.025,.057,rim,.024)
slab('Frame',4.03,.24,.32,chrome,.095)
top = slab('Cap',3.97,.375,.20,dark,.084)
bars = []
for i, colors in enumerate([((.05,.57,1),(.02,1,.56)), ((.24,.15,1),(.02,.87,.75)), ((.57,.036,1),(.08,.41,1))]):
    mat = material('Spectrum',colors[0],.32,.21,0,.58)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    ramp = nodes.new('ShaderNodeValToRGB')
    for pt,color in zip(ramp.color_ramp.elements,colors):
        pt.color = (*color,1)
    links.new(nodes.new('ShaderNodeTexGradient').outputs[0],ramp.inputs[0])
    for key in ['Base Color','Emission Color']:
        links.new(ramp.outputs[0],nodes['Principled BSDF'].inputs[key])
    y = (1-i)*.655
    f = -1 if i==1 else 1
    bars.append(prism('SOL',[(x+f*dy,y+dy) for x,dy in [(-1.15,-.222),(1.15,-.222),(1.15,.222),(-1.15,.222)]],.532,.111,mat,.041))


def render(name):
    scene.render.filepath = str(out/(name+'.png'))
    bpy.ops.render.render(write_still=True)


if len(args) == 3:
    render('sol')
for ob in bars:
    ob.hide_render = True
top.data.materials[0] = material('Ocean',(.009,.084,.52),.41,.22)
white = material('Ivory',(.95,1,1),.13,.21,0,.27)
# Extrude the original white paths, leaving off the background disk.
existing = set(scene.objects)
bpy.ops.import_curve.svg(filepath=str(Path('public/logos/usdc.svg').resolve()))
art = sorted(set(scene.objects) - existing, key=lambda ob: ob.dimensions.x, reverse=True)
disk = art[0]
disk.hide_render = True
center = sum((Vector(point) for point in disk.bound_box), Vector()) / 8
scale = 3.5/disk.dimensions.x
for curve in art[1:]:
    curve.location = -center * scale + Vector((0,0,.48))
    curve.scale = (scale,)*3
    curve.data.extrude = .062/scale
    curve.data.bevel_depth = .014/scale
    curve.data.bevel_resolution = 4
    curve.data.materials.clear()
    curve.data.materials.append(white)
if len(args) == 3:
    render('usdc')

# Optional closing shot. The camera arcs into a head-on view of the hourglass.
if len(args) > 3:
    for ob in art:
        ob.hide_render = True
    top.data.materials[0] = material('Ultramarine',(.066,.033,.7),.24,.23,0,.25)
    pale = material('Lavender',(.45,.58,1),.27,.25,0,.3)
    def mark(points, mat):
        prism('Hourglass', [((x-y)/math.sqrt(2),(x+y)/math.sqrt(2)) for x,y in points],
              .515,.082,mat,.012)
    mark([(-1.3,1.05),(0,-.4),(1.3,1.05)],white)
    mark([(0,-.4),(-.36,0),(-.98,-1.02),(0,-1.02)],pale)
    mark([(0,-.4),(0,-1.02),(.98,-1.02),(.36,0)],white)
    from mathutils import Matrix
    scene.render.use_persistent_data = True
    count = int(args[3])
    for i in range(count):
        t = 1 - (1 - i / (count-1))**3
        rot = Matrix.Rotation(t*math.pi/4, 3, 'Z') @ Matrix.Rotation((1-t)*.85, 3, 'X')
        cam.rotation_euler = rot.to_euler()
        cam.location = rot @ Vector((0,0,10))
        cam.data.ortho_scale = 5.8 - t*1.33
        render(f'brand{i:02}')
