"""
Viste y pinta a los aventureros: parte de la malla de build-hero.mjs (volcada por pack.mjs), alisa la ropa, suaviza el gesto,
añade las prendas de cada versión y hornea un mapa de color (multiplica al color de cada zona) y otro de normales.
Uso: python3 build.py <carpeta de trabajo> <adult|girl|child> <a|b|c> [lado del mapa]
Versiones: a = pulido, la del juego; b (capa) y c (mochila) son las descartadas. La capa necesita además huesos propios en src/avatar/hero.ts.
Dependencias: numpy scipy pillow trimesh embreex xatlas scikit-image fast-simplification
"""
import json, sys, time
import numpy as np, trimesh, xatlas
from PIL import Image
from scipy.sparse import coo_matrix, diags
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree
from scipy.ndimage import distance_transform_edt
from forms import *

DIR, AGE, LOOK = sys.argv[1:4]; SIZE = int(sys.argv[4]) if len(sys.argv) > 4 else 2048
TALL = {'adult': 1.7, 'girl': 1.66, 'child': 1.15}[AGE]; CHILD, GIRL = AGE == 'child', AGE == 'girl'
ZONES = 'skin hair tunic shirt scarf leather gold trousers boots cuff sole eyeWhite iris dark mouth'.split(); Z = {n: i for i, n in enumerate(ZONES)}
T0 = time.time(); log = lambda *a: print(f'{time.time() - T0:5.1f}s', *a, flush=True)

# ---------- malla de partida, en metros (pies en y = 0, mira a +z) ----------
d = json.load(open(f'{DIR}/{AGE}.json')); arr = lambda k, n: np.array(d[k], float).reshape(-1, n)
names = [n.replace('mixamorig', '') for n in d['names']]; parents = list(d['parents']); K = TALL / 2
bind = np.linalg.inv(arr('ibm', 16).reshape(-1, 4, 4).transpose(0, 2, 1)); hipz = bind[names.index('Hips')][2, 3]
metres = lambda p: np.stack([p[:, 0] * K, (p[:, 1] + 1) * K, (p[:, 2] - hipz) * K], 1)
P, N, J, W, zone, F = metres(arr('POSITION', 3)), unit(arr('NORMAL', 3)), arr('JOINTS_0', 4).astype(int), arr('WEIGHTS_0', 4), arr('_ZONE', 4)[:, 0].astype(int), np.array(d['idx']).reshape(-1, 3)
at = {n: metres(bind[i][:3, 3][None])[0] for i, n in enumerate(names)}
rot = {n: unit(bind[i][:3, :3].T).T for i, n in enumerate(names)}     # orientación de cada hueso
dense = np.zeros((len(P), len(names) + 16)); np.add.at(dense, (np.arange(len(P))[:, None], J), W)
U = TALL / 1.7                                                       # escala de los detalles

class Part:
    def __init__(s, name, zone, V, N, F, W, axis=None): s.name, s.zone, s.V, s.N, s.F, s.W, s.axis, s.uvk = name, zone, V, N, F, W, axis, 1.
    def renormal(s): s.N = normals(s.V, s.F)
parts = []
_, k = np.unique(np.c_[np.round(P, 5), zone], axis=0, return_inverse=True); k = k.ravel(); e = k[F]
_, comp = connected_components(coo_matrix((np.ones(len(e) * 2), (np.r_[e[:, 0], e[:, 1]], np.r_[e[:, 1], e[:, 2]])), shape=(k.max() + 1,) * 2), directed=False); comp = comp[k]
arm = {s: (at[s + 'Arm'], at[s + 'ForeArm'], at[s + 'Hand']) for s in ('Left', 'Right')}; leg = {s: (at[s + 'UpLeg'], at[s + 'Leg'], at[s + 'Foot']) for s in ('Left', 'Right')}
for j in np.unique(comp):
    f = F[comp[F[:, 0]] == j]; kk, first, inv = np.unique(k[f].ravel(), return_index=True, return_inverse=True); v = f.ravel()[first]; f = inv.reshape(-1, 3)
    f = f[(f[:, 0] != f[:, 1]) & (f[:, 1] != f[:, 2]) & (f[:, 0] != f[:, 2])]
    if len(f) < 8: continue
    V, z = P[v], ZONES[zone[v[0]]]; c = (V.min(0) + V.max(0)) / 2; h = np.ptp(V, axis=0); s = 'Left' if c[0] > 0 else 'Right'; side = abs(c[0]) > .1 * U; n, ax = z, None
    if z == 'skin': n = 'hand' if side else 'face' if len(f) > 1000 else 'neck'
    elif z == 'hair' and len(f) < 400: n = 'brow'
    elif z == 'leather': n = 'bracer' if side else 'belt' if h[1] < .2 * U else 'strap'
    elif z == 'shirt': n = ('upperarm' if c[1] > at['LeftForeArm'][1] else 'forearm') if side else 'trim' if h[0] > .3 * U else 'collar'
    elif z == 'tunic': n = 'sleeve' if side else 'torso' if c[1] > at['Spine'][1] + .05 * U else 'skirt'
    elif z == 'trousers': n = 'thigh' if abs(c[0]) > .03 and c[1] > at['LeftLeg'][1] else 'shin' if abs(c[0]) > .03 else 'pelvis'
    elif z == 'scarf': n = 'scarf' if CHILD and h[1] > .1 else 'tie' if GIRL and c[1] > at['Head'][1] else 'sash' if h[1] < .1 * U else 'sashEnd'
    elif z == 'boots': n = 'foot' if h[2] > .25 * U else 'shaft'
    if n in ('torso', 'skirt') and c[1] > at['Spine2'][1]: n = 'lapel'
    if n == 'skirt' and c[1] > at['Spine1'][1]: n = 'lapel'
    if n in ('hand', 'bracer', 'forearm'): ax = arm[s][1:]
    elif n in ('sleeve', 'upperarm'): ax = arm[s][:2]
    elif n == 'thigh': ax = leg[s][:2]
    elif n in ('shin', 'shaft', 'cuff'): ax = leg[s][1:]
    p = Part(n, z, V.copy(), N[v].copy(), f, dense[v].copy(), ax); p.side = s; parts.append(p)
