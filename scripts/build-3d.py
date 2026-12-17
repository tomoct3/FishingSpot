"""3D表示のモデルを作る。国土地理院の標高(1m)と航空写真の色から地形を作り、目立つ物と魚を足す。

  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup --python-exit-code 1 -P scripts/build-3d.py
  最後に「-- 釣り場のid」を付けると、その釣り場だけを作る

出力: models/*.glb(アプリが読む) と blender/*.blend(Blenderで開いて見る用。公開はしない)
座標: 釣り場を原点に、X=東、Y=北、Z=標高(m)。
"""
import math
import os
import random
import subprocess
import sys
import tempfile

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.join(tempfile.gettempdir(), 'fishingspot-tiles')
R = 200  # 原点から端まで(m)
random.seed(7)

# 地形データに無い物は航空写真から読み取った。P(x, y) は、釣り場を中心に置いた800px四方の写真の座標
M = 0.494
P = lambda x, y: ((x - 400) * M, (400 - y) * M)
TADO = {
    'id': 'kamikamagari-tado', 'lat': 34.198917, 'lon': 132.722417,
    'pier': {'top': 2.2, 'poly': [P(379, 399), P(485, 386), P(556, 380), P(556, 393), P(380, 411)]},
    'breakwater': {'top': 2.5, 'poly': [P(-10, 324), P(134, 288), P(136, 298), P(-10, 336)]},
    'houses': [(595, 378, 24, 38, 5, 'grey'), (605, 436, 28, 24, 0, 'brown'), (612, 490, 28, 20, 8, 'grey'),
               (667, 735, 28, 44, 0, 'grey'), (525, 778, 110, 38, 17, 'grey'), (608, 760, 36, 30, 17, 'blue'),
               (24, 662, 34, 24, -30, 'dark'), (14, 694, 26, 26, -30, 'grey'), (34, 776, 30, 22, 40, 'dark')],
    'pontoon': [(271, 712, 62, 34, -20), (258, 752, 14, 44, -20)],
    'boats': [(104, 709), (117, 713), (131, 714), (146, 717), (157, 716), (169, 714)],
    'angler': P(386, 405),
    'rubble': True,
}
SHIMO = {
    'id': 'shimokamagari-east', 'lat': 34.18011, 'lon': 132.67861,
    # 消波ブロックの帯。(陸側の縁, 海側の縁) を北から南へ
    'blocks': [((409, 308), (431, 303)), ((406, 345), (423, 342)), ((410, 383), (426, 386)), ((399, 411), (412, 417))],
    'houses': [(126, 274, 52, 38, -35, 'grey'), (212, 126, 52, 32, -25, 'grey'), (307, 102, 30, 26, 5, 'dark'), (438, 104, 46, 24, -22, 'dark'),
               (309, 487, 20, 44, -25, 'dark'), (188, 36, 50, 16, 12, 'dark'), (85, 73, 26, 24, 15, 'dark'), (28, 712, 20, 16, 0, 'grey'), (455, 12, 34, 22, -35, 'dark')],
    'angler': P(401, 396),
    'thin': True,  # 裏山が広いので、遠くの木を間引いて軽くする
}

TOYO = {
    'id': 'toyoshima-ohashi', 'lat': 34.17506, 'lon': 132.77119,
    # 道路と石積みの間の低い壁。北から南へ
    'wall': [P(440, 60), P(424, 150), P(412, 240), P(400, 330), P(391, 400), P(376, 480), P(357, 570), P(332, 690), P(314, 760)],
    'houses': [(468, 165, 20, 34, -15, 'grey'), (612, 352, 18, 26, -30, 'grey'), (720, 166, 26, 18, -25, 'grey'), (407, 535, 16, 14, 20, 'brown'),
               (500, 40, 18, 14, 35, 'grey'), (735, 250, 70, 50, 0, 'grey')],
    # 豊島大橋。橋の長さ・中央の540m・塔の高さ109m・桁下50mは公表値、塔の位置は写真からのおおよそ
    'bridge': {'tower': P(404, 200), 'west': P(0, 133), 'east': [P(600, 221), P(700, 236), P(800, 233)]},
    'angler': P(396, 400),
    'thin': True,
}

