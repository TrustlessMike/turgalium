"""Create the translucent tool and wallet illustrations in Blender 5.

From the repo root, run
blender -b --factory-startup --python-exit-code 1 -P scripts/motion/render-tools.py -- /tmp/tools
Then use cwebp -q 92 -m 6 on the PNGs for public/art.
"""

import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

out = Path(sys.argv[-1]).resolve()
out.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = 32
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 8
scene.render.use_persistent_data = True
scene.render.film_transparent = True
scene.render.resolution_x = scene.render.resolution_y = 384
scene.render.resolution_percentage = 100
scene.view_settings.view_transform = 'Khronos PBR Neutral'
scene.world = bpy.data.worlds.new('Soft blue studio')
scene.world.color = (.27, .31, .66)
bpy.ops.object.camera_add(location=(4.25, -12, 5.4))
cam = scene.camera = bpy.context.object
cam.data.type = 'ORTHO'
cam.data.ortho_scale = 5.4
cam.rotation_euler = (-cam.location).to_track_quat('-Z', 'Y').to_euler()


def light(x, y, z, w, h, power, rgb):
    bpy.ops.object.light_add(type='AREA', location=(x, y, z))
    lamp = bpy.context.object
    lamp.rotation_euler = (-lamp.location).to_track_quat('-Z', 'Y').to_euler()
    lamp.data.shape = 'RECTANGLE'
    lamp.data.size = w
    lamp.data.size_y = h
    lamp.data.energy = power
    lamp.data.color = rgb


light(-3, -4.2, 4, 5.2, 1.6, 410, (.88, .94, 1))
light(1, 2, 3, 5, .8, 320, (.8, .88, 1))
light(-4, -.4, 1, 1.2, 4, 310, (.7, .46, 1))
light(4, 1, .8, .65, 3.8, 280, (.29, .96, 1))
light(0, -1.5, -4, 5, .7, 105, (.26, .33, 1))


def crystal(name, color, highlight):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    shader = nodes['Principled BSDF']
    for key, value in [('Metallic', .45), ('Roughness', .145), ('Coat Weight', .5),
                       ('Transmission Weight', .22), ('Emission Strength', .22)]:
        shader.inputs[key].default_value = value
    texture = nodes.new('ShaderNodeTexCoord')
    separate = nodes.new('ShaderNodeSeparateXYZ')
    links.new(texture.outputs['Generated'], separate.inputs[0])
    gradient = nodes.new('ShaderNodeValToRGB')
    for stop, rgb in zip(gradient.color_ramp.elements, [color, highlight]):
        stop.color = (*rgb, 1)
    links.new(separate.outputs['Z'], gradient.inputs[0])
    for key in ['Base Color', 'Emission Color']:
        links.new(gradient.outputs[0], shader.inputs[key])
    return mat


def extrude(name, shape, depth, mat, bevel, center=(0, 0, 0)):
    n = len(shape)
    verts = [(x, y, z) for y in (-depth/2, depth/2) for x, z in shape]
    faces = [tuple(range(n)), tuple(reversed(range(n, 2*n)))]
    for i in range(n):
        j = (i + 1) % n
        faces.append((j, i, i+n, j+n))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    ob = bpy.data.objects.new(name, mesh)
    scene.collection.objects.link(ob)
    ob.location = center
    ob.data.materials.append(mat)
    for poly in mesh.polygons:
        poly.use_smooth = True
    rounded = ob.modifiers.new('Rounded edges', 'BEVEL')
    rounded.width = bevel
    rounded.segments = 7
    rounded.harden_normals = True
    ob.modifiers.new('Polished faces', 'WEIGHTED_NORMAL')
    return ob


def render(name):
    scene.render.filepath = str(out/(name+'.png'))
    bpy.ops.render.render(write_still=True)
    for item in list(scene.objects):
        if item.type == 'MESH':
            bpy.data.objects.remove(item, do_unlink=True)


blue = crystal('Ultraviolet', (.055,.018,.72), (.38,.55,1))
sky = crystal('Sky', (.055,.12,.86), (.32,.91,1))
lagoon = crystal('Lagoon', (.008,.17,.46), (.1,1,.76))
mint = crystal('Mint', (.008,.30,.34), (.44,1,.85))
purple = crystal('Lilac', (.29,.04,.95), (.96,.59,1))
iris = crystal('Iris', (.20,.02,.71), (.57,.28,1))

arrow = [(-1.72,-.34),(.50,-.34),(.50,-.94),(1.9,0),(.50,.94),(.50,.34),(-1.72,.34)]
for sign, mat in [(1,sky), (-1,blue)]:
    item = extrude('Swap', [(x*sign,z*sign) for x,z in arrow], .75, mat, .118,
                   center=(0, -sign*.16, sign*.84))
    item.rotation_euler.y = -.29
render('sweep')

for i, mat in enumerate([sky,lagoon,mint]):
    h = .78 + i*.48
    extrude('Column', [(-.43,-h),(.43,-h),(.43,h),(-.43,h)], 1.16, mat, .14,
            ((i-1)*1.24,(i-1)*.68,h-1.6))
render('portfolio')


def star(x, y, z, r, mat):
    shape = []
    for i in range(4):
        a = math.pi * i / 2
        for j in range(18):
            t = j / 18
            u = r*((1-t)**2 + .36*t*(1-t))
            v = r*(t**2 + .36*t*(1-t))
            shape.append((math.cos(a)*u - math.sin(a)*v, math.sin(a)*u + math.cos(a)*v))
    return extrude('Starlight', shape, r*.4, mat, .105*r, (x,y,z))


star(-.38, 0, -.03, 2.03, purple)
star(1.34, .0, 1.47, .85, iris)
star(1.58, -.25, -.95, .58, sky)
render('assistant')


# A pocket with two inset cards for the scanner's empty state.
def panel(name, x, y, z, w, h, d, mat, angle=0):
    obj = extrude(name, [(-w,-h),(w,-h),(w,h),(-w,h)], d, mat, .14, (x,y,z))
    obj.rotation_euler.y = angle
    return obj


panel('Back', -.15, .44, -.21, 1.78, 1.25, .41, blue)
panel('Card 1', -.19, .13, .73, 1.44, .89, .19, mint, -.27)
panel('Card 2', -.12, -.03, .49, 1.48, .88, .20, sky, -.12)
panel('Pocket', -.15, -.32, -.26, 1.78, 1.23, .44, iris)
panel('Clasp', 1.25, -.62, -.15, .82, .4, .38, blue)
bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=.20, location=(.94,-.83,-.15))
snap = bpy.context.object
snap.scale.y = .46
snap.data.materials.append(mint)
render('wallet')