get = lambda *n: [p for p in parts if p.name in n]
log(AGE, LOOK, sorted({p.name for p in parts}))

# ---------- alisar la ropa: se quitan los bollos y se guarda la forma ----------
def relax(p, it, lam=.55, mu=-.57, hold=None):
    n = len(p.V); E = np.concatenate([p.F[:, [0, 1]], p.F[:, [1, 2]], p.F[:, [2, 0]]]); key = np.sort(E, 1); _, i, c = np.unique(key, axis=0, return_index=True, return_counts=True)
    A = coo_matrix((np.ones(len(E)), (E[:, 0], E[:, 1])), shape=(n, n)).tocsr(); A = ((A + A.T) > 0).astype(float); deg = np.asarray(A.sum(1)).ravel(); M = diags(1 / np.maximum(deg, 1)) @ A
    edge = np.zeros(n, bool); edge[key[i[c == 1]].ravel()] = True
    for _ in range(it):
        for l in (lam, mu): step = l * (M @ p.V - p.V); step[edge] = 0; p.V = p.V + (step if hold is None else step * hold[:, None])
    p.renormal()
hemTree = cKDTree(np.concatenate([p.V for p in get('trim')]))
for p in parts:
    if p.name == 'skirt': relax(p, 26, hold=smooth(.012, .05, hemTree.query(p.V)[0] / U))   # el bajo sigue cosido al ribete
    elif p.name in ('torso', 'thigh', 'shin', 'pelvis', 'upperarm', 'forearm'): relax(p, 26)
    elif p.name == 'sleeve': relax(p, 12)
    elif p.name in ('shaft', 'foot', 'bracer', 'lapel', 'scarf', 'sashEnd'): relax(p, 5)

for p in get('belt') + [p for p in get('gold')]: p.V = p.V + p.N * .0045 * U          # el cinturón queda por encima de la túnica ya lisa

# ---------- gesto: cejas relajadas, ojos algo más abiertos y sonrisa ----------
face = get('face')[0]; eyes = [p for p in parts if p.zone in ('eyeWhite', 'iris', 'dark')]
eye = {s: np.mean([(p.V.min(0) + p.V.max(0)) / 2 for p in eyes if p.side == s and p.zone == 'eyeWhite'], 0) for s in ('Left', 'Right')}; span = eye['Left'][0] - eye['Right'][0]
facem = trimesh.Trimesh(face.V, face.F, process=False)
def front(x, y):
    """Profundidad de la cara en (x, y)."""
    o = np.stack([x, y, np.full(len(x), 1.)], 1); loc, ray, _ = facem.ray.intersects_location(o, np.tile([0, 0, -1.], (len(x), 1)), multiple_hits=False); z = np.full(len(x), np.nan); z[ray] = loc[:, 2]; return z
def slide(p, x, y):
    """Mueve una pieza pegada a la cara a (x, y) conservando lo que sobresale."""
    dz = front(x, y) - front(p.V[:, 0], p.V[:, 1]); p.V = np.stack([x, y, p.V[:, 2] + np.nan_to_num(dz)], 1)
for p in get('brow'):
    c = (p.V.min(0) + p.V.max(0)) / 2; o = (p.V[:, 0] - c[0]) * np.sign(c[0]); w = np.ptp(p.V[:, 0])
    slide(p, p.V[:, 0], p.V[:, 1] + .006 * U - .36 * o - .10 * w * (o / (w / 2)) ** 2)
for p in eyes:
    c = eye[p.side]; o = (p.V[:, 0] - c[0]) * np.sign(c[0]); slide(p, c[0] + (p.V[:, 0] - c[0]) * 1.04, c[1] + (p.V[:, 1] - c[1] - .10 * o) * 1.10)
for p in get('mouth'): m = p.V.mean(0); x = (p.V[:, 0] - m[0]) * 1.22; slide(p, m[0] + x, p.V[:, 1] + 5.5 * x * x / U)

# ---------- proporciones ----------
HEADK, HANDK, FOOTK, BRACER = {'a': (1, 1.12, 1, .88), 'b': (1.02, 1.12, 1, .88), 'c': (1.13, 1.22, 1.08, .96)}[LOOK]
if CHILD: HEADK = 1 + (HEADK - 1) * .5
def around(V, o, a, k):                                              # escala radial alrededor de un eje
    a = unit(a); h = ((V - o) @ a)[:, None] * a; return o + h + (V - o - h) * k
for p in get('bracer'): p.V = around(p.V, p.axis[0], p.axis[1] - p.axis[0], BRACER); p.renormal()
for p in get('hand'): p.V = p.axis[1] + (p.V - p.axis[1]) * HANDK
for n in names:
    for s in ('Left', 'Right'):
        if n.startswith(s + 'Hand') and n != s + 'Hand' and '_end' not in n: at[n] = at[s + 'Hand'] + (at[n] - at[s + 'Hand']) * HANDK
headw = lambda p: p.W[:, names.index('Head')]
for p in parts:
    w = headw(p)
    if w.max() > .5: p.V = p.V + (p.V - at['Head']) * ((HEADK - 1) * w)[:, None]
for p in get('foot', 'sole'): o = at[p.side + 'Foot'] * [1, 0, 1]; p.V = o + (p.V - o) * [FOOTK, 1, FOOTK]
for s in eye: eye[s] = at['Head'] + (eye[s] - at['Head']) * HEADK
TOP = TALL + (TALL - at['Head'][1]) * (HEADK - 1); span *= HEADK

# ---------- huesos de más: parpadeo, cejas y capa ----------
extra = []
def bone(name, parent, pos): names.append(name); parents.append(names.index(parent)); at[name] = np.array(pos, float); rot[name] = rot[parent]; extra.append(name); return len(names) - 1
mid = (eye['Left'] + eye['Right']) / 2; be = bone('Eyes', 'Head', mid - [0, .007 * U, 0]); bb = bone('Brows', 'Head', mid + [0, .03 * U, 0])
for p in eyes: p.W[:] = 0; p.W[:, be] = 1
for p in get('brow'): p.W[:] = 0; p.W[:, bb] = 1