# ---------- 地理院タイル ----------
def tile(layer, z, x, y, ext):
    os.makedirs(CACHE, exist_ok=True)
    path = f'{CACHE}/{layer}_{z}_{x}_{y}.{ext}'
    if not os.path.exists(path):
        url = f'https://cyberjapandata.gsi.go.jp/xyz/{layer}/{z}/{x}/{y}.{ext}'
        if subprocess.run(['curl', '-sf', '-o', path, url]).returncode:
            return None
    im = bpy.data.images.load(path)
    im.colorspace_settings.name = 'Non-Color'
    a = np.empty(256 * 256 * 4, np.float32)
    im.pixels.foreach_get(a)
    bpy.data.images.remove(im)
    return np.rint(a.reshape(256, 256, 4)[::-1, :, :3] * 255)

def sampler(layer, z, ext, lat, lon, blank):
    """原点からの東・北(m)を渡すと、その場所の画素を返す関数を作る。"""
    n = 2 ** z
    cx = (lon + 180) / 360 * n
    cy = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    mpp = 40075016.686 * math.cos(math.radians(lat)) / n / 256
    r = math.ceil((R + 10) / mpp / 256)
    x0, y0 = int(cx) - r, int(cy) - r
    size = 2 * r + 1
    big = np.tile(np.array(blank, np.float32), (size * 256, size * 256, 1))
    for i in range(size):
        for j in range(size):
            t = tile(layer, z, x0 + i, y0 + j, ext)
            if t is not None:
                big[j * 256:(j + 1) * 256, i * 256:(i + 1) * 256] = t
    ox, oy = (cx - x0) * 256, (cy - y0) * 256
    return lambda e, n_: big[(oy - np.asarray(n_) / mpp).astype(int), (ox + np.asarray(e) / mpp).astype(int)]

def heights(px):
    v = px[..., 0] * 65536 + px[..., 1] * 256 + px[..., 2]
    return np.where(v == 8388608, np.nan, np.where(v < 8388608, v, v - 16777216) * .01)

# ---------- メッシュの部品 ----------
def lin(c):
    c = np.asarray(c, float) / 255
    return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)

MAT = None
def material():
    global MAT
    if MAT is None:
        MAT = bpy.data.materials.new('paint')
        MAT.use_nodes = True
        node = MAT.node_tree.nodes.new('ShaderNodeVertexColor')
        node.layer_name = 'Col'
        bsdf = next(n for n in MAT.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
        bsdf.inputs['Roughness'].default_value = .9
        MAT.node_tree.links.new(node.outputs['Color'], bsdf.inputs['Base Color'])
    return MAT

class Part:
    """色付きの面を集めて1つのオブジェクトにする。"""
    def __init__(self):
        self.v, self.f, self.c = [], [], []
    def add(self, verts, faces, color):
        k = len(self.v)
        self.v += [tuple(v) for v in verts]
        self.f += [tuple(i + k for i in f) for f in faces]
        cols = color if isinstance(color, list) else [color] * len(verts)
        self.c += cols
    def prism(self, poly, z0, z1, color, side=None):
        n = len(poly)
        self.add([(x, y, z1) for x, y in poly], [range(n)], color)
        ring = [(x, y, z) for z in (z0, z1) for x, y in poly]
        self.add(ring, [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)], side or color)
    def ball(self, at, size, color, level=1, jitter=0):
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=level, radius=1)
        vs = [Vector(at) + Vector(a * b * (1 + random.uniform(-jitter, jitter)) for a, b in zip(v.co, size)) for v in bm.verts]
        self.add(vs, [[v.index for v in f.verts] for f in bm.faces], color)
        bm.free()
    def rod(self, a, b, r, color, n=5, r2=None):
        a, b = Vector(a), Vector(b)
        q = (b - a).to_track_quat('Z', 'Y')
        ring = [Vector((math.cos(t) , math.sin(t), 0)) for t in (2 * math.pi * i / n for i in range(n))]
        vs = [a + q @ (p * r) for p in ring] + [b + q @ (p * (r if r2 is None else r2)) for p in ring]
        self.add(vs, [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)] + [tuple(range(n, 2 * n)), tuple(reversed(range(n)))], color)
    def build(self, name, ratio=None):
        me = bpy.data.meshes.new(name)
        me.from_pydata(self.v, [], self.f)
        me.validate()
        at = me.color_attributes.new('Col', 'BYTE_COLOR', 'POINT')
        at.data.foreach_set('color', np.c_[np.array(self.c, np.float32), np.ones(len(self.c), np.float32)].ravel())
        me.color_attributes.render_color_index = 0
        me.materials.append(material())
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        if ratio:
            mod = ob.modifiers.new('d', 'DECIMATE')
            mod.ratio = ratio
            bpy.context.view_layer.objects.active = ob
            bpy.ops.object.modifier_apply(modifier='d')
        return ob

