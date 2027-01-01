"""Formas y utilidades para vestir a los aventureros: campos de distancia, cintas sobre el cuerpo, telas y ruido."""
import numpy as np
from skimage.measure import marching_cubes
import fast_simplification

def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t)
def unit(v): return v / np.maximum(np.linalg.norm(v, axis=-1, keepdims=True), 1e-9)
def smin(a, b, k): h = np.maximum(k - np.abs(a - b), 0) / k; return np.minimum(a, b) - h * h * k * .25
def smax(a, b, k): return -smin(-a, -b, k)

# ---------- campos de distancia (p: N×3, metros) ----------
def box(p, c, half, r):
    q = np.abs(p - np.array(c)) - np.array(half) + r
    return np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(1), 0) - r
def capsule(p, a, b, r, r2=None):
    a, b = np.array(a, float), np.array(b, float); d = b - a; t = np.clip(((p - a) @ d) / (d @ d), 0, 1)
    return np.linalg.norm(p - a - t[:, None] * d, axis=1) - (r + ((r if r2 is None else r2) - r) * t)
def cylinder(p, a, b, r, e=.006):
    a, b = np.array(a, float), np.array(b, float); L = np.linalg.norm(b - a); d = (b - a) / L; h = (p - a) @ d
    q = np.stack([np.linalg.norm(p - a - h[:, None] * d, axis=1) - r + e, np.abs(h - L / 2) - L / 2 + e], 1)
    return np.linalg.norm(np.maximum(q, 0), axis=1) + np.minimum(q.max(1), 0) - e
def ring(p, a, d, R, r):
    d = unit(np.array(d, float)); q = p - np.array(a); h = q @ d
    return np.hypot(np.linalg.norm(q - h[:, None] * d, axis=1) - R, h) - r

def mesh(f, lo, hi, cell, tris):
    """Malla f = 0 con normales del propio campo; `tris`: triángulos que se dejan."""
    ax = [np.arange(l, h + cell, cell) for l, h in zip(lo, hi)]; G = np.stack(np.meshgrid(*ax, indexing='ij'), -1)
    V, F, _, _ = marching_cubes(f(G.reshape(-1, 3)).reshape(G.shape[:3]), 0, spacing=(cell,) * 3); V = (V + np.array(lo)).astype(np.float32)
    F = F[:, ::-1]
    if len(F) > tris: V, F = fast_simplification.simplify(V, F.astype(np.int32), target_reduction=1 - tris / len(F))
    e = 1e-3; N = unit(np.stack([f(V + d) - f(V - d) for d in np.eye(3) * e], 1))
    a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    if (np.cross(b - a, c - a) * N[F[:, 0]]).sum() < 0: F = F[:, ::-1]
    return V.astype(float), N, np.ascontiguousarray(F)

def normals(V, F):
    n = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]); N = np.zeros_like(V)
    for k in range(3): np.add.at(N, F[:, k], n)
    return unit(N)

def sheet(grid, thick):
    """Tela con grosor a partir de una rejilla filas×columnas×3 (las filas bajan, las columnas van a la izquierda del personaje)."""
    r, c, _ = grid.shape; V = grid.reshape(-1, 3); q = np.arange(r * c).reshape(r, c)
    a, b, d, e = q[:-1, :-1].ravel(), q[:-1, 1:].ravel(), q[1:, :-1].ravel(), q[1:, 1:].ravel()
    F = np.concatenate([np.stack([a, b, e], 1), np.stack([a, e, d], 1)]); N = normals(V, F)
    if N[:, 2].mean() > 0: F = F[:, ::-1]; N = -N                       # el derecho mira hacia atrás
    n = r * c; rim = np.concatenate([q[0], q[1:, -1], q[-1, ::-1][1:], q[::-1, 0][1:-1]]); nx = np.roll(rim, -1)
    V2 = np.concatenate([V + N * thick / 2, V - N * thick / 2]); S = np.concatenate([np.stack([rim, nx, nx + n], 1), np.stack([rim, nx + n, rim + n], 1)])
    if (np.cross(V2[S[0, 1]] - V2[S[0, 0]], V2[S[0, 2]] - V2[S[0, 0]]) @ (V2[S[0, 0]] - V2.mean(0))) < 0: S = S[:, ::-1]
    return V2, np.concatenate([N, -N]), np.concatenate([F, F[:, ::-1] + n, S])

def ribbon(path, out, width, thick):
    """Cinta plana a lo largo de `path` (N×3), con `out` hacia fuera en cada punto."""
    t = unit(np.gradient(path, axis=0)); out = unit(out - (out * t).sum(1, keepdims=True) * t); s = np.cross(t, out)
    prof = np.array([[-1, -.3], [-.86, .75], [0, 1], [.86, .75], [1, -.3], [0, -.5]]); k = len(prof); V = []; N = []
    for x, y in prof: V.append(path + s * x * width / 2 + out * y * thick); N.append(unit(s * x * .6 + out * (y if abs(x) < 1 else .2)))
    V, N = np.stack(V, 1).reshape(-1, 3), np.stack(N, 1).reshape(-1, 3); F = []
    for i in range(len(path) - 1):
        for j in range(k): a, b = i * k + j, i * k + (j + 1) % k; F += [[a, b, b + k], [a, b + k, a + k]]
    F = np.array(F); c = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
    if (c * (V[F[:, 0]] - np.repeat(path, k, 0)[F[:, 0]])).sum() < 0: F = F[:, ::-1]
    return V, N, F

# ---------- ruido suave 3D ----------
def _hash(i):
    x = (i[:, 0] * 73856093 ^ i[:, 1] * 19349663 ^ i[:, 2] * 83492791) & 0xffffffff
    x = ((x ^ (x >> 15)) * 2246822519) & 0xffffffff; x = ((x ^ (x >> 13)) * 3266489917) & 0xffffffff; return (x ^ (x >> 16)) / 4294967295.
def noise(p):
    i = np.floor(p).astype(np.int64); f = p - i; u = f * f * f * (f * (f * 6 - 15) + 10); r = 0
    for k in range(8):
        o = np.array([k & 1, k >> 1 & 1, k >> 2]); r = r + _hash(i + o) * np.prod(np.where(o, u, 1 - u), 1)
    return r * 2 - 1
def fbm(p, n=3): return sum(noise(p * 2.03 ** k + 7.1 * k) * .5 ** k for k in range(n))