# ---------- prendas nuevas ----------
body = [p for p in parts if p.name in ('torso', 'skirt', 'sleeve', 'lapel', 'belt', 'pelvis')]; bodyV = np.concatenate([p.V for p in body]); bodyW = np.concatenate([p.W for p in body]); tree = cKDTree(bodyV)
off = np.cumsum([0] + [len(p.V) for p in body]); bodym = trimesh.Trimesh(bodyV, np.concatenate([p.F + o for p, o in zip(body, off)]), process=False)
def near(V, k=12): dd, i = tree.query(V, k); w = 1 / (dd + .01); return (bodyW[i] * (w / w.sum(1, keepdims=True))[..., None]).sum(1)
def rigid(V, **w): R = np.zeros((len(V), dense.shape[1])); [R.__setitem__((slice(None), names.index(n)), x) for n, x in w.items()]; return R
def put(name, zone, m, W, axis=None, side='Left'): p = Part(name, zone, *m, W, axis); p.side = side; parts.append(p); return p
def sdf(f, tris, lo, hi, cell=.006): return mesh(f, lo, hi, cell * max(U, .75), tris)
def drop(*n): parts[:] = [p for p in parts if p.name not in n]
neck, sh = at['Neck'], at['LeftArm']; yS = sh[1]; wS = sh[0]

def cowl(thin, tip):
    """Pañuelo o capucha caída alrededor del cuello; `tip`: largo de la punta que cae por la espalda."""
    c = neck + [0, -.03 * U, .004]; rx, rz = .092 * U, .088 * U
    def f(p):
        q = p - c; a = np.arctan2(q[:, 0], q[:, 2]); back = .5 - .5 * np.cos(a); y = (.020 * back - .035 * (1 - back)) * U
        R = np.stack([np.sin(a) * rx * (1 + .28 * back), y, np.cos(a) * rz * (1 + .34 * back)], 1); r = (.027 + (.030 if tip else .008) * back) * U * thin
        r = r * (1 + .10 * np.sin(a * 3 + q[:, 1] / U * 60)); D = (q - R) * [1, .82, 1]
        s = np.linalg.norm(D, axis=1) - r
        if tip: s = smin(s, capsule(p * [.72, 1, 1], c * [.72, 1, 1] + np.array([0, .0, -.125]) * U, c * [.72, 1, 1] + np.array([0, -tip, -.165]) * U, .062 * U, .012 * U), .05 * U)
        return s
    lo, hi = c - np.array([.2, .12 + tip, .26]) * U, c + np.array([.2, .12, .18]) * U; m = sdf(f, 3200, lo, hi, .007); return put('cowl', 'scarf', m, near(m[0]) * .75 + rigid(m[0], Neck=.25))

if LOOK == 'b':
    drop('scarf', 'sashEnd', 'strap'); parts[:] = [p for p in parts if not (p.zone == 'gold' and p.V[:, 1].mean() > at['Spine1'][1])]
    cowl(1.1, .15)
    for p in get('belt'):                                            # la bolsa del cinturón se aplana: queda debajo de la capa
        t = cKDTree(p.V[p.V[:, 0] > 0] * [-1, 1, 1]); m = (p.V[:, 0] < -.02 * U) & (p.V[:, 2] < 0); q = p.V[m]; dd, i = t.query(q[:, [0, 1, 2]] * [1, 0, 1] + [0, at['Spine'][1] - .03 * U, 0]); ref = (p.V[p.V[:, 0] > 0] * [-1, 1, 1])[i]; q[:, 2] = np.maximum(q[:, 2], ref[:, 2] - .008 * U); p.V[m] = q; p.renormal()
    parts[:] = [p for p in parts if not (p.zone == 'gold' and p.V[:, 2].mean() < 0)]
    c = neck + np.array([0, -.075, .125]) * U; m = sdf(lambda p: np.minimum(cylinder(p, c - [0, 0, .012 * U], c + [0, 0, .008 * U], .024 * U, .005 * U), ring(p, c + [0, 0, .008 * U], [0, 0, 1], .019 * U, .005 * U)), 500, c - .05 * U, c + .05 * U, .003)
    put('clasp', 'gold', m, near(m[0]) * 0 + rigid(m[0], Spine2=.8, Neck=.2))
    # capa: una rejilla que baja desde los hombros y termina en dos puntas
    r, cols = 34, 41; v = np.linspace(0, 1, r)[:, None]; u = np.linspace(-1, 1, cols)[None]
    y0, y1 = yS + .055 * U, .40 * TALL
    wide = (.105 + .085 * smooth(0, .30, v) + .085 * v) * U * (wS / U / .169) ** .6; x = u * wide * (1 - .02 * np.cos(u * 9))
    tail = y1 + U * (.115 * np.exp(-(u / .30) ** 2) + .09 * np.abs(u) ** 5); y = y0 - .05 * U * np.abs(u) ** 2.2 * (1 - v) + (tail - y0) * v
    o = np.stack([np.clip(x, -wS * .98, wS * .98), np.broadcast_to(y, x.shape), np.full(x.shape, -1.)], -1).reshape(-1, 3); z = np.full(len(o), np.nan)
    loc, ray, _ = bodym.ray.intersects_location(o, np.tile([0, 0, 1.], (len(o), 1)), multiple_hits=False); z[ray] = loc[:, 2]; z = z.reshape(x.shape)
    z = np.where(np.isnan(z), 9, z); z = np.minimum.accumulate(np.minimum(z, .05), 0); base = np.minimum(z - .026 * U, (-.090 - .165 * v ** 1.1) * U)
    base = base + .035 * U * np.abs(u) ** 2.6 * (1 - .6 * v); z = base + (.018 * np.cos(u * np.pi * 4.5) + .007 * np.cos(u * np.pi * 9 + 1)) * smooth(.12, .8, v) * U
    from scipy.ndimage import gaussian_filter
    z = gaussian_filter(z, (1.6, .7), mode='nearest'); grid = np.stack([x, np.broadcast_to(y, x.shape), z], -1)
    V, Nn, Fm = sheet(grid, .007 * U); vv = np.tile(np.broadcast_to(v, x.shape).ravel(), 2); uu = np.tile(np.broadcast_to(u, x.shape).ravel(), 2)
    ids = {s: [] for s in 'LR'}; rows = [.10, .40, .70]
    for s, g in (('L', .5), ('R', -.5)):
        for i, t in enumerate(rows):
            j = int(round(t * (r - 1))), int(round((g + 1) / 2 * (cols - 1))); ids[s].append(bone(f'Cape{i + 1}{s}', 'Spine2' if i == 0 else f'Cape{i}{s}', grid[j]))
    R = near(V) * 0; l = smooth(-.55, .55, uu); ks = [smooth(t - .10, t + .12, vv) for t in rows]; R[:, names.index('Spine2')] = 1 - ks[0]
    for s, w in (('L', l), ('R', 1 - l)):
        for i in range(3): R[:, ids[s][i]] = w * (ks[i] - (ks[i + 1] if i < 2 else 0))
    hem = vv[Fm].min(1) > 1 - 3.1 / (r - 1)
    for nm, zn, sel in (('cape', 'scarf', ~hem), ('capeHem', 'shirt', hem)):
        ii, inv = np.unique(Fm[sel], return_inverse=True); p = put(nm, zn, (V[ii], Nn[ii], inv.reshape(-1, 3)), R[ii]); p.uv2 = np.stack([uu[ii], vv[ii]], 1)