def inside(poly, x, y, margin=0):
    c = Vector((sum(p[0] for p in poly) / len(poly), sum(p[1] for p in poly) / len(poly)))
    hit = np.ones(np.shape(x), bool)
    for (x0, y0), (x1, y1) in zip(poly, poly[1:] + poly[:1]):
        l = math.hypot(x1 - x0, y1 - y0)
        d = ((x1 - x0) * (y - y0) - (y1 - y0) * (x - x0)) / l
        s = np.sign((x1 - x0) * (c.y - y0) - (y1 - y0) * (c.x - x0))
        hit &= d * s > -margin
    return hit

def build_bridge(p, b, concrete, shade):
    """吊り橋。対岸の塔はかすみの中なので、橋げたとケーブルだけを延ばして見えなくする。"""
    tower, west = Vector(b['tower']), Vector(b['west'])
    out = (west - tower).normalized()
    side = Vector((-out.y, out.x))
    white = tuple(lin((236, 238, 236)))
    deck, top, span = 55, 113, 540
    line = [tower + out * d for d in range(span, 0, -45)] + [tower] + [Vector(q) for q in b['east']]
    for q0, q1 in zip(line, line[1:]):
        n = Vector((-(q1 - q0).y, (q1 - q0).x)).normalized() * 6
        corners = [q0 - n, q1 - n, q1 + n, q0 + n]
        if sum(c0.x * c1.y - c1.x * c0.y for c0, c1 in zip(corners, corners[1:] + corners[:1])) < 0:
            corners.reverse()
        p.prism(corners, deck - 3, deck, tuple(lin((150, 152, 154))), white)
        p.add([(*c, deck - 3) for c in corners], [(3, 2, 1, 0)], shade)
    for k in (-1, 1):
        foot, head = tower + side * 10 * k, tower + side * 7.5 * k
        p.rod((*foot, -4), (*foot, 5), 5, concrete, 8)
        p.rod((*foot, 4), (*head, top), 2.4, white, 4, 1.8)
        sag = lambda d: top - (top - deck - 4) * (1 - (1 - 2 * d / span) ** 2)
        pts = [(*(tower + out * d + side * 7.5 * k), sag(d)) for d in range(0, span + 1, 30)]
        for q0, q1 in zip(pts, pts[1:]):
            p.rod(q0, q1, .45, white, 4)
        for d in range(15, 400, 15):
            at = tower + out * d + side * 6.5 * k
            p.rod((*at, deck), (*at, sag(d)), .12, white, 3)
        p.rod((*head, top), (*(Vector(b['east'][1]) + side * 6 * k), deck), .45, white, 4)
    for z in (deck - 7, 84, top - 3):
        w = 10 - 2.5 * (z - 4) / (top - 4)
        p.rod((*(tower - side * w), z), (*(tower + side * w), z), 1.7, white, 4)
    for q in b['east'][:2]:  # 陸側の橋脚
        p.rod((*q, 0), (*q, deck - 3), 2.6, concrete, 6)

