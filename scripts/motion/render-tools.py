"""Create the translucent tool, wallet and activity illustrations in Blender 5.

From the repo root, run
blender -b --factory-startup --python-exit-code 1 -P scripts/motion/render-tools.py -- /tmp/tools 448 40
Then use cwebp -q 92 -alpha_q 98 -m 6 on the PNGs for public/art.
"""

import math
import sys
from pathlib import Path

import bpy

args = sys.argv[sys.argv.index('--') + 1:]
out = Path(args[0]).resolve()
out.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
scene.cycles.samples = int(args[2]) if len(args) > 2 else 40
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 8
scene.render.use_persistent_data = True
scene.render.film_transparent = True
scene.render.resolution_x = scene.render.resolution_y = int(args[1]) if len(args) > 1 else 448
scene.render.resolution_percentage = 100
scene.view_settings.view_transform = 'Khronos PBR Neutral'
scene.world = bpy.data.worlds.new('Soft blue studio')
scene.world.color = (.27, .31, .66)
bpy.ops.object.camera_add(location=(4.25, -12, 5.4))
cam = scene.camera = bpy.context.object
cam.data.type = 'ORTHO'
cam.data.ortho_scale = 5.25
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
    if mat.node_tree is None:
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
    return finish(ob, mat, bevel)


def render(name):
    scene.render.filepath = str(out/(name+'.png'))
    bpy.ops.render.render(write_still=True)
    for item in list(scene.objects):
        if item.type in {'MESH','CURVE'}:
            bpy.data.objects.remove(item, do_unlink=True)


blue = crystal('Ultraviolet', (.055,.018,.72), (.38,.55,1))
sky = crystal('Sky', (.055,.12,.86), (.32,.91,1))
lagoon = crystal('Lagoon', (.008,.17,.46), (.1,1,.76))
mint = crystal('Mint', (.008,.30,.34), (.44,1,.85))
purple = crystal('Lilac', (.29,.04,.95), (.96,.59,1))
iris = crystal('Iris', (.20,.02,.71), (.57,.28,1))

# The miniatures repeat the two luminous seams and dark deck of the film tile.
def finish(ob, mat, bevel=0):
    ob.data.materials.append(mat)
    for poly in ob.data.polygons:
        poly.use_smooth = True
    if bevel:
        mod = ob.modifiers.new('Polished edge', 'BEVEL')
        mod.width = bevel
        mod.segments = 7
        mod.harden_normals = True
        ob.modifiers.new('Polished faces', 'WEIGHTED_NORMAL')
    return ob


def cylinder(name, pos, radius, depth, mat, bevel=.03, face=False):
    bpy.ops.mesh.primitive_cylinder_add(vertices=96, radius=radius, depth=depth, location=pos)
    ob = finish(bpy.context.object, mat, bevel)
    ob.name = name
    if face:
        ob.rotation_euler.x = math.pi / 2
    return ob


def contour(w, h, r):
    points = []
    for i, (dx, dz) in enumerate([(1,1),(-1,1),(-1,-1),(1,-1)]):
        for step in range(15):
            a = (i + step / 14) * math.pi / 2
            points.append((dx*(w-r) + r*math.cos(a), dz*(h-r) + r*math.sin(a)))
    return points


def round_panel(name, pos, w, h, r, d, mat, bevel=.055, tilt=0):
    ob = extrude(name, contour(w,h,r), d, mat, bevel, pos)
    ob.rotation_euler.y = tilt
    return ob


def gem(pos, radius, mat):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=48, ring_count=24, radius=radius, location=pos)
    return finish(bpy.context.object, mat)


def polyline(name, points, radius, mat):
    curve = bpy.data.curves.new(name, 'CURVE')
    curve.dimensions = '3D'
    curve.bevel_depth = radius
    curve.bevel_resolution = 5
    curve.use_fill_caps = True
    path = curve.splines.new('POLY')
    path.points.add(len(points)-1)
    for pt, pos in zip(path.points, points):
        pt.co = (*pos, 1)
    ob = bpy.data.objects.new(name,curve)
    scene.collection.objects.link(ob)
    ob.data.materials.append(mat)
    return ob


def metal(name, rgb, metallic=.55, rough=.17, emission=.1, transmission=0):
    m = bpy.data.materials.new(name)
    if m.node_tree is None:
        m.use_nodes = True
    shader = m.node_tree.nodes['Principled BSDF']
    for field,value in [('Base Color',(*rgb,1)), ('Metallic',metallic), ('Roughness',rough),
                        ('Coat Weight',.4), ('Transmission Weight',transmission),
                        ('Emission Color',(*rgb,1)), ('Emission Strength',emission)]:
        shader.inputs[field].default_value = value
    return m


steel = metal('Titanium', (.38,.47,.78), .91)
deck = metal('Midnight', (.009,.014,.065), .66, .22, .03)
visor = metal('Sapphire visor', (.005,.009,.037), .43, .16, .01)
ice = metal('Cut glass', (.49,.67,1), .18, .10, 0, .71)
pearl = metal('Porcelain', (.77,.85,1), .32)
lilac = metal('Indigo seam', (.37,.22,1), .23, .18, 1.1)
cyan = metal('Aquatic seam', (.12,.93,1), .19, .14, 1.35)
aqua = metal('Mint seam', (.05,1,.73), .12, .15, .83)
violet = metal('Wisteria', (.75,.29,1), .16, .17, 1.1)