if LOOK == 'c':
    drop('strap', 'scarf', 'sashEnd'); parts[:] = [p for p in parts if not (p.zone == 'gold' and p.V[:, 1].mean() > at['Spine1'][1])]   # fuera la correa y su broche
    cowl(.92, 0); kc = neck + np.array([.018, -.085, .125]) * U
    m = sdf(lambda p: smin(smin(capsule(p, kc, kc + np.array([0, .012, -.01]) * U, .021 * U), capsule(p * [1, 1, 1.9], (kc + np.array([.004, -.01, 0]) * U) * [1, 1, 1.9], (kc + np.array([.045, -.095, .012]) * U) * [1, 1, 1.9], .012 * U, .025 * U), .01 * U),
            capsule(p * [1, 1, 1.9], (kc + np.array([-.004, -.01, 0]) * U) * [1, 1, 1.9], (kc + np.array([-.035, -.075, .012]) * U) * [1, 1, 1.9], .012 * U, .022 * U), .01 * U), 900, kc - .14 * U, kc + .14 * U, .0045)
    put('knot', 'scarf', m, near(m[0]))
    o = np.array([0, (at['Spine1'][1] + at['Spine2'][1]) / 2 + .03 * U, 0]); hit = bodym.ray.intersects_location([[0, o[1], -1]], [[0, 0, 1]], multiple_hits=False)[0]; zb = hit[0][2] - .012 * U
    Q = lambda x, y, z: np.array([x * U, o[1] + y * U, zb + z * U]); bw = lambda V: rigid(V, Spine2=.62, Spine1=.38); lo, hi = Q(-.34, -.36, -.3), Q(.34, .36, .06)
    taper = lambda p: np.stack([p[:, 0] * (1 + .55 * (p[:, 1] - o[1])), p[:, 1], p[:, 2]], 1)
    sack = lambda p: smax(box(taper(p), Q(0, -.01, -.082), np.array([.142, .172, .082]) * U, .055 * U), 0 * p[:, 0] - 1, .01)
    m = sdf(lambda p: smin(smin(sack(p), box(p, Q(0, -.085, -.178), np.array([.088, .062, .030]) * U, .026 * U), .014 * U), np.minimum(*[box(p, Q(s * .158, -.075, -.075), np.array([.030, .075, .050]) * U, .027 * U) for s in (1, -1)]), .014 * U), 3200, lo, hi); put('pack', 'cuff', m, bw(m[0]))
    flap = lambda p: smax(box(taper(p), Q(0, .012, -.084), np.array([.153, .168, .096]) * U, .060 * U), -(p[:, 1] - (o[1] + .045 * U + .9 * np.abs(p[:, 0]) ** 2 / U)), .014 * U)
    m = sdf(flap, 1700, lo, hi); put('flap', 'leather', m, bw(m[0]))
    m = sdf(lambda p: smax(box(p, Q(0, -.095, -.182), np.array([.095, .068, .036]) * U, .028 * U), -(p[:, 1] - (o[1] - .085 * U)), .008 * U), 600, lo, hi, .005); put('flap', 'leather', m, bw(m[0]))
    a, b = Q(-.215, -.235, -.085), Q(.215, -.235, -.085); m = sdf(lambda p: cylinder(p, a, b, .068 * U, .022 * U) + .0035 * U * np.sin(np.hypot(p[:, 1] - a[1], p[:, 2] - a[2]) / U * 300) * smooth(.19 * U, .212 * U, np.abs(p[:, 0])), 2400, lo, hi); put('roll', 'scarf', m, bw(m[0]))
    for s in (1, -1):
        m = sdf(lambda p: ring(p * [1, 1, 1], Q(s * .105, -.235, -.085), [1, 0, 0], .068 * U, .009 * U), 420, lo, hi, .005); put('tie2', 'leather', m, bw(m[0]))
        m = sdf(lambda p: box(p, Q(s * .070, .035, -.187), np.array([.014, .070, .008]) * U, .005 * U), 200, lo, hi, .004); put('tie2', 'boots', m, bw(m[0]))
        m = sdf(lambda p: smax(box(p, Q(s * .070, -.022, -.193), np.array([.020, .017, .007]) * U, .004 * U), -box(p, Q(s * .070, -.022, -.193), np.array([.011, .008, .02]) * U, .002 * U), .002), 260, Q(-.1, -.06, -.22), Q(.1, .02, -.16), .003); put('clasp', 'gold', m, bw(m[0]))
    ta, tb = Q(-.205, -.16, -.06), Q(-.235, .285, -.075); dd = unit(tb - ta)   # tubo de mapas
    m = sdf(lambda p: cylinder(p, ta, tb, .034 * U, .006 * U), 500, lo, hi); put('tube', 'shirt', m, bw(m[0]), (ta, tb), 'Right')
    m = sdf(lambda p: np.minimum(np.minimum(cylinder(p, tb - dd * .035 * U, tb + dd * .008 * U, .040 * U, .007 * U), cylinder(p, ta - dd * .008 * U, ta + dd * .03 * U, .040 * U, .007 * U)), cylinder(p, ta + dd * .21 * U, ta + dd * .235 * U, .038 * U, .004 * U)), 800, lo, hi, .005); put('tie2', 'leather', m, bw(m[0]))
    for s in (1, -1):                                                # correas por encima del hombro y bajo el brazo
        w = wS / .169
        key = np.array([[.075, .17, -.03], [.080, .215, .02]]) * U; key = [Q(s * .078 * w, .165, .0), np.array([s * .082 * w, yS + .075 * U, -.045 * U]), np.array([s * .088 * w, yS + .085 * U, .01 * U]), np.array([s * .095 * w, yS + .02 * U, .11 * U]), np.array([s * .100 * w, yS - .09 * U, .15 * U]), np.array([s * .125 * w, yS - .18 * U, .12 * U]), np.array([s * .165 * w, yS - .235 * U, .03 * U]), np.array([s * .150 * w, yS - .25 * U, -.06 * U]), Q(s * .115, -.13, .0)]
        from scipy.interpolate import CubicSpline
        kk = np.array(key); t = np.r_[0, np.cumsum(np.linalg.norm(np.diff(kk, axis=0), axis=1))]; path = CubicSpline(t, kk)(np.linspace(0, t[-1], 44)); tors = [p for p in body if p.name in ('torso', 'lapel')]; oo = np.cumsum([0] + [len(p.V) for p in tors]); tm = trimesh.Trimesh(np.concatenate([p.V for p in tors]), np.concatenate([p.F + q for p, q in zip(tors, oo)]), process=False)
        cp, _, tri = trimesh.proximity.closest_point(tm, path); out = tm.face_normals[tri]
        for _ in range(8): out[1:-1] = (out[:-2] + out[1:-1] * 2 + out[2:]) / 4; cp[1:-1] = (cp[:-2] + cp[1:-1] * 2 + cp[2:]) / 4
        out = unit(out); m = ribbon(cp + out * .007 * U, out, .034 * U, .007 * U); put('strap2', 'leather', m, near(m[0]), side='Left' if s > 0 else 'Right')