# ---------- 地形 ----------
def build_spot(s):
    dem = sampler('dem1a_png', 17, 'png', s['lat'], s['lon'], (128, 0, 0))
    photo = sampler('seamlessphoto', 18, 'jpg', s['lat'], s['lon'], (90, 110, 110))
    axis = np.arange(-R, R + 1)
    X, Y = np.meshgrid(axis, axis)
    H = heights(dem(X, Y))
    # 波止は地形データだと角がギザギザになるので取り除き、写真の輪郭で作り直す
    if 'pier' in s:
        H[inside(s['pier']['poly'], X, Y, 2) & (X < P(520, 0)[0])] = np.nan
    land = ~np.isnan(H)
    Z = np.where(land, H, -4)
    # 消波ブロックは標高データでは斜面に見えるので、その分だけ地面を下げて、上にブロックを積む
    edge = s.get('blocks', [])
    for (a0, b0), (a1, b1) in zip(edge, edge[1:]):
        Z = np.where(inside([P(*a0), P(*a1), P(*b1), P(*b0)], X, Y, .3), Z - 2.2, Z)
    col = sum(lin(photo(np.clip(X + dx, -R, R), np.clip(Y + dy, -R, R))) for dx in (-.5, 0, .5) for dy in (-.5, 0, .5)) / 9
    col = np.clip(col * 1.5, 0, 1)
    sand = lin((150, 138, 112))
    col = np.where(((Z < .9) & (col.sum(-1) < .5))[..., None], col * .4 + sand * .6, col)

    n = len(axis)
    idx = lambda i, j: i * n + j
    part = Part()
    faces = [(idx(i, j), idx(i, j + 1), idx(i + 1, j + 1), idx(i + 1, j))
             for i in range(n - 1) for j in range(n - 1) if land[i:i + 2, j:j + 2].any()]
    used = sorted({k for f in faces for k in f})
    remap = {k: m for m, k in enumerate(used)}
    part.add([(X.flat[k], Y.flat[k], Z.flat[k]) for k in used], [[remap[k] for k in f] for f in faces], [tuple(col.reshape(-1, 3)[k]) for k in used])
    part.build('terrain', 13000 / (2 * len(faces)))

    things = Part()
    concrete, shade = tuple(lin((205, 200, 188))), tuple(lin((140, 136, 126)))
    for key in (k for k in ('pier', 'breakwater') if k in s):
        poly = s[key]['poly']
        if sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(poly, poly[1:] + poly[:1])) < 0:
            poly = poly[::-1]
        things.prism(poly, -4, s[key]['top'], concrete, shade)
    # 波止のまわりの敷石。写真で黒く見える範囲に散らした(高さは推定)
    for _ in range(75 if s.get('rubble') else 0):
        t = random.random()
        side = random.choice((1, 1, -1))
        x, y = P(372 + t * 120, 398 - t * 12 if side > 0 else 411 - t * 9)
        g = random.uniform(.55, .85)
        things.ball((x + random.uniform(-1, 1), y + side * random.uniform(.3, 3), random.uniform(-2.1, -1.0)),
                    (random.uniform(.6, 1.2), random.uniform(.6, 1.2), random.uniform(.5, .8)), tuple(lin((128, 122, 110)) * g), 1, .15)
    # 消波ブロック。写真の帯の中に、海側ほど低くなるよう積む
    for (a0, b0), (a1, b1) in zip(edge, edge[1:]):
        steps = max(1, round(math.dist(P(*a0), P(*a1)) / 2.1))
        for i in range(steps):
            for k in range(5):
                t, u = (i + random.uniform(.1, .9)) / steps, (k + random.uniform(.1, .9)) / 5
                q0, q1 = Vector(P(*a0)).lerp(Vector(P(*a1)), t), Vector(P(*b0)).lerp(Vector(P(*b1)), t)
                c = q0.lerp(q1, u).to_3d()
                c.z = 2.3 - 3 * u + random.uniform(-.3, .3)
                turn = Matrix.Rotation(random.uniform(0, 6.3), 3, 'Z') @ Matrix.Rotation(random.uniform(0, 6.3), 3, 'X')
                tone = tuple(lin((176, 174, 166)) * random.uniform(.75, 1.1))
                for leg in ((0, 0, 1), (.94, 0, -.33), (-.47, .82, -.33), (-.47, -.82, -.33)):
                    things.rod(c, c + turn @ Vector(leg) * 1.5, .52, tone, 4, .36)
    # 低い壁と、その海側の石積み
    wall = s.get('wall', [])
    for a, b in zip(wall, wall[1:]):
        a, b = Vector(a), Vector(b)
        along = (b - a).normalized()
        sea = Vector((along.y, -along.x))
        things.prism([a, b, b + sea * .5, a + sea * .5], 1, 3.8, concrete, shade)
        for i in range(round((b - a).length / 1.5)):
            for k in range(3):
                c = a + along * (i * 1.5 + random.uniform(0, 1.5)) + sea * (1.2 + k * 1.9 + random.uniform(-.4, .4))
                things.ball((*c, 1.9 - k * 1.25 + random.uniform(-.2, .2)), (random.uniform(.7, 1.2), random.uniform(.7, 1.2), random.uniform(.5, .8)),
                            tuple(lin((186, 164, 142)) * random.uniform(.65, 1.05)), 0, .12)
    if 'bridge' in s:
        build_bridge(things, s['bridge'], concrete, shade)
    roofs = {'grey': (150, 158, 168), 'brown': (120, 84, 70), 'blue': (84, 120, 168), 'dark': (84, 90, 100)}
    at = lambda x, y: float(np.nan_to_num(heights(dem(x, y)), nan=2))
    for px, py, w, d, deg, roof in s['houses']:
        (cx, cy), w, d, a = P(px, py), w * M, d * M, math.radians(deg)
        rot = lambda x, y: (cx + x * math.cos(a) - y * math.sin(a), cy + x * math.sin(a) + y * math.cos(a))
        z, h = at(cx, cy), 3.2 if max(w, d) < 25 else 6
        base = [rot(-w / 2, -d / 2), rot(w / 2, -d / 2), rot(w / 2, d / 2), rot(-w / 2, d / 2)]
        things.prism(base, z - 1, z + h, tuple(lin((226, 220, 206))))
        o, rise = .5, min(w, d) * .28
        W, D = w / 2 + o, d / 2 + o
        ridge = ([rot(0, -D), rot(0, D)] if d > w else [rot(-W, 0), rot(W, 0)])
        e = [(*rot(*c), z + h) for c in ((-W, -D), (W, -D), (W, D), (-W, D))] + [(*r, z + h + rise) for r in ridge]
        f = [(1, 2, 5, 4), (3, 0, 4, 5), (0, 1, 4), (2, 3, 5)] if d > w else [(0, 1, 5, 4), (2, 3, 4, 5), (1, 2, 5), (3, 0, 4)]
        things.add(e, f, tuple(lin(roofs[roof])))
    # 写真で緑の濃い斜面に木を置く
    trees = 0
    for x in range(-R + 4, R - 3, 6):
        for y in range(-R + 4, R - 3, 6):
            tx, ty = x + random.uniform(-2.5, 2.5), y + random.uniform(-2.5, 2.5)
            h = at(tx, ty)
            c = np.mean([photo(tx + i, ty + j) for i in (-1, 0, 1) for j in (-1, 0, 1)], axis=0)
            if s.get('thin') and math.hypot(tx, ty) > 120 and random.random() < .6:
                continue
            if h < 4 or c[1] < c[2] + 6 or c.sum() > 330:
                continue
            g = np.clip(lin(c) * 1.9 + lin((38, 62, 30)), 0, 1) * random.uniform(.8, 1.15)
            r = random.uniform(2.6, 4.2)
            things.ball((tx, ty, h + r * .7), (r, r, r * random.uniform(.9, 1.25)), tuple(np.clip(g, 0, 1)), 1, .12)
            trees += 1
    things.build('things')

    # 潮位と一緒に上下する物
    afloat = Part()
    for px, py, w, d, deg in s.get('pontoon', []):
        (cx, cy), w, d, a = P(px, py), w * M, d * M, math.radians(deg)
        c = [(cx + x * math.cos(a) - y * math.sin(a), cy + x * math.sin(a) + y * math.cos(a)) for x, y in ((-w / 2, -d / 2), (w / 2, -d / 2), (w / 2, d / 2), (-w / 2, d / 2))]
        afloat.prism(c, -.8, .7, tuple(lin((176, 118, 100))))
    for k, (px, py) in enumerate(s.get('boats', [])):
        x, y = P(px, py)
        hull = [(-1, -3.2), (1, -3.2), (1.1, 1), (0, 4), (-1.1, 1)]
        afloat.prism([(x + a, y + b) for a, b in hull], -.4, .8, tuple(lin((238, 240, 238))), tuple(lin((70, 120, 170) if k % 2 else (240, 240, 236))))
        afloat.prism([(x + a, y + b) for a, b in ((-.7, -1.6), (.7, -1.6), (.7, .2), (-.7, .2))], .8, 2, tuple(lin((225, 230, 232))))
    if afloat.v:
        afloat.build('afloat')

    # 釣り人。原点に北向きで作り、置く場所と向きはオブジェクトの位置で決める
    man = Part()
    navy, skin, vest = tuple(lin((44, 58, 84))), tuple(lin((232, 190, 158))), tuple(lin((250, 112, 40)))
    for sx in (-.13, .13):
        man.rod((sx, 0, 0), (sx, 0, .85), .1, navy)
    man.rod((0, 0, .8), (0, 0, 1.42), .25, vest, 6, .21)
    man.ball((0, 0, 1.64), (.17, .17, .19), skin, 2)
    man.rod((0, 0, 1.72), (0, 0, 1.86), .2, navy, 8, .15)
    man.prism([(-.15, .1), (.15, .1), (.12, .36), (-.12, .36)], 1.71, 1.75, navy)
    for sx in (-.26, .26):
        man.rod((sx, 0, 1.36), (sx * .35, .42, 1.12), .07, vest)
    man.rod((0, .3, 1.05), (0, 3.3, 3.1), .035, tuple(lin((40, 40, 44))), 4, .012)
    ob = man.build('angler')
    ob.location = (*s['angler'], s['pier']['top'] if 'pier' in s else at(*s['angler']))
    ob.scale = (1.5,) * 3
    return trees