def base(accent):
    for z, half, depth, mat in [(-1.60,1.69,.17,ice), (-1.47,1.63,.08,iris),
                                 (-1.394,1.64,.074,accent), (-1.28,1.68,.15,steel),
                                 (-1.173,1.62,.065,accent), (-1.06,1.64,.17,deck)]:
        # Rounded squares with a common diagonal, viewed from slightly above.
        part = round_panel('Glass tile', (0,0,z), half,half,.57,depth,mat,min(depth*.31,.055))
        part.rotation_euler = (math.pi/2,0,-.47)
    cylinder('Inset', (0,0,-.975),1.34,.026,steel,.01)
    cylinder('Receiver', (0,0,-.959),1.295,.02,deck,.008)


def sparkle(x,y,z,r,mat):
    shape = []
    for i in range(4):
        a = math.pi * i / 2
        for j in range(16):
            t = j / 16
            u = r*((1-t)**2 + .36*t*(1-t))
            v = r*(t**2 + .36*t*(1-t))
            shape.append((math.cos(a)*u - math.sin(a)*v, math.sin(a)*u + math.cos(a)*v))
    return extrude('Starlight', shape, r*.51, mat, .10*r, (x,y,z))


# Two banks of faceted, swept-back fins. The tails and diagonal relief echo
# the cut through the middle of the hourglass mark.
base(cyan)
arrow = [(-1.62,-.31),(.37,-.31),(.37,-.85),(1.76,0),(.37,.85),(.37,.31),(-1.28,.31)]
for sign, mat in [(1,sky), (-1,blue)]:
    item = extrude('Blade',[(x*sign,z*sign) for x,z in arrow], .52, mat, .088,
                   (0,sign*.06, .66+sign*.70))
    item.rotation_euler.y = -.26
    fin = [(-2.08,-.31),(-1.80,-.31),(-1.46,.31),(-1.74,.31)]
    cut = extrude('Tail', [(x*sign,z*sign) for x,z in fin], .48,
                  cyan if sign>0 else lilac, .043, item.location)
    cut.rotation_euler.y = -.26
render('sweep')

# A rising path suspended over the three columns of the simulator.
base(aqua)
for i, mat in enumerate([sky, lagoon, mint]):
    h = .56 + i*.347
    round_panel('Index', ((i-1)*.99,(i-1)*.35,h-.85),.38,h,.105,.75,mat,.078)
points = [(-1.65,-.60,.87),(-.55,-.55,1.88),(.03,-.47,1.54),(1.40,-.38,2.57)]
polyline('Projection',points,.068,aqua)
for i, point in enumerate(points):
    gem(point, .15 if i!=3 else .20, cyan if i!=3 else aqua)
render('portfolio')

# The assistant has a smoked glass face, ceramic case and a pair of light guides.
base(violet)
round_panel('Shell', (0,.06,.69),1.54,1.15,.87,1.54,purple,.27)
round_panel('Seam', (0,-.565,.73),1.445,1.05,.81,.45,pearl,.12)
round_panel('Face', (0,-.79,.74),1.374,.974,.76,.49,visor,.19)
for sign in (-1,1):
    round_panel('Headphone', (sign*1.53,.015,.63),.234,.50,.207,.83,iris,.13)
    round_panel('Light strip', (sign*1.644,-.34,.65),.054,.283,.048,.18,violet,.038)
    round_panel('Eye', (sign*.509,-1.055,.81),.139,.355,.136,.136,cyan,.045)
sparkle(1.61,-.16,2.10,.553,purple)
sparkle(.92,-.17,2.50,.214,cyan)
render('assistant')

# A real pocket with a raised fastener and the Turgalium inlay.
round_panel('Back', (-.1,.48,-.40),1.85,1.35,.25,.44,blue,.095)
round_panel('Card', (-.18,.22,.60),1.51,1.02,.20,.13,mint,.055,-.29)
round_panel('Card', (-.14,-.01,.37),1.56,1.02,.18,.15,sky,.055,-.123)
round_panel('Binding', (-.1,-.28,-.41),1.85,1.35,.25,.37,ice,.085)
round_panel('Pocket', (-.1,-.41,-.41),1.83,1.33,.24,.37,iris,.11)
round_panel('Fastener', (1.32,-.69,-.39),.766,.422,.24,.43,deck,.105)
cylinder('Snap', (1.07,-.935,-.39),.21,.09,cyan,.034,True)
extrude('Top facet',[(-1.38,.19),(-.8,-.48),(-.22,.19)],.060,pearl,.015,(0,-.631,0))
extrude('Lower facet',[(-1.22,-.94),(-.38,-.94),(-.8,-.32)],.058,sky,.016,(0,-.622,0))
render('wallet')

# An unsigned receipt and a clock, never a success symbol before a transfer.
receipt = [(-1.55,-1.17),(-1.55,1.65),(1.04,1.65),(1.04,-1.17)]
for i in range(1,9):
    receipt.append((1.04-i*.2878,-1.17 if i%2==0 else -1.49))
extrude('Paper', list(reversed(receipt)),.32,blue,.065)
round_panel('Roll',(-.245,.016,1.655),1.55,.245,.215,.55,iris,.097)
for i,w in enumerate([.88,.61,.41]):
    round_panel('Entry',(-1.15+w,-.19,1.035-i*.47),w,.087,.083,.107,pearl,.032)
cylinder('Clock edge',(.974,-.32,-.624),1.086,.48,steel,.083,True)
cylinder('Crystal',(.974,-.58,-.624),1.015,.13,mint,.05,True)
cylinder('Dial',(.974,-.655,-.624),.91,.11,deck,.045,True)
polyline('Hands',[(.974,-.75,-.054),(.974,-.75,-.624),(1.424,-.75,-.83)],.072,cyan)
gem((.974,-.75,-.624),.112,pearl)
render('activity')