log('piezas', sum(len(p.F) for p in parts), 'triángulos')

# ---------- despliegue UV: la cara y las manos llevan más resolución ----------
GAIN = {'face': 1.9, 'hand': 1.3, 'neck': .8, 'hair': 1., 'pelvis': .25, 'eyeWhite': .5, 'iris': .6, 'dark': .5, 'mouth': .6, 'sole': .6, 'capeHem': 1.25, 'trim': 1.3}
atlas = xatlas.Atlas()
for p in parts: atlas.add_mesh((p.V * GAIN.get(p.name, 1)).astype(np.float32), p.F.astype(np.uint32), p.N.astype(np.float32))
co = xatlas.ChartOptions(); co.max_cost = 6; co.normal_deviation_weight = 1.; po = xatlas.PackOptions(); po.resolution = 1024; po.padding = 3; po.bilinear = True
atlas.generate(co, po); V, Nn, WW, UV, zn, pid, FF, uv2 = [], [], [], [], [], [], [], []; base = 0
for i, p in enumerate(parts):
    vm, ix, uv = atlas[i]; V.append(p.V[vm]); Nn.append(p.N[vm]); WW.append(p.W[vm]); UV.append(uv); zn.append(np.full(len(vm), Z[p.zone])); pid.append(np.full(len(vm), i)); FF.append(ix.astype(int) + base); uv2.append(p.uv2[vm] if hasattr(p, 'uv2') else np.zeros((len(vm), 2))); base += len(vm)
V, Nn, WW, UV, zn, pid, FF, uv2 = map(np.concatenate, (V, Nn, WW, UV, zn, pid, FF, uv2)); log('atlas', atlas.width, atlas.height, 'vértices', len(V))
if atlas.height > atlas.width * 1.02 or atlas.atlas_count > 1: UV = UV * [1, 1]; log('aviso: atlas no cuadrado', atlas.atlas_count)