# ---------- 魚 ----------
def fish(name, depth, width, back, belly, tail, spots=None, stripe=None, spiny=0, eye=.05, fork=.5, ribbon=False):
    """長さ1、頭が+X、背が+Z。"""
    p = Part()
    rnd = random.Random(name)
    back, belly, tail = (np.array(lin(c)) for c in (back, belly, tail))
    xs = [.5, .45, .36, .22, .05, -.14, -.28, -.36]
    ws = [.12, .5, .8, 1, .97, .68, .34, .22]
    if ribbon:  # タチウオのように、尾へ向かって細くなる帯の形
        xs, ws = [.5, .42, .34, .2, 0, -.25, -.5, -.75], [.1, .55, .9, 1, .95, .75, .4, .04]
    seg = 10
    vs, cs = [], []
    for x, w in zip(xs, ws):
        for k in range(seg):
            t = 2 * math.pi * k / seg
            z = math.sin(t)
            vs.append((x, math.cos(t) * width * w / 2, z * depth * w / 2))
            m = min(1, max(0, (z + .55) / 1.1))
            c = belly * (1 - m) + back * m
            if stripe is not None and -.1 < z < .5:
                c = np.array(lin(stripe))
            if spots is not None and z > -.6 and rnd.random() < .35:
                c = np.array(lin(spots))
            cs.append(tuple(c))
    fs = [(a * seg + k, (a + 1) * seg + k, (a + 1) * seg + (k + 1) % seg, a * seg + (k + 1) % seg) for a in range(len(xs) - 1) for k in range(seg)]
    p.add(vs, fs + [tuple(range(seg)), tuple(reversed(range((len(xs) - 1) * seg, len(xs) * seg)))], cs)
    def fin(pts, color):  # 両面から見えるよう、裏返した面も足す
        n = len(pts)
        p.add(pts, [range(n)], tuple(color))
        p.add(pts, [tuple(reversed(range(n)))], tuple(color))
    d = depth / 2
    if ribbon:
        fin([(.3, 0, d * .9), (.2, 0, d * 1.5), (-.3, 0, d * 1.1), (-.6, 0, d * .25)], tail)
    else:
        fin([(-.34, 0, d * .2), (-.56, 0, d * 1.1), (-.5 + fork * .08, 0, 0), (-.56, 0, -d * 1.1), (-.34, 0, -d * .2)], tail)
    if ribbon:
        pass
    elif spiny:
        for i in range(spiny):
            x = .22 - i * .4 / spiny
            fin([(x, 0, d * .85), (x - .03, 0, d * 1.65), (x - .4 / spiny, 0, d * .85)], tail)
    else:
        fin([(.2, 0, d * .9), (.1, 0, d * 1.6), (-.2, 0, d * .65)], tail)
    if not ribbon:
        fin([(-.04, 0, -d * .9), (-.14, 0, -d * 1.45), (-.24, 0, -d * .5)], tail)
    for s in (-1, 1):
        fin([(.24, s * width * .46, -d * .1), (.08, s * width * 1.15, -d * .35), (.1, s * width * .48, -d * .45)], tail)
        y = s * width * .36
        p.ball((.385, y, d * .28), (eye, eye * .6, eye), tuple(lin((250, 246, 225))), 2)
        p.ball((.39, y + s * eye * .42, d * .28), (eye * .58, eye * .4, eye * .58), tuple(lin((16, 18, 22))), 1)
    return p.build(name)

def flatfish():
    p = Part()
    top, rim, under = (tuple(lin(c)) for c in ((176, 142, 92), (138, 108, 68), (238, 232, 218)))
    n = 18
    ring = lambda k, r: (math.cos(2 * math.pi * k / n) * .4 * r + .06, math.sin(2 * math.pi * k / n) * .26 * r)
    rnd = random.Random(3)
    p.add([(.06, 0, .06)] + [(*ring(k, .6), .045) for k in range(n)] + [(*ring(k, 1), 0) for k in range(n)],
          [(0, 1 + k, 1 + (k + 1) % n) for k in range(n)] + [(1 + k, 1 + n + k, 1 + n + (k + 1) % n, 1 + (k + 1) % n) for k in range(n)],
          [top] + [top if rnd.random() < .7 else rim for _ in range(n)] + [rim] * n)
    p.add([(*ring(k, 1), 0) for k in range(n)], [tuple(reversed(range(n)))], under)
    tail = [(-.3, .05, .01), (-.52, .13, .01), (-.52, -.13, .01), (-.3, -.05, .01)]
    p.add(tail, [(0, 1, 2, 3)], rim)
    p.add([(x, y, -.01) for x, y, _ in tail], [(3, 2, 1, 0)], under)
    for y in (-.04, .06):
        p.ball((.34, y, .06), (.035, .035, .03), tuple(lin((250, 246, 225))), 2)
        p.ball((.35, y, .08), (.02, .02, .016), tuple(lin((16, 18, 22))), 1)
    return p.build('karei')