# ---------- rasterizar el atlas ----------
S = SIZE; uvp = UV * S - .5; tri = np.full((S, S), -1, np.int32); bar = np.zeros((S, S, 3), np.float32)
for t, (a, b, c) in enumerate(uvp[FF]):
    x0, y0 = np.floor(np.minimum(np.minimum(a, b), c)).astype(int); x1, y1 = np.ceil(np.maximum(np.maximum(a, b), c)).astype(int) + 1; x0, y0 = max(x0, 0), max(y0, 0); x1, y1 = min(x1, S), min(y1, S)
    den = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
    if abs(den) < 1e-9 or x1 <= x0 or y1 <= y0: continue
    X, Y = np.meshgrid(np.arange(x0, x1), np.arange(y0, y1)); w1 = ((X - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (Y - a[1])) / den; w2 = ((b[0] - a[0]) * (Y - a[1]) - (X - a[0]) * (b[1] - a[1])) / den; w0 = 1 - w1 - w2
    m = (w0 >= -.02) & (w1 >= -.02) & (w2 >= -.02); tri[Y[m], X[m]] = t; bar[Y[m], X[m]] = np.stack([w0[m], w1[m], w2[m]], 1)
on = tri >= 0; tt = tri[on]; bb_ = bar[on][..., None]; ip = lambda A: (A[FF[tt]] * bb_).sum(1)
p3, n3, part, uvx = ip(V), unit(ip(Nn)), pid[FF[tt, 0]], ip(uv2); log('texels', len(tt))
E1, E2 = V[FF[:, 1]] - V[FF[:, 0]], V[FF[:, 2]] - V[FF[:, 0]]; D1, D2 = UV[FF[:, 1]] - UV[FF[:, 0]], UV[FF[:, 2]] - UV[FF[:, 0]]; det = D1[:, 0] * D2[:, 1] - D2[:, 0] * D1[:, 1]; det = np.where(np.abs(det) < 1e-14, 1e-14, det)[:, None]
Tg = unit((E1 * D2[:, 1:] - E2 * D1[:, 1:]) / det)[tt]; Bt = unit((E2 * D1[:, :1] - E1 * D2[:, :1]) / det)[tt]; Tg = unit(Tg - (Tg * n3).sum(1, keepdims=True) * n3); Bt = unit(Bt - (Bt * n3).sum(1, keepdims=True) * n3)

# ---------- relieve (m) y pintura, pieza a pieza ----------
yB = at['Spine'][1] - .005 * U; yHem = np.concatenate([p.V for p in get('trim')])[:, 1].min()
def frame(p, q):                                                     # a lo largo del miembro (0–1) y ángulo alrededor
    a, b = p.axis; L = np.linalg.norm(b - a); ax = (b - a) / L; h = (q - a) @ ax; r = q - a - h[:, None] * ax; fwd = unit(np.array([0, 0, 1.]) - ax[2] * ax); sd = np.cross(ax, fwd); return h / L, np.arctan2(r @ sd, r @ fwd), h
ridge = lambda x: 1.1 - np.sqrt(x * x + .02)
def height(p, q):
    n = p.name; s = q / U
    if n in ('torso', 'lapel'):
        a = np.arctan2(s[:, 0], s[:, 2]); up = (q[:, 1] - yB) / U
        gather = ridge(noise(np.stack([np.sin(a) * 4.2, up * 2.6, np.cos(a) * 4.2], 1))) ** 2 * np.exp(-np.maximum(up, 0) / .10) * .012   # frunces sobre el cinturón
        pull = ridge(noise(np.c_[s[:, 0] * 5, (s[:, 1] - .9 * np.abs(s[:, 0])) * 17, s[:, 2] * 4] + 3)) ** 3 * smooth(.05, .15, np.abs(s[:, 0])) * smooth(.12, .26, up) * .0055     # tirantez hacia las axilas
        return gather + pull + noise(s * [9, 6, 9]) * .0012
    if n == 'skirt':
        a = np.arctan2(s[:, 0], s[:, 2]); f = (yB - q[:, 1]) / (yB - yHem); return ridge(noise(np.stack([np.sin(a) * 5, f * .7, np.cos(a) * 5], 1) + 9)) ** 2 * (.006 + .010 * np.clip(f, 0, 1)) + noise(s * [9, 5, 9]) * .001
    if n in ('sleeve', 'upperarm', 'forearm', 'thigh', 'shin'):
        t, a, h = frame(p, q); h = h / U; c = {'sleeve': .75, 'upperarm': .95, 'forearm': .1, 'thigh': 1., 'shin': .1}[n]; f = np.exp(-((t - c) / .28) ** 2) + .25
        r = ridge(noise(np.stack([np.cos(a) * 1.1, h * (20 if 'arm' in n or n == 'sleeve' else 14) + np.sin(a) * 1.3, np.sin(a) * 1.1], 1) + len(n))) ** 2; return r * f * (.007 if n != 'thigh' else .008) + noise(s * 9) * .001
    if n in ('shaft', 'foot'):
        y = s[:, 1]; cr = ridge(noise(np.c_[s[:, 0] * 4, y * 26, s[:, 2] * 6])) ** 3 * (np.exp(-((y - .17) / .07) ** 2) * .006 + np.exp(-((y - .40) / .05) ** 2) * .003); return cr + noise(s * 160) * .00022 + noise(s * 14) * .0012
    if n == 'bracer': t, a, h = frame(p, q); return noise(s * 170) * .00022 - .0022 * np.exp(-((np.abs(t - .5) - .26) / .012) ** 2) + noise(s * 18) * .0008
    if n in ('belt', 'strap', 'strap2', 'flap', 'tie2', 'cuff'): return noise(s * 170) * .00025 + noise(s * 20) * .0009
    if n in ('pack', 'roll', 'tube'): return noise(s * 26) * .0011 + ridge(noise(s * [7, 11, 7])) ** 3 * (.005 if n == 'pack' else .002) + (np.sin(s[:, 0] * 900) + np.sin(s[:, 1] * 900)) * .00012
    if n in ('cowl', 'scarf', 'sash', 'sashEnd', 'knot'): a = np.arctan2(s[:, 0], s[:, 2] - neck[2] / U); y = s[:, 1]; return ridge(noise(np.stack([np.sin(a) * 1.4, y * 24 + np.cos(a) * 1.2, np.cos(a) * 1.4], 1))) ** 2 * .007
    if n in ('cape', 'capeHem'): return ridge(noise(np.c_[s[:, 0] * 9, s[:, 1] * 1.3, s[:, 2] * 1.5])) ** 2 * .005 + noise(s * [6, 4, 6]) * .0015
    if n in ('hair', 'brow'):
        c = at['Head'] + np.array([0, .13, -.01]) * U * HEADK; r = unit(q - c); az = np.arctan2(r[:, 0], r[:, 2]); pole = smooth(.96, .70, r[:, 1]); return pole * (noise(np.stack([np.sin(az) * 22, r[:, 1] * 1.6, np.cos(az) * 22], 1)) * .0015 + noise(np.stack([np.sin(az) * 50, r[:, 1] * 2, np.cos(az) * 50], 1)) * .0004)
    return np.zeros(len(q))
hgt = np.zeros((3, len(p3))); eps = .0008 * U
for i, p in enumerate(parts):
    m = part == i
    if not m.any(): continue
    for k, o in enumerate((0, Tg[m] * eps, Bt[m] * eps)): hgt[k, m] = height(p, p3[m] + o)
gx, gy = (hgt[1] - hgt[0]) / eps, (hgt[2] - hgt[0]) / eps; nt = unit(np.stack([-gx, -gy, np.ones_like(gx)], 1)); log('relieve')

# sombra entre piezas: rayos cortos desde uno de cada cuatro texels
scene = trimesh.Trimesh(V, FF, process=False); half = np.zeros((S, S), bool); half[::2, ::2] = True; sel = half[on]; q, nq = p3[sel], n3[sel]; R = 28; occ = np.zeros(len(q)); far = .09 * U; rng = np.random.default_rng(1)
for i in range(R):
    z = np.sqrt((i + .5) / R); f = i * 2.39996 + rng.random(len(q)) * 6.28; r = np.sqrt(1 - z * z); h = np.where(np.abs(nq[:, :1]) < .9, [[1., 0, 0]], [[0, 1., 0]]); a = unit(np.cross(nq, h)); b = np.cross(nq, a)
    dr = a * (np.cos(f) * r)[:, None] + b * (np.sin(f) * r)[:, None] + nq * z; o = q + nq * .0025 * U + dr * .001
    loc, ray, _ = scene.ray.intersects_location(o, dr, multiple_hits=False); dist = np.linalg.norm(loc - o[ray], axis=1); occ[ray] += np.clip(1 - dist / far, 0, 1)
ao = np.zeros((S, S)); ao[::2, ::2][on[::2, ::2]] = occ / R
idx = distance_transform_edt(~(on & half), return_distances=False, return_indices=True); ao = ao[idx[0], idx[1]]
from scipy.ndimage import gaussian_filter as gf
wgt = gf(on.astype(float), 2.5); ao = (gf(np.where(on, ao, 0), 2.5) / np.maximum(wgt, 1e-3))[on]; log('sombra')

rgb = np.ones((len(p3), 3)); hN = (hgt[0])                          # pintura: multiplica al color de la zona (1 = tal cual)
mulc = lambda m, c, k: rgb.__setitem__(m, rgb[m] * (1 + (np.array(c) - 1) * np.asarray(k)[..., None]))
AOK = {'face': .55, 'neck': .9, 'hand': .8, 'hair': .95}
for i, p in enumerate(parts):
    m = part == i
    if not m.any(): continue
    q = p3[m]; s = q / U; n = p.name; c = np.ones((len(q), 3)); h = hgt[0][m]; o = np.clip(ao[m] * 1.5, 0, 1)
    flat = p.zone in ('eyeWhite', 'iris', 'dark', 'mouth')
    tintv = lambda col, k: c * (1 + (np.array(col) - 1) * np.asarray(k)[:, None])
    if not flat:
        c = tintv([.42, .36, .46] if p.zone != 'skin' else [.72, .42, .40], o * AOK.get(n, 1.15 * .85))
        if n not in ('face', 'hand', 'neck', 'hair', 'brow'): c = tintv([.86, .84, .92], smooth(.0, .5, .5 - h / (h.max() + 1e-6)) * .95); c = tintv([1.16, 1.13, 1.06], smooth(.45, .9, h / (h.max() + 1e-6)) * .6)   # hondos fríos, crestas claras
        c = c * (1 + .035 * fbm(s * 11)[:, None])
    if n in ('torso', 'skirt', 'sleeve', 'lapel', 'thigh', 'shin', 'cape', 'pack', 'roll', 'cowl', 'sash'): c = c * (1 + .028 * (np.sin(s @ [700, 700, 260]) * np.sin(s @ [700, -700, 260])))[:, None]                   # trama
    if n == 'torso': c = tintv([1.10, 1.08, 1.0], smooth(at['Spine1'][1], yS, q[:, 1]) * .8)
    if n == 'skirt': c = tintv([.80, .78, .88], smooth(yB - .03 * U, yHem, q[:, 1]) * .55); y = (q[:, 1] - yHem) / U
    if n in ('sleeve', 'cape'):                                      # greca tono sobre tono
        if n == 'sleeve': t, a, _ = frame(p, q); hi_ = frame(p, p.V)[0].max(); w, g = (hi_ - t) * .31, a * .055
        else: w, g = (1 - uvx[m][:, 1]) * .8 - .075, uvx[m][:, 0] * .30
        band = lambda a, b: smooth(a - .0015, a + .0015, w) * smooth(b + .0015, b - .0015, w); zig = np.abs((g / .030) % 1 - .5) * .030
        k = band(.026, .030) + band(.056, .060) + smooth(.0035, .0015, np.abs(w - .034 - zig)) * band(.030, .056) + smooth(.005, .003, np.hypot((g / .030 % 1 - .5) * .030, w - .036 - 0)) * 0
        c = tintv([1.28, 1.22, 1.02], np.clip(k, 0, 1) * .9)
    if n in ('trim', 'capeHem'):                                     # cenefa bordada sobre el ribete claro
        g = np.arctan2(s[:, 0], s[:, 2]) * .22 if n == 'trim' else uvx[m][:, 0] * .30; ph = (g / .026) % 1 - .5
        if n == 'trim': w = (q[:, 1] - yHem) / U; w = np.where(w < .05, w - .013, 9); 
        else: w = (uvx[m][:, 1] - .955) * .75
        k = smooth(.0062, .0045, np.abs(ph) * .026 * .8 + np.abs(w)); dot = smooth(.0032, .0018, np.hypot((np.abs(ph) - .5) * .026, w)); c = tintv([.80, .50, .20], np.clip(k, 0, 1)); c = tintv([.35, .45, .50], dot)
    if p.zone in ('leather', 'boots', 'cuff', 'sole') and n != 'pack':
        wear = smooth(.25, .8, fbm(s * 22, 3)); c = tintv([1.28, 1.20, 1.10], wear * .35); c = tintv([.80, .74, .74], smooth(.1, .7, -fbm(s * 9 + 4, 2)) * .5)
    if n == 'bracer':
        t, a, _ = frame(p, q); tv = frame(p, p.V)[0]; e = np.minimum(t - tv.min(), tv.max() - t) * .28; st = smooth(.0022, .0012, np.abs(e - .013)) * (np.sin(a * 46) > -.2); c = tintv([1.5, 1.35, 1.05], st)
    if n == 'cuff': t, a, _ = frame(p, q); tv = frame(p, p.V)[0]; e = (tv.max() - t) * .42; c = tintv([.55, .45, .42], smooth(.0024, .0012, np.abs(e - .014)) * (np.sin(a * 40) > -.2))
    if n in ('foot', 'shaft'): c = tintv([.68, .62, .60], smooth(.10, .015, s[:, 1]) * .7); c = tintv([1.2, 1.15, 1.1], smooth(.10, .2, s[:, 2]) * smooth(.05, .1, s[:, 1]) * .6)
    if n == 'roll': r = np.abs(s[:, 0]); c = tintv([.78, .80, 1.05], ((np.abs(r - .065) < .010) | (np.abs(r - .145) < .010)) * .8); c = tintv([1.25, 1.2, 1.], (np.abs(r - .165) < .004) * 1.)
    if n == 'tube': t, a, _ = frame(p, q); c = tintv([.90, .82, .66], np.full(len(q), .8)); c = tintv([.55, .36, .30], smooth(.25, .15, np.abs(np.sin(a * 2 + t * 9))) * .5)
    if p.zone == 'skin': c = c * [1.10, .99, .92]
    if n in ('hair', 'brow'):
        top = at['Head'][1] + .30 * U * HEADK; f = smooth(top - .30 * U, top, q[:, 1]); cr = unit(q - at['Head'] - np.array([0, .13, -.01]) * U * HEADK); az = np.arctan2(cr[:, 0], cr[:, 2])
        st = noise(np.stack([np.sin(az) * 24, cr[:, 1] * 2, np.cos(az) * 24], 1)); c = tintv([1.30, 1.18, .98], smooth(.1, .75, st) * .55); c = tintv([.66, .60, .70], smooth(.1, .8, -st) * .55)
        st = st * smooth(.97, .75, cr[:, 1]); halo = np.exp(-((cr[:, 1] - .62 - .06 * st) / .07) ** 2); c = tintv([1.36, 1.32, 1.25], halo * .75) if n == 'hair' else tintv([.6, .55, .6], np.ones(len(q)) * .6); c = tintv([.82, .76, .84], (1 - f) * .5)
    if n == 'face':
        u_ = span / .09 if not CHILD else span / .125; cz = lambda e, dx, dy, r: np.exp(-(((q[:, 0] - e[0] - dx * np.sign(e[0]) * u_ * .1) ** 2 + (q[:, 1] - e[1] - dy * u_ * .1) ** 2) / (r * u_ * .1) ** 2)) * smooth(0, .03, q[:, 2])
        for e in eye.values(): c = tintv([1.06, .74, .68], cz(e, .10, -.27, .17) * .8); c = tintv([.90, .70, .68], cz(e, 0, .11, .22) * .35)
        cx = (eye['Left'] + eye['Right']) / 2; c = tintv([1.05, .76, .70], cz(cx * [1, 1, 1] + [1e-6, 0, 0], 0, -.24, .085) * .75); c = tintv([1.03, .82, .78], cz(cx + [1e-6, 0, 0], 0, -.72, .15) * .5)
        ear = smooth(.085, .15, np.abs(s[:, 0]) / HEADK * (.85 if CHILD else 1)); c = tintv([1.06, .74, .68], ear * .75)
        rng2 = np.random.default_rng(5)
        for e in eye.values():                                       # pecas
            for _ in range(7): a, b = rng2.normal(.04, .11), rng2.normal(-.25, .045); c = tintv([.82, .60, .50], cz(e, a, b, rng2.uniform(.012, .019)) * .7)
    if n == 'hand': t, a, h_ = frame(p, q); c = tintv([1.05, .76, .70], smooth(1.32, 1.62, t) * .55); c = tintv([1.05, .8, .75], smooth(.3, .9, noise(s * 30)) * .2)
    if p.zone == 'iris': e = eye[p.side]; y = (q[:, 1] - e[1]) / span; c = tintv([.35, .38, .55], smooth(.0, .17, y) * .9); c = tintv([1.45, 1.45, 1.3], smooth(-.02, -.16, y) * .9)
    if p.zone == 'eyeWhite': e = eye[p.side]; y = (q[:, 1] - e[1]) / span; c = tintv([.62, .66, .80], smooth(.04, .17, y) * .8)
    rgb[m] = c
GAINC = 1.35                                                         # el material multiplica por esto: así la pintura también puede aclarar
lin = np.clip(rgb / GAINC, 0, 1); srgb = np.where(lin <= .0031308, lin * 12.92, 1.055 * lin ** (1 / 2.4) - .055)
def image(val, fill, name):
    I = np.zeros((S, S, 3)); I[...] = fill; I[on] = val; ii = distance_transform_edt(~on, return_distances=False, return_indices=True); I = I[ii[0], ii[1]]; Image.fromarray((np.clip(I, 0, 1) * 255 + .5).astype(np.uint8)).save(f'{DIR}/{name}.png')
tag = f'{AGE}.{LOOK}'; image(srgb, .8, f'{tag}.color'); image(nt * [.5, .5, .5] + .5, [.5, .5, 1], f'{tag}.normal')

# ---------- salida ----------
top = np.argsort(-WW, 1)[:, :4]; tw = np.take_along_axis(WW, top, 1); tw[tw < .004] = 0; tw /= tw.sum(1, keepdims=True); top[tw == 0] = 0
ibm = []
for n in names: M = np.eye(4); M[:3, :3] = rot[n] * .01; M[:3, 3] = at[n] if '_end' not in n else [0, TOP, 0]; ibm += np.linalg.inv(M).T.ravel().tolist()
r5 = lambda A, n=5: np.round(A, n).ravel().tolist()
json.dump(dict(names=names, parents=parents, extra=extra, ibm=ibm, tall=round(float(TOP), 4), pos=r5(V), nor=r5(Nn, 4), uv=r5(UV, 6), zone=zn.tolist(), j=top.ravel().tolist(), w=r5(tw, 4), idx=FF.ravel().tolist()), open(f'{DIR}/{tag}.mesh.json', 'w'))
log('listo', len(V), 'vértices', len(FF), 'triángulos', 'alto', round(float(TOP), 3))