def squid(name, body, dots, finc, wide, ws, fin):
    p = Part()
    body, dots, finc = (np.array(lin(c)) for c in (body, dots, finc))
    rnd = random.Random(5)
    xs = [.5, .42, .28, .1, -.06, -.12]
    seg = 10
    vs = [(x, math.cos(2 * math.pi * k / seg) * wide * w, math.sin(2 * math.pi * k / seg) * .11 * w) for x, w in zip(xs, ws) for k in range(seg)]
    p.add(vs, [(a * seg + k, (a + 1) * seg + k, (a + 1) * seg + (k + 1) % seg, a * seg + (k + 1) % seg) for a in range(len(xs) - 1) for k in range(seg)] + [tuple(range(seg))],
          [tuple(dots if v[2] > .01 and rnd.random() < .4 else body) for v in vs])
    for s in (-1, 1):
        e = list(zip((.48, .38, .2, .02, -.1), fin))
        pts = [(x, s * y, .01) for x, y in e]
        p.add(pts, [range(5)], tuple(finc)); p.add(pts, [tuple(reversed(range(5)))], tuple(finc))
    p.ball((-.17, 0, 0), (.075, .075, .065), tuple(body), 2)
    for s in (-1, 1):
        p.ball((-.17, s * .07, .01), (.035, .022, .035), tuple(lin((120, 200, 196))), 2)
        p.ball((-.17, s * .087, .01), (.02, .01, .02), tuple(lin((16, 18, 22))), 1)
    for k in range(8):
        t = 2 * math.pi * k / 8
        a = (-.22, math.cos(t) * .04, math.sin(t) * .035)
        b = (-.36, math.cos(t) * .075, math.sin(t) * .06)
        c = (-.46 - .03 * (k % 2), math.cos(t) * .05, math.sin(t) * .045 + .02)
        p.rod(a, b, .016, tuple(body), 4, .012); p.rod(b, c, .012, tuple(dots), 4, .003)
    return p.build(name)

def build_fish():
    fish('aji', .25, .13, (92, 128, 120), (236, 240, 236), (214, 190, 96), stripe=(206, 190, 110), eye=.042, fork=1)
    fish('mebaru', .36, .17, (104, 92, 76), (206, 192, 168), (92, 78, 62), spots=(78, 66, 54), spiny=6, eye=.066, fork=.1)
    fish('kasago', .33, .2, (178, 78, 54), (240, 206, 184), (196, 92, 62), spots=(120, 46, 36), spiny=8, eye=.056, fork=0)
    fish('chinu', .42, .16, (84, 92, 100), (214, 220, 222), (62, 68, 76), stripe=(150, 158, 164), spiny=7, eye=.048, fork=.8)
    fish('kisu', .17, .12, (214, 190, 152), (250, 244, 234), (232, 214, 176), eye=.034, fork=.6)
    fish('ako', .35, .2, (150, 100, 70), (232, 200, 172), (166, 104, 66), spots=(232, 120, 48), spiny=9, eye=.05, fork=-1)
    fish('tachiuo', .15, .055, (176, 192, 206), (240, 246, 250), (214, 224, 232), eye=.036, ribbon=True)
    flatfish()
    # アオリイカは胴の全長にわたる丸いひれ、コウイカは幅広の胴をふちどる細いひれが特徴
    squid('aoriika', (240, 214, 196), (176, 104, 84), (250, 236, 226), .13, [.05, .42, .78, 1, .95, .8], (0, .13, .23, .23, .13))
    squid('kouika', (206, 172, 132), (112, 76, 52), (244, 232, 212), .19, [.3, .72, .95, 1, .95, .82], (.04, .18, .235, .235, .19))

# ---------- 書き出し ----------
def clear():
    global MAT
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MAT = None

def export(name):
    tris = sum(len(p.vertices) - 2 for o in bpy.data.objects if o.type == 'MESH' for p in o.data.polygons)
    path = f'{ROOT}/models/{name}.glb'
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_normals=False, export_texcoords=False,
                              export_vertex_color='ACTIVE', export_yup=True, export_animations=False)
    print(f'{name}: {tris}三角形 {os.path.getsize(path) / 1024:.0f}KB')

os.makedirs(f'{ROOT}/models', exist_ok=True)
os.makedirs(f'{ROOT}/blender', exist_ok=True)
only = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
for spot in (s for s in (TADO, SHIMO, TOYO) if not only or s['id'] in only):
    random.seed(7)
    clear()
    print('木', build_spot(spot))
    export(spot['id'])
    bpy.ops.wm.save_as_mainfile(filepath=f"{ROOT}/blender/{spot['id']}.blend")
clear()
build_fish()
export('fish')
for i, o in enumerate(bpy.data.objects):
    o.location.y = -i * .7
bpy.ops.wm.save_as_mainfile(filepath=f'{ROOT}/blender/fish.blend')
