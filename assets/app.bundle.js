import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
const __m_grid=(()=>{
const GRID_RES = 96;
const HEAD_Z0 = 0.30, HEAD_Z1 = 0.58;
function isFaceLocal(p) { return p.z > 0.48 && p.y > 0.18;}
function isBellyLocal(p) {
if (p.x <= 0.06 || p.z <= -0.82 || p.z >= 0.36 || p.y >= 0.34) return false;
const minY = (p.z > -0.50 && p.z < 0.06) ? -0.43 : -0.25;
return p.y > minY;
}
function zoneOf(local) {
const a = Math.atan2(local.x, local.z);
if (a > -Math.PI / 4 && a <= Math.PI / 4) return 'front';
if (a > Math.PI / 4 && a <= 3 * Math.PI / 4) return 'right';
if (a > 3 * Math.PI / 4 || a <= -3 * Math.PI / 4) return 'back';
return 'left';
}
const ZONE_KEYS = ['front', 'right', 'back', 'left'];
function hash3(x, y, z) {
const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
return n - Math.floor(n);
}
function vnoise(x, y, z) {
const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
const xf = x - xi, yf = y - yi, zf = z - zi;
const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
const l = (a, b, t) => a + (b - a) * t;
return l(
l(l(hash3(xi, yi, zi), hash3(xi + 1, yi, zi), u), l(hash3(xi, yi + 1, zi), hash3(xi + 1, yi + 1, zi), u), v),
l(l(hash3(xi, yi, zi + 1), hash3(xi + 1, yi, zi + 1), u), l(hash3(xi, yi + 1, zi + 1), hash3(xi + 1, yi + 1, zi + 1), u), v),
w);
}
function fbm(x, y, z) {
return 0.55 * vnoise(x, y, z) + 0.3 * vnoise(x * 2.13, y * 2.13, z * 2.13) + 0.15 * vnoise(x * 4.31, y * 4.31, z * 4.31);
}
function smoothstep(a, b, x) {
const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
return t * t * (3 - 2 * t);
}
function byteOf(v) { return v <= 0 ? 0 : v >= 1 ? 255 : (v * 255) | 0; }
class VoxelGrid {
constructor(bounds, res = GRID_RES) {
this.bounds = bounds;
this.res = res;
const n = res * res * res;
this.dataF = new Float32Array(n);
this.dataB = new Uint8Array(n);
this.dirty = false;
const tex = new THREE.Data3DTexture(this.dataB, res, res, res);
tex.format = THREE.RedFormat;
tex.type = THREE.UnsignedByteType;
tex.minFilter = THREE.LinearFilter;
tex.magFilter = THREE.LinearFilter;
tex.wrapS = THREE.ClampToEdgeWrapping;
tex.wrapT = THREE.ClampToEdgeWrapping;
tex.wrapR = THREE.ClampToEdgeWrapping;
tex.unpackAlignment = 1;
tex.needsUpdate = true;
this.texture = tex;
}
sample(px, py, pz) {
const R = this.res, min = this.bounds.min, size = this.bounds.size, g = this.dataF;
let fx = Math.min(Math.max((px - min.x) / size.x * R - 0.5, 0), R - 1.001);
let fy = Math.min(Math.max((py - min.y) / size.y * R - 0.5, 0), R - 1.001);
let fz = Math.min(Math.max((pz - min.z) / size.z * R - 0.5, 0), R - 1.001);
const x0 = Math.floor(fx), y0 = Math.floor(fy), z0 = Math.floor(fz);
const tx = fx - x0, ty = fy - y0, tz = fz - z0;
const c000 = g[x0 + R * (y0 + R * z0)], c100 = g[x0 + 1 + R * (y0 + R * z0)];
const c010 = g[x0 + R * (y0 + 1 + R * z0)], c110 = g[x0 + 1 + R * (y0 + 1 + R * z0)];
const c001 = g[x0 + R * (y0 + R * (z0 + 1))], c101 = g[x0 + 1 + R * (y0 + R * (z0 + 1))];
const c011 = g[x0 + R * (y0 + 1 + R * (z0 + 1))], c111 = g[x0 + 1 + R * (y0 + 1 + R * (z0 + 1))];
const x00 = c000 + (c100 - c000) * tx, x10 = c010 + (c110 - c010) * tx;
const x01 = c001 + (c101 - c001) * tx, x11 = c011 + (c111 - c011) * tx;
const y0v = x00 + (x10 - x00) * ty, y1v = x01 + (x11 - x01) * ty;
return y0v + (y1v - y0v) * tz;
}
modifySphere(center, radius, fn) {
const R = this.res, min = this.bounds.min, size = this.bounds.size;
const r2 = radius * radius;
const x0 = Math.max(0, Math.floor((center.x - radius - min.x) / size.x * R));
const x1 = Math.min(R - 1, Math.ceil((center.x + radius - min.x) / size.x * R));
const y0 = Math.max(0, Math.floor((center.y - radius - min.y) / size.y * R));
const y1 = Math.min(R - 1, Math.ceil((center.y + radius - min.y) / size.y * R));
const z0 = Math.max(0, Math.floor((center.z - radius - min.z) / size.z * R));
const z1 = Math.min(R - 1, Math.ceil((center.z + radius - min.z) / size.z * R));
let touched = false;
for (let iz = z0; iz <= z1; iz++) {
const pz = min.z + (iz + 0.5) / R * size.z;
const dz = pz - center.z;
for (let iy = y0; iy <= y1; iy++) {
const py = min.y + (iy + 0.5) / R * size.y;
const dy = py - center.y;
for (let ix = x0; ix <= x1; ix++) {
const px = min.x + (ix + 0.5) / R * size.x;
const dx = px - center.x;
const d2 = dx * dx + dy * dy + dz * dz;
if (d2 >= r2) continue;
const idx = ix + R * (iy + R * iz);
const before = this.dataF[idx];
const fall = 1 - Math.sqrt(d2) / radius;
const nv = fn(before, fall);
if (nv == null || nv === before) continue;
this.dataF[idx] = nv;
this.dataB[idx] = byteOf(nv);
touched = true;
}
}
}
if (touched) this.dirty = true;
return touched;
}
fill(value) {
this.dataF.fill(value);
this.dataB.fill(byteOf(value));
this.texture.needsUpdate = true;
this.dirty = false;
}
flushTexture() {
this.texture.needsUpdate = true;
this.dirty = false;
}
}
function boundsFromGeometry(geometry) {
geometry.computeBoundingBox();
const bb = geometry.boundingBox;
return {
min: { x: bb.min.x, y: bb.min.y, z: bb.min.z},
size: {
x: Math.max(bb.max.x - bb.min.x, 1e-4),
y: Math.max(bb.max.y - bb.min.y, 1e-4),
z: Math.max(bb.max.z - bb.min.z, 1e-4),
},
};
}
function buildSurfaceMask(geometry, bounds, res = GRID_RES) {
const R = res, min = bounds.min, size = bounds.size;
const mark = new Uint8Array(R * R * R);
const pos = geometry.getAttribute('position');
const index = geometry.getIndex();
const vx = size.x / R, vy = size.y / R, vz = size.z / R;
const minVox = Math.min(vx, vy, vz);
const put = (x, y, z) => {
const ix = Math.min(R - 1, Math.max(0, Math.floor((x - min.x) / vx)));
const iy = Math.min(R - 1, Math.max(0, Math.floor((y - min.y) / vy)));
const iz = Math.min(R - 1, Math.max(0, Math.floor((z - min.z) / vz)));
mark[ix + R * (iy + R * iz)] = 1;
};
const triCount = index ? index.count / 3 : pos.count / 3;
for (let t = 0; t < triCount; t++) {
const a = index ? index.getX(t * 3) : t * 3;
const b = index ? index.getX(t * 3 + 1) : t * 3 + 1;
const c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
const e = Math.max(
Math.hypot(bx - ax, by - ay, bz - az),
Math.hypot(cx - bx, cy - by, cz - bz),
Math.hypot(ax - cx, ay - cy, az - cz));
const n = Math.min(24, Math.max(1, Math.ceil(e / (0.8 * minVox))));
for (let i = 0; i <= n; i++) {
for (let j = 0; j <= n - i; j++) {
const u = i / n, v = j / n, w = 1 - u - v;
put(ax * w + bx * u + cx * v, ay * w + by * u + cy * v, az * w + bz * u + cz * v);
}
}
}
const R2 = R * R;
const tmp = new Uint8Array(mark.length);
for (let iz = 0; iz < R; iz++) {
const zOff = iz * R2;
for (let iy = 0; iy < R; iy++) {
const row = zOff + iy * R;
for (let ix = 0; ix < R; ix++) {
const i = row + ix;
if (mark[i] || (ix > 0 && mark[i - 1]) || (ix < R - 1 && mark[i + 1])) tmp[i] = 1;
}
}
}
mark.fill(0);
for (let iz = 0; iz < R; iz++) {
const zOff = iz * R2;
for (let iy = 0; iy < R; iy++) {
const row = zOff + iy * R;
const hasPrev = iy > 0, hasNext = iy < R - 1;
for (let ix = 0; ix < R; ix++) {
const i = row + ix;
if (tmp[i] || (hasPrev && tmp[i - R]) || (hasNext && tmp[i + R])) mark[i] = 1;
}
}
}
tmp.fill(0);
let activeCount = 0;
for (let iz = 0; iz < R; iz++) {
const zOff = iz * R2;
const hasPrev = iz > 0, hasNext = iz < R - 1;
for (let iy = 0; iy < R; iy++) {
const row = zOff + iy * R;
for (let ix = 0; ix < R; ix++) {
const i = row + ix;
if (mark[i] || (hasPrev && mark[i - R2]) || (hasNext && mark[i + R2])) {
tmp[i] = 1;
activeCount++;
}
}
}
}
const indices = new Int32Array(activeCount);
let ptr = 0;
for (let i = 0; i < tmp.length; i++) if (tmp[i]) indices[ptr++] = i;
return { mask: tmp, indices };
}
const _skA = new THREE.Vector3(), _skB = new THREE.Vector3(), _skC = new THREE.Vector3();
const _bdA = new THREE.Vector3(), _bdB = new THREE.Vector3(), _bdC = new THREE.Vector3();
const _bary = new THREE.Vector3();
function bindLocalFromHit(hit, dogMesh) {
const fallback = hit.object.worldToLocal(hit.point.clone());
if (!hit.face || !dogMesh || !dogMesh.geometry) return fallback;
const posAttr = dogMesh.geometry.getAttribute('position');
if (!posAttr) return fallback;
dogMesh.getVertexPosition(hit.face.a, _skA);
dogMesh.getVertexPosition(hit.face.b, _skB);
dogMesh.getVertexPosition(hit.face.c, _skC);
THREE.Triangle.getBarycoord(fallback, _skA, _skB, _skC, _bary);
if (!isFinite(_bary.x + _bary.y + _bary.z)) return fallback;
_bdA.fromBufferAttribute(posAttr, hit.face.a);
_bdB.fromBufferAttribute(posAttr, hit.face.b);
_bdC.fromBufferAttribute(posAttr, hit.face.c);
return new THREE.Vector3(
_bdA.x * _bary.x + _bdB.x * _bary.y + _bdC.x * _bary.z,
_bdA.y * _bary.x + _bdB.y * _bary.y + _bdC.y * _bary.z,
_bdA.z * _bary.x + _bdB.z * _bary.y + _bdC.z * _bary.z);
}
const _nm3 = new THREE.Matrix3();
function worldDirToLocal(dirWorld, dogMesh) {
_nm3.getNormalMatrix(dogMesh.matrixWorld).invert();
return dirWorld.clone().applyMatrix3(_nm3).normalize();
}

return {GRID_RES,HEAD_Z0,HEAD_Z1,isFaceLocal,isBellyLocal,zoneOf,ZONE_KEYS,hash3,vnoise,fbm,smoothstep,byteOf,VoxelGrid,boundsFromGeometry,buildSurfaceMask,bindLocalFromHit,worldDirToLocal};
})();
const __m_audio=(()=>{
let ctx = null;
let masterGain = null;
let bgmGain = null;
let sfxGain = null;
let delayNode = null;
let noiseBuffer = null;
let muted = false;
let bgmMuted = false;
let sfxMuted = false;
let unlocked = false;
let bgmRunning = false;
let bgmTimer = null;
let nextNoteTime = 0;
let currentStep = 0;
let barCount = 0;
let muteListeners = [];
const REAL_BARK_SPECS = [
{ key: 'b', url: './assets/audio/bark_b.mp3', splitMulti: false, gain: 0.92 },
{ key: 'd', url: './assets/audio/bark_d.mp3', splitMulti: false, gain: 0.92 },
{ key: 'c', url: './assets/audio/bark_c.mp3', splitMulti: true,  gain: 0.96 },
{ key: 'e', url: './assets/audio/bark_e.mp3', splitMulti: false, gain: 0.88 },
];
const REAL_HOWL_SPEC = { key: 'howl', url: './assets/audio/beagle_howl.mp3', gain: 0.98 };
const rawAudioBytes = new Map();
const decodedSamples = new Map();
let prefetchStarted = false;
let decodeTriggered = false;
let anyBarkReadyResolve = null;
let anyBarkReadyPromise = new Promise((resolve) => { anyBarkReadyResolve = resolve; });
let lastBarkKey = '';
let cSliceIdx = 0;
function extractVoiceSlices(buf, splitMulti) {
const sr = buf.sampleRate;
const ch = buf.getChannelData(0);
const win = Math.max(1, Math.floor(sr * 0.015));
const nWin = Math.floor(ch.length / win);
const env = new Float32Array(nWin);
let peak = 0;
for (let w = 0; w < nWin; w++) {
let sum = 0;
const base = w * win;
for (let i = 0; i < win; i++) {
const v = ch[base + i];
sum += v * v;
}
const rms = Math.sqrt(sum / win);
env[w] = rms;
if (rms > peak) peak = rms;
}
if (!splitMulti) {
const thr = peak * 0.04;
let s0 = 0, s1 = nWin - 1;
while (s0 < nWin - 1 && env[s0] < thr) s0++;
while (s1 > s0 && env[s1] < thr) s1--;
const start = Math.max(0, (s0 - 1) * 0.015);
const end = Math.min(buf.duration, (s1 + 3) * 0.015);
return [{ start, dur: Math.max(0.20, end - start) }];
}
const thrOn = peak * 0.14;
const thrOff = peak * 0.05;
const slices = [];
let inBark = false, bStart = 0, quiet = 0;
for (let w = 0; w < nWin; w++) {
if (!inBark && env[w] >= thrOn) {
inBark = true;
bStart = Math.max(0, w - 1);
quiet = 0;
} else if (inBark) {
if (env[w] < thrOff) {
quiet++;
if (quiet >= 5) {
const start = bStart * 0.015;
const end = Math.min(buf.duration, (w - quiet + 2) * 0.015);
const dur = end - start;
if (dur >= 0.12 && dur <= 0.52) slices.push({ start, dur });
inBark = false;
}
} else {
quiet = 0;
}
}
}
if (inBark) {
const start = bStart * 0.015;
const dur = buf.duration - start;
if (dur >= 0.12 && dur <= 0.55) slices.push({ start, dur });
}
return slices.length ? slices : [{ start: 0, dur: Math.min(0.42, buf.duration) }];
}
function prefetchRealAudio() {
if (prefetchStarted) return;
prefetchStarted = true;
const all = [...REAL_BARK_SPECS, REAL_HOWL_SPEC];
for (const spec of all) {
const p = fetch(spec.url)
.then((res) => (res.ok ? res.arrayBuffer() : null))
.catch(() => null);
rawAudioBytes.set(spec.key, p);
}
}
function extractSecondHowlSlice(buf) {
const sr = buf.sampleRate;
const ch = buf.getChannelData(0);
const win = Math.max(1, Math.floor(sr * 0.015));
const nWin = Math.floor(ch.length / win);
const startWin = Math.min(nWin - 1, Math.floor((buf.duration * 0.50) / 0.015));
const env = new Float32Array(nWin);
let peak = 0;
for (let w = startWin; w < nWin; w++) {
let sum = 0;
const base = w * win;
for (let i = 0; i < win; i++) {
const v = ch[base + i];
sum += v * v;
}
const rms = Math.sqrt(sum / win);
env[w] = rms;
if (rms > peak) peak = rms;
}
if (peak < 1e-4) {
const fallbackStart = buf.duration * 0.52;
return [{ start: fallbackStart, dur: Math.max(1.2, buf.duration - fallbackStart - 0.02) }];
}
const thrOn = peak * 0.08;
const thrOff = peak * 0.03;
let s0 = startWin;
while (s0 < nWin - 1 && env[s0] < thrOn) s0++;
let s1 = nWin - 1;
while (s1 > s0 && env[s1] < thrOff) s1--;
const start = Math.max(buf.duration * 0.50, (s0 - 1) * 0.015);
const end = Math.min(buf.duration, (s1 + 4) * 0.015);
return [{ start, dur: Math.max(1.2, end - start) }];
}
function decodeAllRealAudio() {
if (decodeTriggered || !ctx) return;
decodeTriggered = true;
prefetchRealAudio();
const all = [...REAL_BARK_SPECS, REAL_HOWL_SPEC];
for (const spec of all) {
const p = rawAudioBytes.get(spec.key);
if (!p) continue;
p.then((ab) => {
if (!ab || !ctx) return null;
return ctx.decodeAudioData(ab.slice(0));
}).then((buf) => {
if (!buf) return;
const slices = spec.key === 'howl'
? extractSecondHowlSlice(buf)
: extractVoiceSlices(buf, !!spec.splitMulti);
decodedSamples.set(spec.key, { buffer: buf, slices, gain: spec.gain });
if (spec.key !== 'howl' && anyBarkReadyResolve) {
const res = anyBarkReadyResolve;
anyBarkReadyResolve = null;
res(true);
}
}).catch(() => {});
}
}
function ensureContext() {
if (ctx) return ctx;
const AudioCtx = window.AudioContext || window.webkitAudioContext;
if (!AudioCtx) return null;
ctx = new AudioCtx();
masterGain = ctx.createGain();
masterGain.gain.value = muted ? 0 : 0.92;
masterGain.connect(ctx.destination);
delayNode = ctx.createDelay(0.6);
delayNode.delayTime.value = 0.215;
const delayFb = ctx.createGain();
delayFb.gain.value = 0.22;
const delayLP = ctx.createBiquadFilter();
delayLP.type = 'lowpass';
delayLP.frequency.value = 1750;
const delayWet = ctx.createGain();
delayWet.gain.value = 0.26;
delayNode.connect(delayLP);
delayLP.connect(delayFb);
delayFb.connect(delayNode);
delayLP.connect(delayWet);
bgmGain = ctx.createGain();
bgmGain.gain.value = 0.0001;
bgmGain.connect(masterGain);
delayWet.connect(bgmGain);
sfxGain = ctx.createGain();
sfxGain.gain.value = sfxMuted ? 0 : 0.95;
sfxGain.connect(masterGain);
const len = Math.floor(ctx.sampleRate * 1.5);
noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
const data = noiseBuffer.getChannelData(0);
let b0 = 0, b1 = 0, b2 = 0;
for (let i = 0; i < len; i++) {
const white = Math.random() * 2 - 1;
b0 = 0.997 * b0 + white * 0.029;
b1 = 0.985 * b1 + white * 0.032;
b2 = 0.950 * b2 + white * 0.048;
data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.14) * 2.2));
}
return ctx;
}
function ensureDecodedSamples() {
if (ctx) decodeAllRealAudio();
}
let vocalCurve = null;
function getVocalCurve() {
if (vocalCurve) return vocalCurve;
const n = 256;
vocalCurve = new Float32Array(n);
for (let i = 0; i < n; i++) {
const x = (i * 2) / (n - 1) - 1;
vocalCurve[i] = Math.tanh(x * 2.4);
}
return vocalCurve;
}
function unlockAndStart() {
const c = ensureContext();
if (!c) return;
if (c.state === 'suspended') {
c.resume().catch(() => {});
}
unlocked = true;
if (!bgmRunning && !muted && !bgmMuted) {
startBgm();
}
}
function prefetchAudioAssets() {
prefetchRealAudio();
}
let unlockBound = false;
function initAudio() {
if (unlockBound) return;
unlockBound = true;
const onGesture = () => {
unlockAndStart();
ensureDecodedSamples();
if (ctx && ctx.state === 'running') {
window.removeEventListener('pointerdown', onGesture, true);
window.removeEventListener('keydown', onGesture, true);
window.removeEventListener('touchstart', onGesture, true);
}
};
window.addEventListener('pointerdown', onGesture, true);
window.addEventListener('keydown', onGesture, true);
window.addEventListener('touchstart', onGesture, true);
document.addEventListener('visibilitychange', () => {
if (!ctx) return;
if (document.hidden) {
stopToolAudio();
if (ctx.state === 'running') ctx.suspend().catch(() => {});
} else if (!muted && unlocked) {
ctx.resume().catch(() => {});
}
});
const suspendOnLeave = () => {
stopToolAudio();
if (bgmTimer) { clearInterval(bgmTimer); bgmTimer = null; bgmRunning = false; }
if (ctx && ctx.state === 'running') ctx.suspend().catch(() => {});
};
window.addEventListener('pagehide', suspendOnLeave);
window.addEventListener('beforeunload', suspendOnLeave);
}
function isMuted() { return muted || (bgmMuted && sfxMuted); }
function isBgmMuted() { return muted || bgmMuted; }
function isSfxMuted() { return muted || sfxMuted; }
function onMuteChange(fn) {
if (typeof fn === 'function') muteListeners.push(fn);
}
function applyAudioMuteState() {
const c = ensureContext();
if (!c) return;
const now = c.currentTime;
const allOff = muted || (bgmMuted && sfxMuted);
if (masterGain) {
masterGain.gain.cancelScheduledValues(now);
masterGain.gain.setTargetAtTime(allOff ? 0 : 0.92, now, 0.05);
}
if (bgmGain) {
const bTarget = (muted || bgmMuted) ? 0.0001 : 0.32 * (1 - 0.16 * bgmDuckSmooth);
bgmGain.gain.cancelScheduledValues(now);
bgmGain.gain.setTargetAtTime(bTarget, now, 0.06);
}
if (sfxGain) {
sfxGain.gain.cancelScheduledValues(now);
sfxGain.gain.setTargetAtTime((muted || sfxMuted) ? 0 : 0.95, now, 0.04);
}
if (muted || sfxMuted) stopToolAudio();
if (!allOff) {
if (c.state === 'suspended') c.resume().catch(() => {});
unlocked = true;
if (!bgmRunning && !bgmMuted) startBgm();
}
muteListeners.forEach((fn) => { try { fn(isMuted()); } catch (e) {} });
}
function setMuted(nextMuted) {
muted = !!nextMuted;
bgmMuted = muted;
sfxMuted = muted;
applyAudioMuteState();
}
function toggleMute() {
setMuted(!isMuted());
return isMuted();
}
function toggleBgmMute() {
if (muted) { muted = false; sfxMuted = true; bgmMuted = false; }
else bgmMuted = !bgmMuted;
applyAudioMuteState();
return isBgmMuted();
}
function toggleSfxMute() {
if (muted) { muted = false; bgmMuted = true; sfxMuted = false; }
else sfxMuted = !sfxMuted;
applyAudioMuteState();
return isSfxMuted();
}
function triggerSingleBark(startTime, pitchMul = 1.0, vol = 0.62) {
if (!ctx || !sfxGain) return;
const t0 = Math.max(ctx.currentTime + 0.005, startTime);
const dur = 0.175 + Math.random() * 0.025;
const jit = pitchMul * (0.95 + Math.random() * 0.10);
const oscMain = ctx.createOscillator();
const oscSub = ctx.createOscillator();
const oscBody = ctx.createOscillator();
oscMain.type = 'sawtooth';
oscSub.type = 'triangle';
oscBody.type = 'sine';
const fStart = 255 * jit;
const fPeak = 445 * jit;
const fEnd = 205 * jit;
oscMain.frequency.setValueAtTime(fStart, t0);
oscMain.frequency.exponentialRampToValueAtTime(fPeak, t0 + 0.036);
oscMain.frequency.exponentialRampToValueAtTime(fPeak * 0.84, t0 + 0.085);
oscMain.frequency.exponentialRampToValueAtTime(fEnd, t0 + dur);
oscSub.frequency.setValueAtTime(fStart * 1.012, t0);
oscSub.frequency.exponentialRampToValueAtTime(fPeak * 1.015, t0 + 0.036);
oscSub.frequency.exponentialRampToValueAtTime(fEnd * 1.008, t0 + dur);
oscBody.frequency.setValueAtTime(fStart * 0.5, t0);
oscBody.frequency.exponentialRampToValueAtTime(fPeak * 0.5, t0 + 0.04);
oscBody.frequency.exponentialRampToValueAtTime(fEnd * 0.48, t0 + dur);
const srcMix = ctx.createGain();
srcMix.gain.value = 0.7;
const subG = ctx.createGain(); subG.gain.value = 0.55;
const bodyG = ctx.createGain(); bodyG.gain.value = 0.42;
const shaper = ctx.createWaveShaper();
shaper.curve = getVocalCurve();
oscMain.connect(srcMix);
oscSub.connect(subG); subG.connect(srcMix);
oscBody.connect(bodyG); bodyG.connect(srcMix);
srcMix.connect(shaper);
const f1 = ctx.createBiquadFilter();
f1.type = 'bandpass';
f1.Q.value = 3.0;
f1.frequency.setValueAtTime(520 * jit, t0);
f1.frequency.exponentialRampToValueAtTime(840 * jit, t0 + 0.042);
f1.frequency.exponentialRampToValueAtTime(460 * jit, t0 + dur);
const f2 = ctx.createBiquadFilter();
f2.type = 'bandpass';
f2.Q.value = 3.8;
f2.frequency.setValueAtTime(1180 * jit, t0);
f2.frequency.exponentialRampToValueAtTime(1720 * jit, t0 + 0.045);
f2.frequency.exponentialRampToValueAtTime(940 * jit, t0 + dur);
const f3 = ctx.createBiquadFilter();
f3.type = 'bandpass';
f3.Q.value = 4.2;
f3.frequency.setValueAtTime(2450 * jit, t0);
f3.frequency.exponentialRampToValueAtTime(1950 * jit, t0 + dur);
const f1G = ctx.createGain(); f1G.gain.value = 1.45;
const f2G = ctx.createGain(); f2G.gain.value = 0.95;
const f3G = ctx.createGain(); f3G.gain.value = 0.34;
shaper.connect(f1); f1.connect(f1G);
shaper.connect(f2); f2.connect(f2G);
shaper.connect(f3); f3.connect(f3G);
const env = ctx.createGain();
env.gain.setValueAtTime(0.0001, t0);
env.gain.linearRampToValueAtTime(vol, t0 + 0.018);
env.gain.exponentialRampToValueAtTime(vol * 0.72, t0 + 0.075);
env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur + 0.025);
f1G.connect(env);
f2G.connect(env);
f3G.connect(env);
env.connect(sfxGain);
if (noiseBuffer) {
const nSrc = ctx.createBufferSource();
nSrc.buffer = noiseBuffer;
const nFlt = ctx.createBiquadFilter();
nFlt.type = 'bandpass';
nFlt.frequency.setValueAtTime(980 * jit, t0);
nFlt.frequency.exponentialRampToValueAtTime(1450 * jit, t0 + 0.055);
nFlt.Q.value = 1.8;
const nEnv = ctx.createGain();
nEnv.gain.setValueAtTime(0.0001, t0);
nEnv.gain.linearRampToValueAtTime(vol * 0.34, t0 + 0.012);
nEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.078);
nSrc.connect(nFlt);
nFlt.connect(nEnv);
nEnv.connect(sfxGain);
nSrc.start(t0, Math.random() * 0.6, 0.10);
}
oscMain.start(t0);
oscSub.start(t0);
oscBody.start(t0);
const stopAt = t0 + dur + 0.04;
oscMain.stop(stopAt);
oscSub.stop(stopAt);
oscBody.stop(stopAt);
}
function playRealBarkBuffer(startTime, pitchBias = 1.0, volScale = 1.0) {
if (!ctx || !sfxGain) return false;
const ready = [];
for (const spec of REAL_BARK_SPECS) {
if (decodedSamples.has(spec.key)) ready.push(spec.key);
}
if (!ready.length) return false;
let pool = ready.length > 1 ? ready.filter((k) => k !== lastBarkKey) : ready;
const pickedKey = pool[Math.floor(Math.random() * pool.length)];
lastBarkKey = pickedKey;
const entry = decodedSamples.get(pickedKey);
const slices = entry.slices;
const sl = pickedKey === 'c'
? slices[(cSliceIdx++) % slices.length]
: slices[0];
const t0 = Math.max(ctx.currentTime + 0.008, startTime);
const rate = pitchBias * (0.97 + Math.random() * 0.07);
const playDur = sl.dur / rate;
const src = ctx.createBufferSource();
src.buffer = entry.buffer;
src.playbackRate.value = rate;
const g = ctx.createGain();
const peakGain = entry.gain * volScale;
g.gain.setValueAtTime(0.0001, t0);
g.gain.linearRampToValueAtTime(peakGain, t0 + 0.006);
g.gain.setValueAtTime(peakGain, t0 + Math.max(0.012, playDur - 0.026));
g.gain.exponentialRampToValueAtTime(0.0001, t0 + playDur + 0.006);
src.connect(g);
g.connect(sfxGain);
src.start(t0, sl.start, sl.dur + 0.01);
return true;
}
function hasAnyRealBark() {
for (const spec of REAL_BARK_SPECS) {
if (decodedSamples.has(spec.key)) return true;
}
return false;
}
function scheduleRealBarks(c, count) {
if (!c || muted || sfxMuted) return;
const n = Math.max(1, Math.min(3, count | 0));
const base = c.currentTime + 0.015;
for (let i = 0; i < n; i++) {
const pitch = i === 0 ? 1.0 : 1.05 + i * 0.025;
const volScale = i === 0 ? 0.92 : 0.84;
playRealBarkBuffer(base + i * 0.34, pitch, volScale);
}
}
function playBark(count = 1) {
if (muted || sfxMuted) return;
const c = ensureContext();
if (!c) return;
ensureDecodedSamples();
if (c.state === 'suspended') {
c.resume().catch(() => {});
}
if (hasAnyRealBark()) {
scheduleRealBarks(c, count);
return;
}
const firedAt = performance.now();
anyBarkReadyPromise.then(() => {
if (performance.now() - firedAt > 1200) return;
if (!ctx || muted || sfxMuted || !hasAnyRealBark()) return;
if (ctx.state === 'suspended') ctx.resume().catch(() => {});
scheduleRealBarks(ctx, count);
});
}
function playHowlBufferNow(entry) {
if (!ctx || !sfxGain || muted || sfxMuted) return;
const sl = entry.slices[0];
const t0 = ctx.currentTime + 0.02;
const rate = 0.99 + Math.random() * 0.04;
const playDur = sl.dur / rate;
const src = ctx.createBufferSource();
src.buffer = entry.buffer;
src.playbackRate.value = rate;
const g = ctx.createGain();
const peak = entry.gain;
g.gain.setValueAtTime(0.0001, t0);
g.gain.linearRampToValueAtTime(peak, t0 + 0.045);
g.gain.setValueAtTime(peak, t0 + Math.max(0.10, playDur - 0.14));
g.gain.exponentialRampToValueAtTime(0.0001, t0 + playDur + 0.02);
src.connect(g);
g.connect(sfxGain);
if (delayNode) {
const send = ctx.createGain();
send.gain.value = 0.14;
g.connect(send);
send.connect(delayNode);
}
src.start(t0, sl.start, sl.dur + 0.02);
}
function playHowl() {
if (muted || sfxMuted) return;
const c = ensureContext();
if (!c) return;
ensureDecodedSamples();
if (c.state === 'suspended') {
c.resume().catch(() => {});
}
const ready = decodedSamples.get('howl');
if (ready) {
playHowlBufferNow(ready);
return;
}
const p = rawAudioBytes.get('howl');
if (p) {
p.then((ab) => (ab && ctx ? ctx.decodeAudioData(ab.slice(0)) : null))
.then((buf) => {
if (!buf) return;
const entry = {
buffer: buf,
slices: extractSecondHowlSlice(buf),
gain: REAL_HOWL_SPEC.gain,
};
decodedSamples.set('howl', entry);
playHowlBufferNow(entry);
})
.catch(() => playBark(2));
} else {
playBark(2);
}
}
let toolRig = null;
let waterDropCd = 0;
let dryerSpin = 0;
let towelVelSmooth = 0;
let bgmDuckSmooth = 0;
function createSeamlessNoiseBuffer(c, kind = 'pink', sec = 4.0) {
const sr = c.sampleRate;
const len = Math.floor(sr * sec);
const xfade = Math.floor(sr * 0.16);
const raw = new Float32Array(len + xfade);
let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0;
for (let i = 0; i < raw.length; i++) {
const w = Math.random() * 2 - 1;
if (kind === 'pink') {
b0 = 0.99886 * b0 + w * 0.0555179;
b1 = 0.99332 * b1 + w * 0.0750759;
b2 = 0.96900 * b2 + w * 0.1538520;
b3 = 0.86650 * b3 + w * 0.3104856;
b4 = 0.55000 * b4 + w * 0.5329522;
b5 = -0.7616 * b5 - w * 0.0168980;
raw[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + b3 + b4 + b5 + w * 0.5362) * 0.13));
} else {
b0 = 0.32 * b0 + 0.68 * w;
raw[i] = b0 * 0.85;
}
}
const buf = c.createBuffer(1, len, sr);
const out = buf.getChannelData(0);
for (let i = 0; i < len; i++) {
if (i < xfade) {
const t = i / xfade;
const gA = Math.sin(t * Math.PI * 0.5);
const gB = Math.cos(t * Math.PI * 0.5);
out[i] = raw[i] * gA + raw[len + i] * gB;
} else {
out[i] = raw[i];
}
}
return buf;
}
function ensureToolRig() {
if (toolRig || !ctx || !sfxGain) return toolRig;
const c = ctx;
const pinkBuf = createSeamlessNoiseBuffer(c, 'pink', 4.0);
const softBuf = createSeamlessNoiseBuffer(c, 'soft', 4.0);
const makeLoop = (buf) => {
const s = c.createBufferSource();
s.buffer = buf;
s.loop = true;
s.start(c.currentTime + 0.01, Math.random() * 2.5);
return s;
};
const waterBus = c.createGain();
waterBus.gain.value = 0;
waterBus.connect(sfxGain);
const wBodySrc = makeLoop(pinkBuf);
const wBodyBP = c.createBiquadFilter();
wBodyBP.type = 'bandpass';
wBodyBP.frequency.value = 650;
wBodyBP.Q.value = 0.85;
const wBodyG = c.createGain();
wBodyG.gain.value = 0.78;
wBodySrc.connect(wBodyBP); wBodyBP.connect(wBodyG); wBodyG.connect(waterBus);
const wLfo = c.createOscillator();
wLfo.type = 'sine';
wLfo.frequency.value = 3.1;
const wLfoG = c.createGain();
wLfoG.gain.value = 115;
wLfo.connect(wLfoG); wLfoG.connect(wBodyBP.frequency);
wLfo.start();
const wSpraySrc = makeLoop(softBuf);
const wSprayBP = c.createBiquadFilter();
wSprayBP.type = 'bandpass';
wSprayBP.frequency.value = 2350;
wSprayBP.Q.value = 1.15;
const wSprayG = c.createGain();
wSprayG.gain.value = 0.24;
wSpraySrc.connect(wSprayBP); wSprayBP.connect(wSprayG); wSprayG.connect(waterBus);
const towelBus = c.createGain();
towelBus.gain.value = 0;
towelBus.connect(sfxGain);
const tSrc1 = makeLoop(pinkBuf);
const tHP = c.createBiquadFilter();
tHP.type = 'highpass';
tHP.frequency.value = 340;
const tMidBP = c.createBiquadFilter();
tMidBP.type = 'bandpass';
tMidBP.frequency.value = 880;
tMidBP.Q.value = 1.25;
const tMidG = c.createGain();
tMidG.gain.value = 0.85;
tSrc1.connect(tHP); tHP.connect(tMidBP); tMidBP.connect(tMidG); tMidG.connect(towelBus);
const tSrc2 = makeLoop(softBuf);
const tHiBP = c.createBiquadFilter();
tHiBP.type = 'bandpass';
tHiBP.frequency.value = 2250;
tHiBP.Q.value = 1.55;
const tHiG = c.createGain();
tHiG.gain.value = 0.34;
tSrc2.connect(tHiBP); tHiBP.connect(tHiG); tHiG.connect(towelBus);
const dryerBus = c.createGain();
dryerBus.gain.value = 0;
dryerBus.connect(sfxGain);
const dAirSrc = makeLoop(pinkBuf);
const dAirLP = c.createBiquadFilter();
dAirLP.type = 'lowpass';
dAirLP.frequency.value = 1280;
dAirLP.Q.value = 0.72;
const dAirG = c.createGain();
dAirG.gain.value = 0.72;
dAirSrc.connect(dAirLP); dAirLP.connect(dAirG); dAirG.connect(dryerBus);
const dNozzleBP = c.createBiquadFilter();
dNozzleBP.type = 'bandpass';
dNozzleBP.frequency.value = 560;
dNozzleBP.Q.value = 1.35;
const dNozzleG = c.createGain();
dNozzleG.gain.value = 0.32;
dAirSrc.connect(dNozzleBP); dNozzleBP.connect(dNozzleG); dNozzleG.connect(dryerBus);
const dMotor1 = c.createOscillator();
dMotor1.type = 'triangle';
dMotor1.frequency.value = 148;
const dMotor2 = c.createOscillator();
dMotor2.type = 'sine';
dMotor2.frequency.value = 296;
const dMotorLP = c.createBiquadFilter();
dMotorLP.type = 'lowpass';
dMotorLP.frequency.value = 430;
const dMotor1G = c.createGain(); dMotor1G.gain.value = 0.085;
const dMotor2G = c.createGain(); dMotor2G.gain.value = 0.042;
dMotor1.connect(dMotor1G); dMotor1G.connect(dMotorLP);
dMotor2.connect(dMotor2G); dMotor2G.connect(dMotorLP);
dMotorLP.connect(dryerBus);
dMotor1.start();
dMotor2.start();
toolRig = {
waterBus, wSprayBP, wSprayG,
towelBus, tMidBP, tHiBP,
dryerBus, dAirLP, dNozzleBP, dMotor1, dMotor2,
};
return toolRig;
}
function spawnWaterDroplet(now, intensity) {
if (!ctx || !sfxGain || muted) return;
const f0 = 640 + Math.random() * 520;
const osc = ctx.createOscillator();
osc.type = 'sine';
osc.frequency.setValueAtTime(f0, now);
osc.frequency.exponentialRampToValueAtTime(f0 * (1.35 + Math.random() * 0.25), now + 0.032);
const g = ctx.createGain();
const peak = (0.022 + Math.random() * 0.018) * intensity;
g.gain.setValueAtTime(0.0001, now);
g.gain.linearRampToValueAtTime(peak, now + 0.005);
g.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);
osc.connect(g);
g.connect(sfxGain);
osc.start(now);
osc.stop(now + 0.045);
}
function updateToolAudio({ active = false, step = 1, speed = 0, dt = 0.016 } = {}) {
const safeDt = Math.min(Math.max(dt, 0.001), 0.05);
const canPlay = !muted && !sfxMuted && active && ctx && ctx.state === 'running';
if (!toolRig) {
if (!canPlay) return;
ensureToolRig();
if (!toolRig) return;
}
const now = ctx.currentTime;
const sp = Math.max(0, Math.min(1, speed));
const wantWater = canPlay && step === 1;
const waterTarget = wantWater ? (0.24 + 0.09 * sp) : 0;
toolRig.waterBus.gain.setTargetAtTime(waterTarget, now, wantWater ? 0.045 : 0.095);
if (wantWater) {
toolRig.wSprayBP.frequency.setTargetAtTime(2250 + 820 * sp, now, 0.08);
toolRig.wSprayG.gain.setTargetAtTime(0.22 + 0.14 * sp, now, 0.08);
waterDropCd -= safeDt;
if (waterDropCd <= 0) {
spawnWaterDroplet(now + 0.004, 0.75 + 0.55 * sp);
waterDropCd = (0.065 + Math.random() * 0.085) / (1 + 0.45 * sp);
}
} else {
waterDropCd = 0.02;
}
const wantTowel = canPlay && step === 2;
const targetVel = wantTowel ? Math.pow(sp, 0.72) : 0;
const velTau = targetVel > towelVelSmooth ? 0.045 : 0.075;
towelVelSmooth += (targetVel - towelVelSmooth) * (1 - Math.exp(-safeDt / velTau));
if (towelVelSmooth < 0.004 && targetVel === 0) towelVelSmooth = 0;
const towelTarget = wantTowel ? (0.38 * towelVelSmooth) : 0;
toolRig.towelBus.gain.setTargetAtTime(towelTarget, now, wantTowel ? 0.032 : 0.06);
if (wantTowel && towelVelSmooth > 0.01) {
toolRig.tMidBP.frequency.setTargetAtTime(780 + 460 * towelVelSmooth, now, 0.05);
toolRig.tHiBP.frequency.setTargetAtTime(2050 + 850 * towelVelSmooth, now, 0.05);
}
const wantDryer = canPlay && step === 3;
const spinRate = wantDryer ? 6.5 : 4.2;
dryerSpin += ((wantDryer ? 1 : 0) - dryerSpin) * (1 - Math.exp(-safeDt * spinRate));
if (dryerSpin < 0.004 && !wantDryer) dryerSpin = 0;
const dryerGain = dryerSpin > 0.004 ? ((0.24 + 0.06 * sp) * Math.pow(dryerSpin, 0.85)) : 0;
toolRig.dryerBus.gain.setTargetAtTime(dryerGain, now, wantDryer ? 0.055 : 0.09);
if (dryerSpin > 0.004) {
const pitchFactor = 0.64 + 0.36 * dryerSpin;
toolRig.dMotor1.frequency.setTargetAtTime(148 * pitchFactor, now, 0.04);
toolRig.dMotor2.frequency.setTargetAtTime(296 * pitchFactor, now, 0.04);
toolRig.dAirLP.frequency.setTargetAtTime((820 + 460 * dryerSpin) + 340 * sp, now, 0.06);
toolRig.dNozzleBP.frequency.setTargetAtTime(440 + 150 * dryerSpin + 90 * sp, now, 0.06);
}
if (bgmRunning && bgmGain && !muted && !bgmMuted) {
const anyTool = wantWater || (wantTowel && towelVelSmooth > 0.08) || dryerSpin > 0.08;
const targetDuck = anyTool ? 1 : 0;
bgmDuckSmooth += (targetDuck - bgmDuckSmooth) * (1 - Math.exp(-safeDt * 4.5));
const targetBgm = 0.32 * (1 - 0.16 * bgmDuckSmooth);
bgmGain.gain.setTargetAtTime(targetBgm, now, 0.12);
}
}
function stopToolAudio() {
dryerSpin = 0;
towelVelSmooth = 0;
bgmDuckSmooth = 0;
if (!toolRig || !ctx) return;
const now = ctx.currentTime;
toolRig.waterBus.gain.setTargetAtTime(0, now, 0.05);
toolRig.towelBus.gain.setTargetAtTime(0, now, 0.04);
toolRig.dryerBus.gain.setTargetAtTime(0, now, 0.06);
if (bgmRunning && bgmGain && !muted && !bgmMuted) {
bgmGain.gain.setTargetAtTime(0.32, now, 0.15);
}
}
function playStepSwitch(step = 1) {
if (muted || sfxMuted) return;
const c = ensureContext();
if (!c) return;
if (c.state === 'suspended') c.resume().catch(() => {});
const t0 = c.currentTime + 0.005;
const freqs = { 1: 698.46, 2: 880.0, 3: 1046.5 };
const f = freqs[step] || 783.99;
const osc = c.createOscillator();
osc.type = 'sine';
osc.frequency.setValueAtTime(f * 0.88, t0);
osc.frequency.exponentialRampToValueAtTime(f, t0 + 0.035);
const g = c.createGain();
g.gain.setValueAtTime(0.0001, t0);
g.gain.linearRampToValueAtTime(0.14, t0 + 0.012);
g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
osc.connect(g);
g.connect(sfxGain);
osc.start(t0);
osc.stop(t0 + 0.18);
}
function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }
const CHORDS = [
{ bass: 41, notes: [53, 57, 60, 64] },
{ bass: 38, notes: [50, 57, 60, 65] },
{ bass: 46, notes: [53, 58, 62, 65] },
{ bass: 48, notes: [55, 60, 62, 64] },
{ bass: 45, notes: [52, 57, 60, 64] },
{ bass: 38, notes: [50, 57, 60, 65] },
{ bass: 43, notes: [55, 58, 62, 65] },
{ bass: 48, notes: [55, 58, 62, 64] },
];
const MELODY_A = [
72, 0, 74, 72, 69, 0, 65, 0,
69, 0, 72, 69, 65, 0, 0,  0,
70, 0, 72, 74, 72, 0, 69, 0,
67, 0, 69, 72, 0,  0, 67, 0,
72, 0, 76, 74, 72, 0, 69, 0,
74, 0, 72, 69, 65, 0, 67, 0,
69, 0, 70, 69, 67, 0, 65, 0,
67, 0, 0,  69, 67, 0, 0,  0,
];
const MELODY_B = [
77, 0, 76, 74, 72, 0, 69, 0,
72, 0, 74, 72, 69, 0, 0,  0,
74, 0, 72, 70, 69, 0, 65, 0,
67, 0, 72, 70, 67, 0, 0,  0,
76, 0, 74, 72, 69, 0, 72, 0,
74, 0, 77, 74, 72, 0, 0,  0,
70, 0, 69, 67, 65, 0, 69, 0,
67, 0, 69, 72, 0,  0, 0,  0,
];
function playPluck(time, freq, vol, dur = 0.65, bright = 1850, sendDelay = true) {
if (!ctx || !bgmGain) return;
const osc1 = ctx.createOscillator();
const osc2 = ctx.createOscillator();
osc1.type = 'triangle';
osc2.type = 'sine';
osc1.frequency.setValueAtTime(freq, time);
osc2.frequency.setValueAtTime(freq * 2, time);
const g2 = ctx.createGain();
g2.gain.value = 0.16;
const flt = ctx.createBiquadFilter();
flt.type = 'lowpass';
flt.frequency.setValueAtTime(bright, time);
flt.frequency.exponentialRampToValueAtTime(Math.max(420, bright * 0.42), time + dur);
const env = ctx.createGain();
env.gain.setValueAtTime(0.0001, time);
env.gain.linearRampToValueAtTime(vol, time + 0.012);
env.gain.exponentialRampToValueAtTime(vol * 0.36, time + dur * 0.4);
env.gain.exponentialRampToValueAtTime(0.0001, time + dur);
osc1.connect(flt);
osc2.connect(g2); g2.connect(flt);
flt.connect(env);
env.connect(bgmGain);
if (sendDelay && delayNode) env.connect(delayNode);
osc1.start(time); osc2.start(time);
osc1.stop(time + dur + 0.03); osc2.stop(time + dur + 0.03);
}
function playKalimba(time, freq, vol) {
if (!ctx || !bgmGain) return;
const osc = ctx.createOscillator();
const over = ctx.createOscillator();
osc.type = 'sine';
over.type = 'triangle';
osc.frequency.setValueAtTime(freq, time);
over.frequency.setValueAtTime(freq * 2.0, time);
const overEnv = ctx.createGain();
overEnv.gain.setValueAtTime(vol * 0.24, time);
overEnv.gain.exponentialRampToValueAtTime(0.0001, time + 0.09);
const env = ctx.createGain();
env.gain.setValueAtTime(0.0001, time);
env.gain.linearRampToValueAtTime(vol, time + 0.009);
env.gain.exponentialRampToValueAtTime(0.0001, time + 0.56);
osc.connect(env);
over.connect(overEnv); overEnv.connect(bgmGain);
env.connect(bgmGain);
if (delayNode) env.connect(delayNode);
osc.start(time); over.start(time);
osc.stop(time + 0.60); over.stop(time + 0.12);
}
function playBass(time, freq, vol, dur = 0.72) {
if (!ctx || !bgmGain) return;
const osc = ctx.createOscillator();
osc.type = 'sine';
osc.frequency.setValueAtTime(freq, time);
const lp = ctx.createBiquadFilter();
lp.type = 'lowpass';
lp.frequency.value = 340;
const env = ctx.createGain();
env.gain.setValueAtTime(0.0001, time);
env.gain.linearRampToValueAtTime(vol, time + 0.025);
env.gain.exponentialRampToValueAtTime(0.0001, time + dur);
osc.connect(lp); lp.connect(env); env.connect(bgmGain);
osc.start(time); osc.stop(time + dur + 0.04);
}
function playSoftBrush(time, vol = 0.012) {
if (!ctx || !bgmGain || !noiseBuffer) return;
const src = ctx.createBufferSource();
src.buffer = noiseBuffer;
const hp = ctx.createBiquadFilter();
hp.type = 'highpass';
hp.frequency.value = 4600;
const env = ctx.createGain();
env.gain.setValueAtTime(0.0001, time);
env.gain.linearRampToValueAtTime(vol, time + 0.008);
env.gain.exponentialRampToValueAtTime(0.0001, time + 0.055);
src.connect(hp); hp.connect(env); env.connect(bgmGain);
src.start(time, Math.random() * 0.5, 0.07);
}
function playDistantBird(time) {
if (!ctx || !bgmGain) return;
const base = 2450 + Math.random() * 450;
for (let k = 0; k < 2; k++) {
const t = time + k * 0.14;
const osc = ctx.createOscillator();
osc.type = 'sine';
osc.frequency.setValueAtTime(base, t);
osc.frequency.exponentialRampToValueAtTime(base * (1.26 + k * 0.06), t + 0.055);
osc.frequency.exponentialRampToValueAtTime(base * 0.96, t + 0.11);
const g = ctx.createGain();
g.gain.setValueAtTime(0.0001, t);
g.gain.linearRampToValueAtTime(0.016, t + 0.018);
g.gain.exponentialRampToValueAtTime(0.0001, t + 0.115);
osc.connect(g); g.connect(bgmGain);
if (delayNode) g.connect(delayNode);
osc.start(t); osc.stop(t + 0.13);
}
}
function scheduleBgmStep(stepIdx, time) {
const bar = (stepIdx >> 3) % CHORDS.length;
const sub = stepIdx & 7;
const chord = CHORDS[bar];
if (sub === 0) {
playBass(time, midiToFreq(chord.bass), 0.19, 0.85);
} else if (sub === 5) {
playBass(time, midiToFreq(chord.bass + 7), 0.11, 0.45);
}
if (sub === 0) {
chord.notes.forEach((m, idx) => {
playPluck(time + idx * 0.028, midiToFreq(m), 0.055, 0.95, 1650, false);
});
} else if (sub === 3) {
playPluck(time, midiToFreq(chord.notes[1]), 0.048, 0.55, 1750, true);
playPluck(time + 0.02, midiToFreq(chord.notes[3]), 0.044, 0.55, 1850, true);
} else if (sub === 6) {
playPluck(time, midiToFreq(chord.notes[2]), 0.046, 0.52, 1700, true);
}
const melArr = (Math.floor(barCount / 8) % 2 === 0) ? MELODY_A : MELODY_B;
const melNote = melArr[stepIdx % 64];
if (melNote > 0) {
playKalimba(time, midiToFreq(melNote), 0.095);
}
if (sub === 2 || sub === 6) {
playSoftBrush(time, 0.011);
}
if (sub === 4 && (bar === 3 || bar === 7) && Math.random() < 0.42) {
playDistantBird(time + 0.05);
}
}
function startBgm() {
const c = ensureContext();
if (!c || bgmRunning) return;
bgmRunning = true;
const now = c.currentTime;
bgmGain.gain.cancelScheduledValues(now);
bgmGain.gain.setValueAtTime(Math.max(0.0001, bgmGain.gain.value), now);
bgmGain.gain.linearRampToValueAtTime((muted || bgmMuted) ? 0.0001 : 0.32, now + 1.1);
const eighthDur = 60 / 92 / 2;
nextNoteTime = now + 0.08;
bgmTimer = setInterval(() => {
if (!ctx || ctx.state !== 'running') return;
while (nextNoteTime < ctx.currentTime + 0.25) {
const isOdd = (currentStep & 1) === 1;
const swingOffset = isOdd ? 0.018 : 0;
scheduleBgmStep(currentStep, nextNoteTime + swingOffset);
nextNoteTime += eighthDur;
currentStep = (currentStep + 1) % 64;
if ((currentStep & 7) === 0) barCount++;
}
}, 85);
}

return {prefetchAudioAssets,initAudio,isMuted,isBgmMuted,isSfxMuted,onMuteChange,setMuted,toggleMute,toggleBgmMute,toggleSfxMute,playBark,playHowl,updateToolAudio,stopToolAudio,playStepSwitch,startBgm};
})();
const __m_scene=(()=>{
function createScene(canvas) {
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
let SHELL_COUNT = 14;
let isSoftwareGL = false;
let maxAnisotropyValue = 1;
try {
const glCtx = renderer.getContext();
const dbg = glCtx.getExtension('WEBGL_debug_renderer_info');
const rname = dbg ? String(glCtx.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
if (/swiftshader|llvmpipe|software/i.test(rname)) {
SHELL_COUNT = 12;
isSoftwareGL = true;
renderer.setPixelRatio(0.55);
}
} catch (e) {   }
if (!isSoftwareGL) renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xdaf0f8);
scene.fog = new THREE.Fog(0xe6f2ea, 12.5, 31);
const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 90);
const DOG_Z = 1.8;
const DEFAULT_CAM_POS = new THREE.Vector3(2.55, 1.85, 4.35 + DOG_Z);
const DEFAULT_CAM_TARGET = new THREE.Vector3(0, 0.85, DOG_Z);
camera.position.copy(DEFAULT_CAM_POS);
let camResetAnim = null;
function resetCameraView() {
camResetAnim = {
startPos: camera.position.clone(),
startTarget: controls.target.clone(),
elapsed: 0,
dur: 0.45,
};
}
function createControls() {
const c = new OrbitControls(camera, canvas);
c.touches = { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE };
c.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
c.target.set(0, 0.85, DOG_Z);
c.enableDamping = true;
c.dampingFactor = 0.06;
c.enablePan = false;
c.minDistance = 1.7;
c.maxDistance = 6.2;
c.maxPolarAngle = 1.50;
return c;
}
let controls = createControls();
const sunDir = new THREE.Vector3(3.6, 5.4, 2.4).normalize();
{
const skyGeo = new THREE.SphereGeometry(52, 32, 20);
const skyMat = new THREE.ShaderMaterial({
side: THREE.BackSide,
depthWrite: false,
fog: false,
uniforms: {
uSunDir: { value: sunDir },
uZenith: { value: new THREE.Color(0x6fbce8) },
uMidSky: { value: new THREE.Color(0xc5eafa) },
uHorizon: { value: new THREE.Color(0xfff3dc) },
uGround: { value: new THREE.Color(0xcde2c3) },
},
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
`,
      fragmentShader: `
        uniform vec3 uSunDir;
        uniform vec3 uZenith;
        uniform vec3 uMidSky;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        varying vec3 vWorldDir;
        void main() {
          vec3 d = normalize(vWorldDir);
          float h = d.y;
          vec3 col = mix(uHorizon, uMidSky, smoothstep(0.0, 0.34, max(h, 0.0)));
          col = mix(col, uZenith, smoothstep(0.28, 0.88, max(h, 0.0)));
          col = mix(col, uGround, smoothstep(0.0, -0.18, h));
          // 柔和暖阳散射光晕
          float sd = max(dot(d, uSunDir), 0.0);
          col += vec3(1.0, 0.93, 0.74) * (pow(sd, 9.0) * 0.26 + pow(sd, 64.0) * 0.42);
          gl_FragColor = vec4(col, 1.0);
        }
`,
});
scene.add(new THREE.Mesh(skyGeo, skyMat));
}
scene.add(new THREE.HemisphereLight(0xe4f5ff, 0xd8bd92, 0.95));
const sun = new THREE.DirectionalLight(0xfff4dd, 1.82);
sun.position.set(3.4, 5.2, 2.3 + DOG_Z);
sun.target.position.set(0, 0, DOG_Z);
scene.add(sun.target);
sun.castShadow = true;
sun.shadow.mapSize.set(isSoftwareGL ? 512 : 2048, isSoftwareGL ? 512 : 2048);
sun.shadow.camera.left = -4.2; sun.shadow.camera.right = 4.2;
sun.shadow.camera.top = 4.2; sun.shadow.camera.bottom = -4.2;
sun.shadow.camera.near = 0.5; sun.shadow.camera.far = 18;
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.015;
if (isSoftwareGL) sun.castShadow = false;
scene.add(sun);
const fill = new THREE.DirectionalLight(0xcbe8ff, 0.42);
fill.position.set(-3.6, 2.4, -2.5 + DOG_Z);
scene.add(fill);
const rim = new THREE.DirectionalLight(0xffdfb0, 0.36);
rim.position.set(-2.2, 1.9, -3.4 + DOG_Z);
scene.add(rim);
let _seed = 1337;
function rand() {
_seed = (_seed * 16807) % 2147483647;
return (_seed - 1) / 2147483646;
}
function makeGrassTexture() {
const S = 512;
const c = document.createElement('canvas');
c.width = c.height = S;
const x = c.getContext('2d');
const bg = x.createLinearGradient(0, 0, S, S);
bg.addColorStop(0, '#7dc05c');
bg.addColorStop(0.5, '#71b552');
bg.addColorStop(1, '#79bc59');
x.fillStyle = bg;
x.fillRect(0, 0, S, S);
for (let i = 0; i < 65; i++) {
const gx = rand() * S, gy = rand() * S, gr = 24 + rand() * 58;
const g = x.createRadialGradient(gx, gy, 2, gx, gy, gr);
const warm = rand() > 0.45;
g.addColorStop(0, warm ? 'rgba(235, 245, 165, 0.13)' : 'rgba(54, 112, 46, 0.11)');
g.addColorStop(1, 'rgba(0, 0, 0, 0)');
x.fillStyle = g;
x.beginPath(); x.arc(gx, gy, gr, 0, Math.PI * 2); x.fill();
}
const GRASS_BUCKETS = 10;
const perBucket = 620;
for (let b = 0; b < GRASS_BUCKETS; b++) {
const lum = 116 + Math.round((b / (GRASS_BUCKETS - 1)) * 86);
x.strokeStyle = `rgb(${(lum * 0.56) | 0},${lum},${(lum * 0.40) | 0})`;
x.lineWidth = 1.3 + (b % 3) * 0.3;
x.beginPath();
for (let i = 0; i < perBucket; i++) {
const cx = rand() * S, cy = rand() * S;
x.moveTo(cx, cy);
x.lineTo(cx + (rand() - 0.5) * 3.5, cy - 3 - rand() * 5);
}
x.stroke();
}
for (let i = 0; i < 90; i++) {
x.fillStyle = rand() > 0.35 ? 'rgba(255, 253, 240, 0.42)' : 'rgba(255, 233, 130, 0.42)';
x.beginPath();
x.arc(rand() * S, rand() * S, 1.1 + rand() * 1.4, 0, Math.PI * 2);
x.fill();
}
const tex = new THREE.CanvasTexture(c);
tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
tex.repeat.set(11, 11);
tex.colorSpace = THREE.SRGBColorSpace;
return tex;
}
function makeStoneTexture() {
const S = 256;
const c = document.createElement('canvas');
c.width = c.height = S;
const x = c.getContext('2d');
x.fillStyle = '#e7ddc6';
x.fillRect(0, 0, S, S);
for (let i = 0; i < 900; i++) {
const v = 195 + (rand() * 45 | 0);
x.fillStyle = 'rgba(' + v + ',' + (v - 10) + ',' + (v - 28) + ',0.32)';
x.fillRect(rand() * S, rand() * S, 2 + rand() * 6, 2 + rand() * 6);
}
const tex = new THREE.CanvasTexture(c);
tex.colorSpace = THREE.SRGBColorSpace;
return tex;
}
function makeWoodTexture(baseHex = '#b57e4a', darkHex = '#8c5c32') {
const S = 256;
const c = document.createElement('canvas');
c.width = c.height = S;
const x = c.getContext('2d');
x.fillStyle = baseHex;
x.fillRect(0, 0, S, S);
x.strokeStyle = darkHex;
for (let i = 0; i < 42; i++) {
x.globalAlpha = 0.14 + rand() * 0.16;
x.lineWidth = 1 + rand() * 2.4;
const y = rand() * S;
x.beginPath();
x.moveTo(0, y);
x.bezierCurveTo(S * 0.33, y + (rand() - 0.5) * 10, S * 0.66, y + (rand() - 0.5) * 10, S, y);
x.stroke();
}
const tex = new THREE.CanvasTexture(c);
tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
tex.colorSpace = THREE.SRGBColorSpace;
return tex;
}
function makeClearingTexture() {
const S = 256;
const c = document.createElement('canvas');
c.width = c.height = S;
const x = c.getContext('2d');
const g = x.createRadialGradient(S / 2, S / 2, S * 0.08, S / 2, S / 2, S * 0.5);
g.addColorStop(0, 'rgba(182, 224, 130, 0.72)');
g.addColorStop(0.62, 'rgba(155, 206, 112, 0.45)');
g.addColorStop(1, 'rgba(130, 190, 96, 0.0)');
x.fillStyle = g;
x.fillRect(0, 0, S, S);
const tex = new THREE.CanvasTexture(c);
tex.colorSpace = THREE.SRGBColorSpace;
return tex;
}
const grassTex = makeGrassTexture();
const stoneTex = makeStoneTexture();
const woodTex = makeWoodTexture('#b8814d', '#87572d');
const roofWoodTex = makeWoodTexture('#c76a4b', '#96452b');
const floor = new THREE.Mesh(
new THREE.CircleGeometry(28, 64),
new THREE.MeshStandardMaterial({ map: grassTex, roughness: 0.96, metalness: 0 })
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);
const PLATFORM_TOP = 0;
const patch = new THREE.Mesh(
new THREE.CircleGeometry(1.95, 48),
new THREE.MeshStandardMaterial({
map: makeClearingTexture(),
transparent: true,
roughness: 1,
depthWrite: false,
})
);
patch.rotation.x = -Math.PI / 2;
patch.position.set(0, 0.006, DOG_Z);
patch.receiveShadow = true;
scene.add(patch);
const parkProps = new THREE.Group();
scene.add(parkProps);
const swayNodes = [];
const butterflies = [];
let grassInstMesh = null;
let grassBaseMatrices = null;
{
const stoneMat = new THREE.MeshStandardMaterial({ map: stoneTex, color: 0xf4ecd9, roughness: 0.92 });
const stoneDarkMat = new THREE.MeshStandardMaterial({ map: stoneTex, color: 0xddd2ba, roughness: 0.95 });
const woodMat = new THREE.MeshStandardMaterial({ map: woodTex, roughness: 0.86 });
const darkWoodMat = new THREE.MeshStandardMaterial({ color: 0x6f4b2a, roughness: 0.92 });
const roofMat = new THREE.MeshStandardMaterial({ map: roofWoodTex, roughness: 0.82 });
const ironMat = new THREE.MeshStandardMaterial({ color: 0x3b534c, roughness: 0.55, metalness: 0.35 });
const fenceMat = new THREE.MeshStandardMaterial({ color: 0xf9f5eb, roughness: 0.82 });
const terraMat = new THREE.MeshStandardMaterial({ color: 0xc97352, roughness: 0.85 });
const metalCanMat = new THREE.MeshStandardMaterial({ color: 0x8fb8be, roughness: 0.38, metalness: 0.45 });
const hillMats = [
new THREE.MeshStandardMaterial({ color: 0x6eaf5b, roughness: 1 }),
new THREE.MeshStandardMaterial({ color: 0x7ebe69, roughness: 1 }),
new THREE.MeshStandardMaterial({ color: 0x8cc87c, roughness: 1 }),
];
for (let i = 0; i < 16; i++) {
const a = (i / 16) * Math.PI * 2 + (rand() - 0.5) * 0.2;
const dist = 17.5 + rand() * 6.5;
const rx = 5.5 + rand() * 4.5;
const ry = 1.6 + rand() * 2.1;
const rz = 4.0 + rand() * 3.5;
const hill = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), hillMats[i % hillMats.length]);
hill.scale.set(rx, ry, rz);
hill.position.set(Math.cos(a) * dist, -0.35, Math.sin(a) * dist + DOG_Z * 0.4);
hill.rotation.y = rand() * Math.PI;
parkProps.add(hill);
}
const stoneGeo = new THREE.CylinderGeometry(0.24, 0.27, 0.045, 9);
const ringCount = 16;
for (let i = 0; i < ringCount; i++) {
const a = (i / ringCount) * Math.PI * 2 + (rand() - 0.5) * 0.08;
const rr = 1.72 + (rand() - 0.5) * 0.14;
const st = new THREE.Mesh(stoneGeo, i % 3 === 0 ? stoneDarkMat : stoneMat);
st.position.set(Math.cos(a) * rr, 0.012, Math.sin(a) * rr + DOG_Z);
st.scale.set(0.85 + rand() * 0.45, 1, 0.72 + rand() * 0.42);
st.rotation.y = rand() * Math.PI;
st.receiveShadow = true;
parkProps.add(st);
}
for (let i = 0; i < 18; i++) {
const u = i / 17;
const pz = -5.8 + u * 11.2;
const px = 2.65 + Math.sin(u * Math.PI * 1.45) * 1.15;
const step = new THREE.Mesh(stoneGeo, i % 2 === 0 ? stoneMat : stoneDarkMat);
step.position.set(px + (rand() - 0.5) * 0.12, 0.015, pz);
step.scale.set(1.45 + rand() * 0.45, 1, 1.05 + rand() * 0.35);
step.rotation.y = 0.25 + (rand() - 0.5) * 0.4;
step.receiveShadow = true;
parkProps.add(step);
}
const trunkMat = new THREE.MeshStandardMaterial({ color: 0x7e5a3b, roughness: 0.96 });
const leafDeep = new THREE.MeshStandardMaterial({ color: 0x458b42, roughness: 0.92 });
const leafMid = new THREE.MeshStandardMaterial({ color: 0x5da94f, roughness: 0.9 });
const leafSun = new THREE.MeshStandardMaterial({ color: 0x89c85e, roughness: 0.88 });
const blossomMat = new THREE.MeshStandardMaterial({ color: 0xffdfe6, roughness: 0.78 });
function makeTree(tx, tz, s, hasBlossoms = false) {
const g = new THREE.Group();
const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.11 * s, 0.20 * s, 1.45 * s, 10), trunkMat);
trunk.position.y = 0.72 * s;
trunk.castShadow = true;
trunk.receiveShadow = true;
g.add(trunk);
const br1 = new THREE.Mesh(new THREE.CylinderGeometry(0.05 * s, 0.09 * s, 0.68 * s, 8), trunkMat);
br1.position.set(0.24 * s, 1.28 * s, 0.08 * s);
br1.rotation.z = -0.58;
g.add(br1);
const br2 = new THREE.Mesh(new THREE.CylinderGeometry(0.045 * s, 0.08 * s, 0.62 * s, 8), trunkMat);
br2.position.set(-0.22 * s, 1.22 * s, -0.06 * s);
br2.rotation.z = 0.52;
g.add(br2);
const crown = new THREE.Group();
crown.position.y = 1.45 * s;
const puffs = [
[0, 0.55, 0, 0.88, leafMid],
[-0.58, 0.24, 0.16, 0.62, leafDeep],
[0.56, 0.28, -0.14, 0.64, leafMid],
[0.18, 0.78, 0.26, 0.56, leafSun],
[-0.24, 0.68, -0.28, 0.58, leafDeep],
[0.42, 0.56, 0.36, 0.46, leafSun],
[-0.44, 0.48, 0.34, 0.44, hasBlossoms ? blossomMat : leafSun],
];
puffs.forEach(([ox, oy, oz, r, mat]) => {
const puff = new THREE.Mesh(new THREE.IcosahedronGeometry(r * s, 2), mat);
puff.position.set(ox * s, oy * s, oz * s);
puff.scale.set(1.06, 0.88, 1.02);
puff.castShadow = true;
crown.add(puff);
});
if (hasBlossoms) {
for (let b = 0; b < 7; b++) {
const ba = (b / 7) * Math.PI * 2;
const bl = new THREE.Mesh(new THREE.DodecahedronGeometry(0.18 * s, 1), blossomMat);
bl.position.set(Math.cos(ba) * 0.72 * s, (0.35 + rand() * 0.45) * s, Math.sin(ba) * 0.68 * s);
crown.add(bl);
}
}
g.add(crown);
swayNodes.push({ obj: crown, amp: 0.018 + rand() * 0.01, speed: 0.9 + rand() * 0.45, phase: rand() * 6.28 });
g.position.set(tx, 0, tz);
g.rotation.y = rand() * Math.PI * 2;
parkProps.add(g);
}
makeTree(-5.8, -4.6, 1.45, true);
makeTree(6.2, -4.4, 1.6, false);
makeTree(-8.4, 1.4, 1.25, false);
makeTree(8.6, 2.2, 1.35, true);
makeTree(-1.8, -7.2, 1.7, false);
makeTree(2.8, -7.8, 1.4, false);
makeTree(-6.4, 7.6, 1.15, false);
makeTree(7.4, 7.8, 1.2, false);
const bushSpots = [
[-3.1, -4.1, 0.56], [2.4, -4.6, 0.62], [5.8, -1.6, 0.52], [-5.2, -1.6, 0.48],
[-6.8, 4.4, 0.55], [6.6, 4.6, 0.52], [0.4, -5.8, 0.58], [-4.2, -5.4, 0.64],
];
const berryFlowerCols = [0xffa7b8, 0xfff0a6, 0xd4b8ff, 0xffffff];
bushSpots.forEach(([bx, bz, r], bi) => {
const bg = new THREE.Group();
[[0, 0, 0, 1.0, leafMid], [0.52, -0.1, 0.25, 0.72, leafSun], [-0.48, -0.12, -0.2, 0.76, leafDeep]].forEach(([ox, oy, oz, sc, mat]) => {
const m = new THREE.Mesh(new THREE.IcosahedronGeometry(r * sc, 2), mat);
m.position.set(ox * r, r * 0.62 + oy * r, oz * r);
m.scale.y = 0.78;
m.castShadow = true;
bg.add(m);
});
const fMat = new THREE.MeshStandardMaterial({ color: berryFlowerCols[bi % berryFlowerCols.length], roughness: 0.7 });
for (let k = 0; k < 5; k++) {
const fa = rand() * Math.PI * 2;
const fl = new THREE.Mesh(new THREE.SphereGeometry(0.05, 7, 6), fMat);
fl.position.set(Math.cos(fa) * r * 0.78, r * (0.65 + rand() * 0.35), Math.sin(fa) * r * 0.78);
bg.add(fl);
}
bg.position.set(bx, 0, bz);
parkProps.add(bg);
});
const fenceGroup = new THREE.Group();
const fencePosts = [];
const fenceCount = 26;
const fRadius = 7.6;
for (let i = 0; i <= fenceCount; i++) {
const u = i / fenceCount;
const ang = Math.PI * 1.06 + u * Math.PI * 0.88;
const fx = Math.cos(ang) * fRadius;
const fz = Math.sin(ang) * fRadius + DOG_Z;
const rotY = -ang + Math.PI / 2;
const isMajor = i % 4 === 0;
const h = isMajor ? 0.92 : 0.72;
const w = isMajor ? 0.13 : 0.10;
const picket = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.05), fenceMat);
picket.position.set(fx, h * 0.5, fz);
picket.rotation.y = rotY;
picket.castShadow = true;
fenceGroup.add(picket);
const cap = new THREE.Mesh(new THREE.ConeGeometry(w * 0.72, 0.10, 4), fenceMat);
cap.position.set(fx, h + 0.05, fz);
cap.rotation.y = rotY + Math.PI / 4;
fenceGroup.add(cap);
if (isMajor) fencePosts.push(new THREE.Vector3(fx, h + 0.04, fz));
if (i < fenceCount) {
const angNext = Math.PI * 1.06 + ((i + 1) / fenceCount) * Math.PI * 0.88;
const nx = Math.cos(angNext) * fRadius;
const nz = Math.sin(angNext) * fRadius + DOG_Z;
const dx = nx - fx, dz = nz - fz;
const segLen = Math.hypot(dx, dz) + 0.04;
const segRot = Math.atan2(dx, dz);
[0.24, 0.56].forEach((ry) => {
const rail = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.075, segLen), fenceMat);
rail.position.set((fx + nx) * 0.5, ry, (fz + nz) * 0.5);
rail.rotation.y = segRot;
fenceGroup.add(rail);
});
}
}
const wireMat = new THREE.MeshBasicMaterial({ color: 0x52524c });
const bulbMat = new THREE.MeshStandardMaterial({
color: 0xfff6d4,
emissive: 0xffca63,
emissiveIntensity: 0.95,
roughness: 0.25,
});
const bulbGeo = new THREE.SphereGeometry(0.042, 8, 8);
for (let p = 0; p < fencePosts.length - 1; p++) {
const a = fencePosts[p], b = fencePosts[p + 1];
const mid = a.clone().lerp(b, 0.5);
mid.y -= 0.18;
const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
const wire = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.008, 4, false), wireMat);
fenceGroup.add(wire);
for (let k = 1; k <= 4; k++) {
const pt = curve.getPoint(k / 5);
const bulb = new THREE.Mesh(bulbGeo, bulbMat);
bulb.position.set(pt.x, pt.y - 0.035, pt.z);
fenceGroup.add(bulb);
}
}
parkProps.add(fenceGroup);
const doghouse = new THREE.Group();
{
const body = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.88, 1.32), woodMat);
body.position.y = 0.44;
body.castShadow = true; body.receiveShadow = true;
doghouse.add(body);
const roofL = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.08, 1.54), roofMat);
roofL.position.set(-0.32, 1.06, 0); roofL.rotation.z = 0.62; roofL.castShadow = true;
const roofR = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.08, 1.54), roofMat);
roofR.position.set(0.32, 1.06, 0); roofR.rotation.z = -0.62; roofR.castShadow = true;
const ridge = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 1.56, 8), roofMat);
ridge.rotation.x = Math.PI / 2; ridge.position.set(0, 1.29, 0);
doghouse.add(roofL, roofR, ridge);
const doorHole = new THREE.Mesh(
new THREE.BoxGeometry(0.46, 0.56, 0.06),
new THREE.MeshStandardMaterial({ color: 0x3b2617, roughness: 1 })
);
doorHole.position.set(0, 0.29, 0.65);
const doorArch = new THREE.Mesh(
new THREE.CylinderGeometry(0.23, 0.23, 0.06, 14),
new THREE.MeshStandardMaterial({ color: 0x3b2617, roughness: 1 })
);
doorArch.rotation.x = Math.PI / 2;
doorArch.position.set(0, 0.57, 0.65);
const plate = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.09, 0.04), fenceMat);
plate.position.set(0, 0.87, 0.67);
doghouse.add(doorHole, doorArch, plate);
}
doghouse.position.set(-5.0, 0, -2.9);
doghouse.rotation.y = 0.62;
parkProps.add(doghouse);
const bench = new THREE.Group();
for (let i = 0; i < 3; i++) {
const seat = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.055, 0.14), woodMat);
seat.position.set(0, 0.46, -0.15 + i * 0.16); seat.castShadow = true; bench.add(seat);
const back = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.13, 0.048), woodMat);
back.position.set(0, 0.72 + i * 0.17, -0.34); back.rotation.x = -0.18; back.castShadow = true; bench.add(back);
}
[-0.68, 0.68].forEach((lx) => {
const leg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.46, 0.46), ironMat);
leg.position.set(lx, 0.23, -0.05); leg.castShadow = true; bench.add(leg);
const arm = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.025, 8, 14, Math.PI), ironMat);
arm.rotation.y = Math.PI / 2;
arm.position.set(lx, 0.56, -0.04);
bench.add(arm);
});
const blanket = new THREE.Mesh(
new THREE.BoxGeometry(0.46, 0.04, 0.54),
new THREE.MeshStandardMaterial({ color: 0xf4a261, roughness: 0.95 })
);
blanket.position.set(0.38, 0.50, 0.02);
blanket.rotation.y = 0.08;
bench.add(blanket);
bench.position.set(0.2, 0, -4.9);
bench.rotation.y = -0.08;
parkProps.add(bench);
const lamp = new THREE.Group();
const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.15, 0.32, 10), ironMat);
lampBase.position.y = 0.16;
const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.052, 2.35, 10), ironMat);
pole.position.y = 1.32; pole.castShadow = true;
const bulb = new THREE.Mesh(
new THREE.SphereGeometry(0.13, 14, 12),
new THREE.MeshStandardMaterial({ color: 0xfff7d6, emissive: 0xffd275, emissiveIntensity: 0.85, roughness: 0.25 })
);
bulb.position.y = 2.58;
const lampCap = new THREE.Mesh(new THREE.ConeGeometry(0.20, 0.15, 8), ironMat);
lampCap.position.y = 2.74;
lamp.add(lampBase, pole, bulb, lampCap);
lamp.position.set(4.4, 0, -3.9);
parkProps.add(lamp);
const can = new THREE.Group();
const canBody = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.13, 0.24, 14), metalCanMat);
canBody.position.y = 0.12; canBody.castShadow = true;
const canSpout = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.03, 0.26, 8), metalCanMat);
canSpout.position.set(0.16, 0.16, 0); canSpout.rotation.z = -0.78;
const canRose = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.022, 0.04, 10), toolGoldMat());
canRose.position.set(0.26, 0.26, 0); canRose.rotation.z = -0.78;
const canHandle = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.015, 6, 14, Math.PI * 1.25), metalCanMat);
canHandle.position.set(-0.11, 0.15, 0); canHandle.rotation.z = Math.PI * 0.45;
can.add(canBody, canSpout, canRose, canHandle);
can.position.set(2.55, 0, -0.45 + DOG_Z);
can.rotation.y = -0.8;
parkProps.add(can);
function makeFlowerPot(px, pz, scale = 1) {
const pg = new THREE.Group();
const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.16 * scale, 0.11 * scale, 0.22 * scale, 12), terraMat);
pot.position.y = 0.11 * scale; pot.castShadow = true;
const rimP = new THREE.Mesh(new THREE.CylinderGeometry(0.175 * scale, 0.165 * scale, 0.045 * scale, 12), terraMat);
rimP.position.y = 0.21 * scale;
const soil = new THREE.Mesh(new THREE.CircleGeometry(0.145 * scale, 12), darkWoodMat);
soil.rotation.x = -Math.PI / 2; soil.position.y = 0.225 * scale;
const bush = new THREE.Mesh(new THREE.IcosahedronGeometry(0.15 * scale, 1), leafSun);
bush.position.y = 0.30 * scale; bush.scale.y = 0.72;
pg.add(pot, rimP, soil, bush);
[[-0.07, 0.38, 0.05], [0.07, 0.40, -0.04], [0.0, 0.42, 0.06]].forEach(([ox, oy, oz]) => {
const fl = new THREE.Mesh(new THREE.SphereGeometry(0.036 * scale, 7, 6), new THREE.MeshStandardMaterial({ color: 0xfff3a8, roughness: 0.6 }));
fl.position.set(ox * scale, oy * scale, oz * scale);
pg.add(fl);
});
pg.position.set(px, 0, pz);
parkProps.add(pg);
}
makeFlowerPot(-2.55, -0.85 + DOG_Z, 1.05);
makeFlowerPot(-2.22, -1.20 + DOG_Z, 0.78);
makeFlowerPot(2.92, -0.82 + DOG_Z, 0.85);
const caddy = new THREE.Group();
const tub = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.20, 0.22, 16), woodMat);
tub.position.y = 0.11; tub.castShadow = true;
const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.225, 0.012, 6, 20), ironMat);
hoop.rotation.x = Math.PI / 2; hoop.position.y = 0.16;
const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.048, 0.19, 10), new THREE.MeshStandardMaterial({ color: 0x79c8e8, roughness: 0.35 }));
bottle.position.set(-0.07, 0.24, 0.02);
const duckMat = new THREE.MeshStandardMaterial({ color: 0xffd23f, roughness: 0.35 });
const duckBody = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 8), duckMat);
duckBody.scale.set(1.2, 0.85, 0.9); duckBody.position.set(0.08, 0.24, -0.02);
const duckHead = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), duckMat);
duckHead.position.set(0.13, 0.30, -0.02);
const duckBeak = new THREE.Mesh(new THREE.ConeGeometry(0.018, 0.036, 6), new THREE.MeshStandardMaterial({ color: 0xff7b29, roughness: 0.5 }));
duckBeak.rotation.z = -Math.PI / 2; duckBeak.position.set(0.175, 0.295, -0.02);
caddy.add(tub, hoop, bottle, duckBody, duckHead, duckBeak);
caddy.position.set(-2.35, 0, 0.65 + DOG_Z);
caddy.rotation.y = 0.4;
parkProps.add(caddy);
const ball = new THREE.Mesh(
new THREE.SphereGeometry(0.12, 18, 14),
new THREE.MeshStandardMaterial({ color: 0xff6b57, roughness: 0.38 })
);
ball.position.set(1.92, 0.12, 1.48 + DOG_Z); ball.castShadow = true;
const ballStripe = new THREE.Mesh(
new THREE.TorusGeometry(0.118, 0.014, 8, 20),
new THREE.MeshStandardMaterial({ color: 0xfff3c4, roughness: 0.45 })
);
ballStripe.rotation.x = 0.5;
ball.add(ballStripe);
parkProps.add(ball);
const frisbee = new THREE.Mesh(
new THREE.CylinderGeometry(0.15, 0.16, 0.026, 22),
new THREE.MeshStandardMaterial({ color: 0xffa73b, roughness: 0.42 })
);
frisbee.position.set(-1.95, 0.02, 1.52 + DOG_Z); frisbee.rotation.z = 0.05; frisbee.castShadow = true;
parkProps.add(frisbee);
[[-2.6, 2.1, 0.14], [2.7, 2.3, 0.10], [-3.7, 1.5, 0.09], [3.5, 0.6, 0.11]].forEach(([rx, rz, r]) => {
const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 1), stoneDarkMat);
rock.position.set(rx, r * 0.48, rz + DOG_Z);
rock.scale.set(1.2, 0.72, 1.0);
rock.rotation.set(rx, rz, rx * 2);
rock.castShadow = true;
parkProps.add(rock);
});
const tuftCount = isSoftwareGL ? 110 : 280;
const bladeGeo = new THREE.ConeGeometry(0.026, 0.16, 4);
bladeGeo.translate(0, 0.08, 0);
const bladeMat = new THREE.MeshStandardMaterial({ color: 0x76bc54, roughness: 0.92 });
grassInstMesh = new THREE.InstancedMesh(bladeGeo, bladeMat, tuftCount);
grassBaseMatrices = [];
const dummy = new THREE.Object3D();
const cTmp = new THREE.Color();
for (let i = 0; i < tuftCount; i++) {
const a = rand() * Math.PI * 2;
const rr = 1.92 + Math.pow(rand(), 0.72) * 5.8;
const gx = Math.cos(a) * rr;
const gz = Math.sin(a) * rr + DOG_Z;
const scY = 0.65 + rand() * 0.95;
const scXZ = 0.75 + rand() * 0.65;
const rotY = rand() * Math.PI * 2;
const tilt = (rand() - 0.5) * 0.26;
dummy.position.set(gx, 0, gz);
dummy.rotation.set(tilt, rotY, (rand() - 0.5) * 0.22);
dummy.scale.set(scXZ, scY, scXZ);
dummy.updateMatrix();
grassInstMesh.setMatrixAt(i, dummy.matrix);
grassBaseMatrices.push({ x: gx, z: gz, rotY, tilt, scXZ, scY, phase: rand() * 6.28 });
cTmp.setHSL(0.265 + (rand() - 0.5) * 0.04, 0.46 + rand() * 0.12, 0.44 + rand() * 0.12);
grassInstMesh.setColorAt(i, cTmp);
}
grassInstMesh.instanceMatrix.needsUpdate = true;
if (grassInstMesh.instanceColor) grassInstMesh.instanceColor.needsUpdate = true;
parkProps.add(grassInstMesh);
const stemMat = new THREE.MeshStandardMaterial({ color: 0x458638, roughness: 0.95 });
const petalPalette = [0xffffff, 0xffe26a, 0xffa6b8, 0xcab0ff, 0xffbe73, 0xffffff];
const centerMat = new THREE.MeshStandardMaterial({ color: 0xffc83b, roughness: 0.6 });
const petalGeo = new THREE.CircleGeometry(0.022, 6);
const stemGeo = new THREE.CylinderGeometry(0.007, 0.009, 0.14, 5);
const centerGeo = new THREE.SphereGeometry(0.015, 6, 6);
const petalMats = petalPalette.map((col) => new THREE.MeshStandardMaterial({ color: col, roughness: 0.65, side: THREE.DoubleSide }));
const flowerCount = isSoftwareGL ? 26 : 52;
for (let i = 0; i < flowerCount; i++) {
const a = rand() * Math.PI * 2;
const rr = 2.02 + rand() * 4.4;
const fx = Math.cos(a) * rr, fz = Math.sin(a) * rr + DOG_Z - 0.3;
const fg = new THREE.Group();
const h = 0.09 + rand() * 0.08;
const stem = new THREE.Mesh(stemGeo, stemMat);
stem.scale.y = h / 0.14;
stem.position.y = h * 0.5;
fg.add(stem);
const head = new THREE.Group();
head.position.y = h + 0.01;
const pMat = petalMats[i % petalMats.length];
for (let p = 0; p < 5; p++) {
const pa = (p / 5) * Math.PI * 2;
const pet = new THREE.Mesh(petalGeo, pMat);
pet.rotation.x = -Math.PI / 2 + 0.25;
pet.position.set(Math.cos(pa) * 0.021, 0, Math.sin(pa) * 0.021);
head.add(pet);
}
const ctr = new THREE.Mesh(centerGeo, centerMat);
ctr.position.y = 0.006;
head.add(ctr);
head.rotation.x = (rand() - 0.5) * 0.35;
head.rotation.z = (rand() - 0.5) * 0.35;
fg.add(head);
fg.position.set(fx, 0, fz);
parkProps.add(fg);
}
const cloudMat = new THREE.MeshStandardMaterial({
color: 0xffffff,
emissive: 0xfff5e4,
emissiveIntensity: 0.25,
roughness: 1,
transparent: true,
opacity: 0.92,
});
[
[-7.5, 6.2, -11.5, 1.35],
[5.8, 6.8, -12.5, 1.6],
[0.4, 6.4, -14.5, 1.15],
[-11.0, 5.6, -6.0, 1.2],
[10.5, 5.9, -7.2, 1.3],
].forEach(([cx, cy, cz, cs]) => {
const cl = new THREE.Group();
[[0, 0, 0, 0.72], [0.68, -0.08, 0.08, 0.52], [-0.66, -0.06, -0.05, 0.54], [0.24, 0.28, -0.06, 0.46], [-0.28, 0.22, 0.08, 0.42]].forEach(([ox, oy, oz, r]) => {
const s = new THREE.Mesh(new THREE.SphereGeometry(r * cs, 14, 10), cloudMat);
s.position.set(ox * cs, oy * cs, oz * cs);
s.scale.y = 0.56;
cl.add(s);
});
cl.position.set(cx, cy, cz);
cl.userData.isCloud = true;
cl.userData.speed = 0.035 + rand() * 0.03;
parkProps.add(cl);
});
const wingGeo = new THREE.PlaneGeometry(0.052, 0.042);
[0xffd166, 0xffa6c1].forEach((col, bi) => {
const bGroup = new THREE.Group();
const wMat = new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide });
const wL = new THREE.Mesh(wingGeo, wMat);
wL.position.x = -0.026;
const wR = new THREE.Mesh(wingGeo, wMat);
wR.position.x = 0.026;
const pivL = new THREE.Group(); pivL.add(wL);
const pivR = new THREE.Group(); pivR.add(wR);
bGroup.add(pivL, pivR);
scene.add(bGroup);
butterflies.push({
group: bGroup, pivL, pivR,
cx: bi === 0 ? -2.4 : 2.5,
cz: DOG_Z + (bi === 0 ? -0.9 : 0.4),
rx: 0.95 + bi * 0.35,
rz: 0.75 + bi * 0.25,
baseY: 0.65 + bi * 0.22,
speed: 0.45 + bi * 0.14,
phase: bi * 2.8,
});
});
function toolGoldMat() {
return new THREE.MeshStandardMaterial({ color: 0xe6be63, roughness: 0.36, metalness: 0.45 });
}
}
const bubbles = [];
const moteMat = new THREE.MeshBasicMaterial({ color: 0xfff8d6, transparent: true, opacity: 0.72 });
const moteCount = isSoftwareGL ? 10 : 18;
for (let i = 0; i < moteCount; i++) {
const a = rand() * Math.PI * 2;
const rr = 0.9 + rand() * 2.8;
const by = 0.35 + rand() * 1.45;
const br = 0.011 + rand() * 0.013;
const b = new THREE.Mesh(new THREE.SphereGeometry(br, 7, 7), moteMat);
b.position.set(Math.cos(a) * rr, by, Math.sin(a) * rr + DOG_Z);
b.userData.baseX = b.position.x;
b.userData.baseY = by;
b.userData.baseZ = b.position.z;
b.userData.phase = i * 1.37;
scene.add(b);
bubbles.push(b);
}
function resetControls() {
const target = controls.target.clone();
controls.dispose();
controls = createControls();
controls.target.copy(target);
controls.enabled = true;
controls.update();
}
const _grassDummy = new THREE.Object3D();
let grassAnimAcc = 0;
function updateAmbient(t, dt) {
if (camResetAnim) {
camResetAnim.elapsed += dt;
const p = Math.min(1, camResetAnim.elapsed / camResetAnim.dur);
const ease = 1 - Math.pow(1 - p, 3);
camera.position.lerpVectors(camResetAnim.startPos, DEFAULT_CAM_POS, ease);
controls.target.lerpVectors(camResetAnim.startTarget, DEFAULT_CAM_TARGET, ease);
if (p >= 1) camResetAnim = null;
}
for (let i = 0; i < bubbles.length; i++) {
const b = bubbles[i];
const ph = b.userData.phase;
b.position.y = b.userData.baseY + Math.sin(t * 1.25 + ph) * 0.06;
b.position.x = b.userData.baseX + Math.cos(t * 0.75 + ph) * 0.05;
}
for (let i = 0; i < parkProps.children.length; i++) {
const c = parkProps.children[i];
if (c.userData.isCloud) {
c.position.x += dt * (c.userData.speed || 0.045);
if (c.position.x > 16) c.position.x = -16;
}
}
for (let i = 0; i < swayNodes.length; i++) {
const sn = swayNodes[i];
sn.obj.rotation.z = Math.sin(t * sn.speed + sn.phase) * sn.amp;
sn.obj.rotation.x = Math.cos(t * sn.speed * 0.7 + sn.phase) * sn.amp * 0.5;
}
for (let i = 0; i < butterflies.length; i++) {
const bf = butterflies[i];
const a = t * bf.speed + bf.phase;
const nx = bf.cx + Math.sin(a) * bf.rx;
const nz = bf.cz + Math.sin(a * 2) * 0.5 * bf.rz;
const ny = bf.baseY + Math.sin(a * 2.7) * 0.18;
const dx = Math.cos(a) * bf.rx * bf.speed;
const dz = Math.cos(a * 2) * bf.rz * bf.speed;
bf.group.position.set(nx, ny, nz);
bf.group.rotation.y = Math.atan2(dx, dz);
const flap = Math.sin(t * 15.0 + bf.phase) * 0.72;
bf.pivL.rotation.z = flap;
bf.pivR.rotation.z = -flap;
}
if (grassInstMesh && grassBaseMatrices) {
grassAnimAcc += dt;
if (grassAnimAcc >= 0.042) {
grassAnimAcc = 0;
for (let i = 0; i < grassBaseMatrices.length; i++) {
const g = grassBaseMatrices[i];
const sway = Math.sin(t * 1.9 + g.phase + g.x * 0.45) * 0.10;
_grassDummy.position.set(g.x, 0, g.z);
_grassDummy.rotation.set(g.tilt + sway * 0.5, g.rotY, sway);
_grassDummy.scale.set(g.scXZ, g.scY, g.scXZ);
_grassDummy.updateMatrix();
grassInstMesh.setMatrixAt(i, _grassDummy.matrix);
}
grassInstMesh.instanceMatrix.needsUpdate = true;
}
}
}
let renderCostEMA = 0, frameCount = 0, degradeLevel = 0, slowFrameStreak = 0, degradedEver = false;
const WARMUP_FRAMES = 90, SLOW_STREAK_NEEDED = 120, EMA_LIMIT_MS = 45;
function adaptQuality(costMs, shellMeshes) {
frameCount++;
if (frameCount <= WARMUP_FRAMES) {
if (frameCount === WARMUP_FRAMES) { renderCostEMA = 0; slowFrameStreak = 0; }
return;
}
renderCostEMA = renderCostEMA ? renderCostEMA * 0.85 + costMs * 0.15 : costMs;
if (renderCostEMA > EMA_LIMIT_MS) slowFrameStreak++; else slowFrameStreak = 0;
if (slowFrameStreak < SLOW_STREAK_NEEDED || degradeLevel >= 2) return;
slowFrameStreak = 0;
degradeLevel++;
degradedEver = true;
if (degradeLevel === 1) {
shellMeshes.forEach((s, i) => { if (i >= 12) s.visible = false; });
} else {
shellMeshes.forEach((s, i) => { if (i >= 8) s.visible = false; });
sun.castShadow = false;
}
}
function resize() {
camera.aspect = window.innerWidth / window.innerHeight;
camera.updateProjectionMatrix();
renderer.setSize(window.innerWidth, window.innerHeight);
}
return {
renderer, scene, camera, sun, parkProps, bubbles,
PLATFORM_TOP, SHELL_COUNT, isSoftwareGL, DOG_Z,
createControls, resetControls, resetCameraView, updateAmbient, adaptQuality, resize,
get controls() { return controls; },
get maxAnisotropy() { return maxAnisotropyValue; },
setMaxAnisotropy(v) { maxAnisotropyValue = v; },
get degradedEver() { return degradedEver; },
get degradeLevel() { return degradeLevel; },
};
}

return {createScene};
})();
const __m_tools=(()=>{
function createTools(scene, platformTop) {
function toolMat(color, rough) {
return new THREE.MeshStandardMaterial({ color, roughness: rough == null ? 0.55 : rough, metalness: 0.05 });
}
const gunGroup = new THREE.Group();
const hosePivot = new THREE.Group();
const gunTip = new THREE.Object3D();
{
const pipeMat = toolMat(0x3d9e63, 0.5);
const stand = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.07, 0.5, 18), pipeMat);
stand.position.y = 0.25;
const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.1, 18), toolMat(0xffc93c, 0.45));
collar.position.y = 0.5;
const coil = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.03, 10, 28), pipeMat);
coil.rotation.x = Math.PI / 2; coil.position.y = 0.035;
gunGroup.add(stand, collar, coil);
hosePivot.position.y = 0.55;
const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.052, 0.24, 16), toolMat(0x8a97a5, 0.32));
nozzle.rotation.x = Math.PI / 2; nozzle.position.set(0, 0, 0.08);
const nozzleRing = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.05, 16), toolMat(0xffc93c, 0.45));
nozzleRing.rotation.x = Math.PI / 2; nozzleRing.position.set(0, 0, -0.03);
gunTip.position.set(0, 0, 0.21);
hosePivot.add(nozzle, nozzleRing, gunTip);
gunGroup.add(hosePivot);
}
gunGroup.visible = false;
scene.add(gunGroup);
const hoseAim = new THREE.Vector3(0, 1.05, 0);
const dryerGroup = new THREE.Group();
{
const body = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.066, 0.3, 20), toolMat(0xff8fab, 0.45));
body.rotation.x = Math.PI / 2;
const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.05, 0.13, 16), toolMat(0xfdfefe, 0.4));
nozzle.rotation.x = Math.PI / 2; nozzle.position.set(0, 0, 0.21);
const handle = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.19, 0.06), toolMat(0xfdfefe, 0.5));
handle.position.set(0, -0.13, -0.08); handle.rotation.x = 0.18;
const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.03, 16), toolMat(0x5b7a94, 0.6));
tail.rotation.x = Math.PI / 2; tail.position.set(0, 0, -0.16);
dryerGroup.add(body, nozzle, handle, tail);
}
const dryerTip = new THREE.Object3D();
dryerTip.position.set(0, 0, 0.29);
dryerGroup.add(dryerTip);
dryerGroup.visible = false;
scene.add(dryerGroup);
const towelGroup = new THREE.Group();
{
const tg = new THREE.PlaneGeometry(0.38, 0.3, 12, 9);
const tp = tg.getAttribute('position');
for (let i = 0; i < tp.count; i++) {
const vx = tp.getX(i), vy = tp.getY(i);
tp.setZ(i, Math.sin(vx * 14) * 0.012 + Math.cos(vy * 11) * 0.01);
}
tg.computeVertexNormals();
const towel = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ color: 0xffe9a8, roughness: 1, side: THREE.DoubleSide }));
towelGroup.add(towel);
}
towelGroup.visible = false;
scene.add(towelGroup);
const jetUniforms = {
uFrom: { value: new THREE.Vector3() },
uCtrl: { value: new THREE.Vector3() },
uTo: { value: new THREE.Vector3() },
uTime: { value: 0 },
};
const jetGeo = new THREE.CylinderGeometry(1, 1, 1, 12, 26, true);
jetGeo.translate(0, 0.5, 0);
const jetMat = new THREE.ShaderMaterial({
uniforms: jetUniforms,
transparent: true,
depthWrite: false,
side: THREE.DoubleSide,
    vertexShader: `
      uniform vec3 uFrom;
      uniform vec3 uCtrl;
      uniform vec3 uTo;
      uniform float uTime;
      varying float vU;
      varying float vAng;
      varying float vRim;
      void main() {
        float u = clamp(position.y, 0.0, 1.0);
        float ang = atan(position.z, position.x);
        vU = u;
        vAng = ang;
        float om = 1.0 - u;
        // 二次贝塞尔抛物线中心轴 + 柔和自然抖动
        vec3 center = om * om * uFrom + 2.0 * om * u * uCtrl + u * u * uTo;
        vec3 tang = normalize(2.0 * om * (uCtrl - uFrom) + 2.0 * u * (uTo - uCtrl) + vec3(0.0, 1e-5, 0.0));
        vec3 upRef = abs(tang.y) > 0.94 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
        vec3 right = normalize(cross(tang, upRef));
        vec3 up2 = normalize(cross(right, tang));
        float env = u * om * 4.0;
        center += (right * sin(u * 9.0 - uTime * 10.5) + up2 * cos(u * 7.5 - uTime * 9.0)) * (0.007 * env);
        // 管口紧实、越往前越松散微扩，表面叠加不规则水波起伏
        float baseR = mix(0.015, 0.027, pow(u, 0.78));
        float wave = 1.0
          + 0.15 * sin(u * 17.0 - uTime * 13.0 + ang * 2.0)
          + 0.09 * sin(u * 31.0 - uTime * 18.0 - ang * 3.0)
          + 0.06 * sin(u * 10.0 - uTime * 8.5);
        float r = baseR * wave;
        vec3 radial = right * position.x + up2 * position.z;
        vec3 worldPos = center + radial * r;
        vec3 viewDir = normalize(cameraPosition - worldPos);
        vRim = abs(dot(normalize(radial), viewDir));
        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
`,
    fragmentShader: `
      uniform float uTime;
      varying float vU;
      varying float vAng;
      varying float vRim;
      void main() {
        // 流动水丝纹理 + 菲涅尔边缘透亮白光
        float streak1 = sin(vU * 24.0 - uTime * 15.5 + sin(vAng * 3.0 + vU * 7.0) * 1.4);
        float streak2 = sin(vU * 41.0 - uTime * 21.0 - vAng * 2.0);
        float foam = smoothstep(0.25, 0.95, 0.6 * streak1 + 0.4 * streak2);
        float edge = pow(1.0 - clamp(vRim, 0.0, 1.0), 1.7);
        vec3 waterCore = vec3(0.46, 0.79, 0.99);
        vec3 waterHi = vec3(0.94, 0.99, 1.0);
        vec3 col = mix(waterCore, waterHi, clamp(edge * 0.65 + foam * 0.45, 0.0, 1.0));
        // 管口饱满、落点处轻微散开淡出接水花粒子
        float endFade = 1.0 - 0.36 * smoothstep(0.86, 1.0, vU);
        float alpha = (0.58 + 0.28 * edge + 0.14 * foam) * endFade;
        gl_FragColor = vec4(col, alpha);
      }
`,
});
const jetMesh = new THREE.Mesh(jetGeo, jetMat);
jetMesh.frustumCulled = false;
jetMesh.visible = false;
scene.add(jetMesh);
const _jetCtrl = new THREE.Vector3();
const hoseHitNormal = new THREE.Vector3(0, 1, 0);
function computeArcCtrl(from, to, out) {
const dist = from.distanceTo(to);
const lift = THREE.MathUtils.clamp(dist * 0.145, 0.06, 0.30);
return out.copy(from).add(to).multiplyScalar(0.5).setY((from.y + to.y) * 0.5 + lift * 2.0);
}
function aimJet(from, to) {
computeArcCtrl(from, to, _jetCtrl);
jetUniforms.uFrom.value.copy(from);
jetUniforms.uCtrl.value.copy(_jetCtrl);
jetUniforms.uTo.value.copy(to);
}
const reticle = new THREE.Mesh(
new THREE.RingGeometry(0.05, 0.072, 28),
new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false })
);
reticle.visible = false;
scene.add(reticle);
const P_MAX = 900;
const pPos = new Float32Array(P_MAX * 3);
const pCol = new Float32Array(P_MAX * 3);
const pSize = new Float32Array(P_MAX);
const pAlpha = new Float32Array(P_MAX);
const particles = [];
for (let i = 0; i < P_MAX; i++) particles.push({ alive: false, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 1, grav: 0, drag: 0, grow: 0, a0: 0.8, size: 0.08 });
let pCursor = 0;
const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
pGeo.setAttribute('aColor', new THREE.BufferAttribute(pCol, 3));
pGeo.setAttribute('aSize', new THREE.BufferAttribute(pSize, 1));
pGeo.setAttribute('aAlpha', new THREE.BufferAttribute(pAlpha, 1));
const pMat = new THREE.ShaderMaterial({
transparent: true, depthWrite: false,
    vertexShader: `
      attribute vec3 aColor; attribute float aSize; attribute float aAlpha;
      varying vec3 vC; varying float vA;
      void main(){
        vC = aColor; vA = aAlpha;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * (320.0 / -mv.z);
        gl_Position = projectionMatrix * mv;
}`,
    fragmentShader: `
      varying vec3 vC; varying float vA;
      void main(){
        float d = length(gl_PointCoord - vec2(0.5));
        float a = smoothstep(0.5, 0.1, d) * vA;
        if (a < 0.01) discard;
        gl_FragColor = vec4(vC, a);
}`,
});
const pPoints = new THREE.Points(pGeo, pMat);
pPoints.frustumCulled = false;
scene.add(pPoints);
function spawnParticle(px, py, pz, vx, vy, vz, life, size, r, g, b, alpha, grav, grow) {
const p = particles[pCursor];
const i3 = pCursor * 3;
pPos[i3] = px; pPos[i3 + 1] = py; pPos[i3 + 2] = pz;
pCol[i3] = r; pCol[i3 + 1] = g; pCol[i3 + 2] = b;
pSize[pCursor] = size; pAlpha[pCursor] = alpha;
p.alive = true; p.vx = vx; p.vy = vy; p.vz = vz;
p.life = life; p.maxLife = life; p.grav = grav; p.grow = grow || 0; p.a0 = alpha;
pCursor = (pCursor + 1) % P_MAX;
}
function updateParticles(dt) {
for (let i = 0; i < P_MAX; i++) {
const p = particles[i];
if (!p.alive) { pAlpha[i] = 0; continue; }
p.life -= dt;
if (p.life <= 0) { p.alive = false; pAlpha[i] = 0; continue; }
const i3 = i * 3;
p.vy += p.grav * dt;
pPos[i3] += p.vx * dt; pPos[i3 + 1] += p.vy * dt; pPos[i3 + 2] += p.vz * dt;
if (pPos[i3 + 1] < platformTop + 0.02 && p.grav < 0) { p.alive = false; pAlpha[i] = 0; continue; }
const t = p.life / p.maxLife;
pAlpha[i] = p.a0 * Math.min(1, t * 2.5);
if (p.grow) pSize[i] += p.grow * dt;
}
pGeo.attributes.position.needsUpdate = true;
pGeo.attributes.aAlpha.needsUpdate = true;
pGeo.attributes.aSize.needsUpdate = true;
pGeo.attributes.aColor.needsUpdate = true;
}
const _n = new THREE.Vector3();
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _airPlane = new THREE.Plane();
const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(platformTop + 0.02));
const _airPt = new THREE.Vector3(), _groundPt = new THREE.Vector3(), _airNormal = new THREE.Vector3();
const _zAxis = new THREE.Vector3(0, 0, 1);
const _yAxis = new THREE.Vector3(0, 1, 0);
const toolTip = new THREE.Vector3();
const toolFlow = new THREE.Vector3();
let toolFlowValid = false;
function resetFlow() { toolFlowValid = false;}
function positionForAir(step, ray, camera, controlsTarget) {
if (!ray) return;
_airNormal.copy(camera.position).sub(controlsTarget).normalize();
_airPlane.setFromNormalAndCoplanarPoint(_airNormal, controlsTarget);
const hasPlane = ray.intersectPlane(_airPlane, _airPt) !== null;
if (!hasPlane) {
_airPt.copy(ray.origin).addScaledVector(ray.direction, 3.2);
}
const maxR = step === 1 ? 3.8 : 3.2;
const toTarget = _v1.copy(_airPt).sub(controlsTarget);
if (toTarget.length() > maxR) {
toTarget.setLength(maxR);
_airPt.copy(controlsTarget).add(toTarget);
}
const minY = step === 1 ? platformTop + 0.06 : platformTop + 0.14;
if (_airPt.y < minY) _airPt.y = minY;
let useNormal = _airNormal;
if (step === 1 && ray.direction.y < -0.04) {
if (ray.intersectPlane(_groundPlane, _groundPt) !== null) {
const gDist = _groundPt.distanceTo(controlsTarget);
const tGround = _groundPt.distanceTo(ray.origin);
const tPlane = _airPt.distanceTo(ray.origin);
if (tGround > 0.6 && gDist <= 4.2 && tGround <= tPlane + 2.2) {
_airPt.copy(_groundPt);
useNormal = _yAxis;
}
}
}
const pW = _airPt;
if (step === 1) {
hoseAim.copy(pW);
gunGroup.updateWorldMatrix(true, true);
const tipW0 = gunTip.getWorldPosition(_v3);
computeArcCtrl(tipW0, pW, _jetCtrl);
hosePivot.lookAt(_jetCtrl);
gunGroup.updateWorldMatrix(true, true);
const tipW = gunTip.getWorldPosition(_v3);
computeArcCtrl(tipW, pW, _jetCtrl);
const flowW = _v4.copy(pW).sub(_jetCtrl).normalize();
toolTip.copy(tipW);
toolFlow.copy(flowW);
toolFlowValid = true;
aimJet(tipW, pW);
hoseHitNormal.copy(useNormal);
reticle.position.copy(pW).addScaledVector(useNormal, 0.02);
reticle.lookAt(_v1.copy(pW).add(useNormal));
} else if (step === 3) {
const grp = dryerGroup;
const backDist = 0.85;
const camDir = _v1.copy(pW).sub(camera.position).normalize();
const right = _v2.crossVectors(camDir, camera.up).normalize();
grp.position.copy(pW).addScaledVector(camDir, -backDist).addScaledVector(right, 0.1);
grp.position.y += 0.05;
grp.lookAt(pW);
const tipW = dryerTip.getWorldPosition(_v3);
const flowW = _v4.copy(pW).sub(tipW).normalize();
toolTip.copy(tipW);
toolFlow.copy(flowW);
toolFlowValid = true;
} else if (step === 2) {
towelGroup.position.copy(pW).addScaledVector(useNormal, 0.03);
towelGroup.quaternion.setFromUnitVectors(_zAxis, useNormal);
}
}
function positionForHit(step, hit, local, lastLocal, moved, camera) {
const pW = hit.point;
let pushDirWorld = null;
let pushDirLocal = null;
if (step === 1) {
hoseAim.copy(pW);
gunGroup.updateWorldMatrix(true, true);
const tipW0 = gunTip.getWorldPosition(_v3);
computeArcCtrl(tipW0, pW, _jetCtrl);
hosePivot.lookAt(_jetCtrl);
gunGroup.updateWorldMatrix(true, true);
const tipW = gunTip.getWorldPosition(_v3);
computeArcCtrl(tipW, pW, _jetCtrl);
const flowW = _v4.copy(pW).sub(_jetCtrl).normalize();
toolTip.copy(tipW);
toolFlow.copy(flowW);
toolFlowValid = true;
pushDirWorld = flowW.clone();
aimJet(tipW, pW);
const nW2 = _v2.copy(hit.face ? hit.face.normal : _zAxis).transformDirection(hit.object.matrixWorld).normalize();
hoseHitNormal.copy(nW2);
reticle.position.copy(pW).addScaledVector(nW2, 0.02);
reticle.lookAt(_v1.copy(pW).add(nW2));
} else if (step === 3) {
const grp = dryerGroup;
const tipObj = dryerTip;
const backDist = 0.85;
const camDir = _v1.copy(pW).sub(camera.position).normalize();
const right = _v2.crossVectors(camDir, camera.up).normalize();
grp.position.copy(pW).addScaledVector(camDir, -backDist).addScaledVector(right, 0.1);
grp.position.y += 0.05;
grp.lookAt(pW);
const tipW = tipObj.getWorldPosition(_v3);
const flowW = _v4.copy(pW).sub(tipW).normalize();
toolTip.copy(tipW);
toolFlow.copy(flowW);
toolFlowValid = true;
pushDirWorld = flowW.clone();
} else if (step === 2) {
const nW = _n.copy(hit.face ? hit.face.normal : _zAxis).transformDirection(hit.object.matrixWorld).clone();
towelGroup.position.copy(pW).addScaledVector(nW, 0.03);
towelGroup.quaternion.setFromUnitVectors(_zAxis, nW);
if (lastLocal && moved > 0.004) {
pushDirLocal = _v1.copy(local).sub(lastLocal).normalize().clone();
}
}
return { pushDirWorld, pushDirLocal};
}
function emitLandingSplash(p, n) {
for (let i = 0; i < 2; i++) {
spawnParticle(
p.x + n.x * 0.03 + (Math.random() - 0.5) * 0.03,
p.y + n.y * 0.03 + (Math.random() - 0.5) * 0.03,
p.z + n.z * 0.03 + (Math.random() - 0.5) * 0.03,
n.x * (0.22 + Math.random() * 0.28) + (Math.random() - 0.5) * 0.35,
0.28 + Math.random() * 0.38 + Math.max(0, n.y) * 0.18,
n.z * (0.22 + Math.random() * 0.28) + (Math.random() - 0.5) * 0.35,
0.30 + Math.random() * 0.18, 0.026 + Math.random() * 0.018,
0.72, 0.90, 1.0, 0.82, -3.6, -0.02);
}
}
function spawnStepParticles(step, hit) {
const p = hit.point;
_n.copy(hit.face ? hit.face.normal : new THREE.Vector3(0, 1, 0)).transformDirection(hit.object.matrixWorld).normalize();
if (step === 1) {
hoseHitNormal.copy(_n);
if (Math.random() < 0.65) emitLandingSplash(p, _n);
} else if (step === 2) {
for (let i = 0; i < 4; i++) {
spawnParticle(
p.x + (Math.random() - 0.5) * 0.12, p.y + Math.random() * 0.06, p.z + (Math.random() - 0.5) * 0.12,
(Math.random() - 0.5) * 0.25, 0.12 + Math.random() * 0.2, (Math.random() - 0.5) * 0.25,
0.45 + Math.random() * 0.3, 0.09 + Math.random() * 0.07,
1.0, 1.0, 1.0, 0.5, 0.25, 0.1);
}
} else if (step === 3) {
const dir = toolFlowValid ? toolFlow : _v1.set(0, 0, 1);
const ox = toolFlowValid ? toolTip.x : p.x;
const oy = toolFlowValid ? toolTip.y : p.y;
const oz = toolFlowValid ? toolTip.z : p.z;
for (let i = 0; i < 6; i++) {
spawnParticle(
ox + (Math.random() - 0.5) * 0.06,
oy + (Math.random() - 0.5) * 0.06,
oz + (Math.random() - 0.5) * 0.06,
dir.x * (2.4 + Math.random() * 0.9) + (Math.random() - 0.5) * 0.35,
dir.y * (2.4 + Math.random() * 0.9) + (Math.random() - 0.5) * 0.3,
dir.z * (2.4 + Math.random() * 0.9) + (Math.random() - 0.5) * 0.35,
0.28 + Math.random() * 0.15, 0.05 + Math.random() * 0.05,
0.78, 0.93, 1.0, 0.5, 0, 0);
}
}
}
let splashAcc = 0;
let dryerAcc = 0;
let dripAcc = 0;
const _dripWorld = new THREE.Vector3();
function updateWetDrips(dt, dogMesh, sampleWet, wetAvg) {
if (!dogMesh || !dogMesh.geometry || wetAvg <= 0.04) return;
const rate = 4 + wetAvg * 11;
dripAcc += dt * rate;
if (dripAcc < 1) return;
const drops = Math.min(2, dripAcc | 0);
dripAcc -= drops;
const posAttr = dogMesh.geometry.getAttribute('position');
if (!posAttr) return;
const count = posAttr.count;
for (let d = 0; d < drops; d++) {
let picked = -1;
for (let tries = 0; tries < 7; tries++) {
const vi = (Math.random() * count) | 0;
const bx = posAttr.getX(vi), by = posAttr.getY(vi), bz = posAttr.getZ(vi);
if (by > 0.42 && Math.random() < 0.65) continue;
if (sampleWet(bx, by, bz) > 0.54) { picked = vi; break; }
}
if (picked < 0) continue;
dogMesh.getVertexPosition(picked, _dripWorld);
_dripWorld.applyMatrix4(dogMesh.matrixWorld);
spawnParticle(
_dripWorld.x + (Math.random() - 0.5) * 0.015,
_dripWorld.y - 0.012,
_dripWorld.z + (Math.random() - 0.5) * 0.015,
(Math.random() - 0.5) * 0.03,
-0.04 - Math.random() * 0.06,
(Math.random() - 0.5) * 0.03,
0.52 + Math.random() * 0.18,
0.024 + Math.random() * 0.012,
0.74, 0.91, 1.0, 0.80, -3.5, -0.01);
}
}
function updateFrame({ mode, done, step, scrubbing, t, dt = 0.016, camera, controlsTarget}) {
const toolActive = scrubbing &&!done && mode === 'wash';
jetUniforms.uTime.value = t;
gunGroup.visible = mode === 'wash' && !done && step === 1;
if (gunGroup.visible) {
const camH = _v1.copy(camera.position).sub(controlsTarget); camH.y = 0;
if (camH.lengthSq() > 0.001) {
camH.normalize();
gunGroup.position.set(
controlsTarget.x + camH.x * 2.05 - camH.z * 0.38,
0,
controlsTarget.z + camH.z * 2.05 + camH.x * 0.38);
}
if (!toolActive) {
hoseAim.set(controlsTarget.x, 1.05, controlsTarget.z);
hosePivot.lookAt(hoseAim);
} else {
gunGroup.updateWorldMatrix(true, true);
const tipW0 = gunTip.getWorldPosition(_v3);
computeArcCtrl(tipW0, hoseAim, _jetCtrl);
hosePivot.lookAt(_jetCtrl);
gunGroup.updateWorldMatrix(true, true);
aimJet(gunTip.getWorldPosition(_v3), hoseAim);
splashAcc += dt;
if (splashAcc >= 0.055) {
splashAcc = 0;
emitLandingSplash(hoseAim, hoseHitNormal);
}
}
}
jetMesh.visible = gunGroup.visible && toolActive;
reticle.visible = jetMesh.visible;
if (reticle.visible) { const rp = 1 + Math.sin(t * 9) * 0.12; reticle.scale.set(rp, rp, rp); }
towelGroup.visible = toolActive && step === 2;
dryerGroup.visible = toolActive && step === 3;
if (dryerGroup.visible && toolFlowValid) {
dryerAcc += dt;
if (dryerAcc >= 0.045) {
dryerAcc = 0;
for (let i = 0; i < 3; i++) {
spawnParticle(
toolTip.x + (Math.random() - 0.5) * 0.05,
toolTip.y + (Math.random() - 0.5) * 0.05,
toolTip.z + (Math.random() - 0.5) * 0.05,
toolFlow.x * (2.3 + Math.random() * 0.8) + (Math.random() - 0.5) * 0.3,
toolFlow.y * (2.3 + Math.random() * 0.8) + (Math.random() - 0.5) * 0.25,
toolFlow.z * (2.3 + Math.random() * 0.8) + (Math.random() - 0.5) * 0.3,
0.26 + Math.random() * 0.14, 0.048 + Math.random() * 0.04,
0.78, 0.93, 1.0, 0.44, 0, 0);
}
}
} else {
dryerAcc = 0;
}
return toolActive;
}
return {
gunGroup, hosePivot, gunTip, hoseAim, dryerGroup, dryerTip, towelGroup,
jetMesh, reticle, aimJet,
spawnParticle, updateParticles, positionForHit, positionForAir, spawnStepParticles,
updateWetDrips, updateFrame, resetFlow,
get toolFlowValid() { return toolFlowValid;},
};
}

return {createTools};
})();
const __m_ui=(()=>{
function createUI({
state,
getStepProgress,
isStepDone,
isZoneDone,
onSelectStep,
onResetView,
onToggleBgm,
onToggleSfx,
getBgmMuted,
getSfxMuted,
onReset,
onPet,
}) {
const $ = (id) => document.getElementById(id);
function triggerToolPop(step) {
const btn = $('tool-' + step);
if (!btn) return;
btn.classList.remove('pop');
void btn.offsetWidth;
btn.classList.add('pop');
}
for (let s = 1; s <= 3; s++) {
const stepEl = $('step-' + s);
const toolEl = $('tool-' + s);
const onPick = (e) => {
e.stopPropagation();
if (onSelectStep) onSelectStep(s);
triggerToolPop(s);
};
if (stepEl) stepEl.addEventListener('click', onPick);
if (toolEl) toolEl.addEventListener('click', onPick);
}
const viewBtn = $('view-reset-btn');
if (viewBtn) {
viewBtn.addEventListener('click', (e) => {
e.stopPropagation();
if (onResetView) onResetView();
});
}
const bgmBtn = $('bgm-btn');
const sfxBtn = $('sfx-btn');
function syncAudioBtns() {
if (bgmBtn && getBgmMuted) {
const m = !!getBgmMuted();
bgmBtn.classList.toggle('muted', m);
bgmBtn.setAttribute('aria-pressed', m ? 'true' : 'false');
}
if (sfxBtn && getSfxMuted) {
const m = !!getSfxMuted();
sfxBtn.classList.toggle('muted', m);
sfxBtn.setAttribute('aria-pressed', m ? 'true' : 'false');
}
}
if (bgmBtn) {
bgmBtn.addEventListener('click', (e) => {
e.stopPropagation();
if (onToggleBgm) onToggleBgm();
syncAudioBtns();
});
}
if (sfxBtn) {
sfxBtn.addEventListener('click', (e) => {
e.stopPropagation();
if (onToggleSfx) onToggleSfx();
syncAudioBtns();
});
}
syncAudioBtns();
let guideTimers = [];
function clearGuideTimers() {
for (const id of guideTimers) clearTimeout(id);
guideTimers = [];
}
function showStartupGuide() {
clearGuideTimers();
const toast = $('guide-toast');
const textEl = $('guide-text');
if (!toast || !textEl) return;
const showMsg = (msg, stepTag) => {
textEl.textContent = msg;
toast.setAttribute('data-step', String(stepTag));
toast.classList.add('show');
};
const hideMsg = () => { toast.classList.remove('show'); };
guideTimers.push(setTimeout(() => showMsg('按住屏幕，把泥巴冲掉', 1), 360));
guideTimers.push(setTimeout(() => hideMsg(), 3600));
guideTimers.push(setTimeout(() => showMsg('双指拖动屏幕改变视角', 2), 4000));
guideTimers.push(setTimeout(() => hideMsg(), 7400));
}
function refreshUI() {
for (let s = 1; s <= 3; s++) {
const stepEl = $('step-' + s);
const numEl = $('stage-num-' + s);
const pctEl = $('sub-pct-' + s);
const toolEl = $('tool-' + s);
const frac = state.done ? 1 : getStepProgress(s);
const pct = Math.round(frac * 100);
const done = state.done || isStepDone(s);
const active = !state.done && state.step === s;
if (stepEl) {
stepEl.classList.toggle('active', active);
stepEl.classList.toggle('done', done);
stepEl.classList.toggle('idle-zero', !active && !done && pct === 0);
stepEl.setAttribute('aria-pressed', active ? 'true' : 'false');
}
if (numEl) {
numEl.textContent = done ? '✓' : String(s);
}
if (pctEl) {
pctEl.textContent = done ? '100%' : pct + '%';
}
if (toolEl) {
toolEl.classList.toggle('active', active);
toolEl.classList.toggle('done', done);
toolEl.setAttribute('aria-pressed', active ? 'true' : 'false');
}
}
const zonesEl = $('zones');
const curStep = state.step;
const showZones = !state.done && (curStep === 2 || curStep === 3);
if (zonesEl) {
zonesEl.style.display = showZones ? 'flex' : 'none';
if (showZones) {
document.querySelectorAll('.zone-chip').forEach((chip) => {
const k = chip.getAttribute('data-zone');
chip.classList.toggle('done', isZoneDone(curStep, k));
});
}
}
syncAudioBtns();
}
$('again-link').addEventListener('click', onReset);
$('rewash-btn').addEventListener('click', onReset);
$('pet-btn').addEventListener('click', onPet);
$('share-btn').addEventListener('click', async () => {
const img = document.getElementById('photo-img');
try {
const blob = await (await fetch(img.src)).blob();
const file = new File([blob], 'beagle-photo.png', { type: 'image/png' });
if (navigator.canShare && navigator.canShare({ files: [file] })) {
await navigator.share({ files: [file], title: '小比格洗干净啦' });
return;
}
if (navigator.share) { await navigator.share({ title: '小比格洗干净啦', text: '人，谢谢你！' }); return; }
throw new Error('no share');
} catch (err) {
if (err && err.name === 'AbortError') return;
const a = document.createElement('a');
a.href = img.src;
a.download = 'beagle-photo.png';
document.body.appendChild(a); a.click(); a.remove();
}
});
function setLoadingProgress(pct, title, sub) {
if (window.__setLoadProgress) {
window.__setLoadProgress(pct, title, sub);
return;
}
const p = Math.max(0, Math.min(100, Math.round(pct)));
const fill = $('loading-fill');
if (fill) fill.style.width = p + '%';
const pctEl = $('loading-pct');
if (pctEl) pctEl.textContent = p + '%';
const t1 = document.querySelector('#loading .t1');
if (title && t1) t1.textContent = title;
const subEl = $('loading-sub');
if (sub && subEl) subEl.textContent = sub;
}
function hideLoading() {
if (window.__clearLoadSlowTimer) window.__clearLoadSlowTimer();
const el = $('loading');
if (el) el.classList.add('hide');
}
function showLoadingError(title, sub, onRetry) {
if (window.__showLoadError) {
window.__showLoadError(title, sub, onRetry);
return;
}
const t1 = document.querySelector('#loading .t1');
if (t1) t1.textContent = title;
const subEl = $('loading-sub');
if (subEl) subEl.textContent = sub;
const btn = $('loading-retry');
if (btn) {
btn.style.display = 'inline-flex';
btn.onclick = () => (onRetry ? onRetry() : location.reload());
}
}
function showPhoto(dataUrl, secs) {
if (dataUrl) document.getElementById('photo-img').src = dataUrl;
const flash = document.getElementById('flash');
flash.classList.remove('go'); void flash.offsetWidth; flash.classList.add('go');
const mm = Math.floor(secs / 60), ss = String(secs % 60).padStart(2, '0');
document.getElementById('done-sub').textContent = '小比格洗得干干净净了 · 用时 ' + mm + ':' + ss;
document.getElementById('done-overlay').classList.add('show');
}
function showWashPanels() {
document.getElementById('done-overlay').classList.remove('show');
document.getElementById('pet-panel').classList.remove('show');
document.getElementById('steps').style.display = '';
const dock = $('tool-dock');
if (dock) dock.style.display = '';
}
function showPetPanel() {
document.getElementById('done-overlay').classList.remove('show');
document.getElementById('steps').style.display = 'none';
const dock = $('tool-dock');
if (dock) dock.style.display = 'none';
document.getElementById('pet-panel').classList.add('show');
}
function burstHearts() {
const colors = ['#ff7a6b', '#ff9fb0', '#ff5e8a', '#ffb3a0'];
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const n = reduced ? 6 : 26;
for (let i = 0; i < n; i++) {
const h = document.createElement('i');
h.className = 'heart';
h.textContent = '♥';
h.style.left = (6 + Math.random() * 88) + 'vw';
h.style.color = colors[i % colors.length];
h.style.fontSize = (17 + Math.random() * 22) + 'px';
h.style.setProperty('--sway', ((Math.random() - 0.5) * 130).toFixed(0) + 'px');
h.style.animationDelay = (Math.random() * 0.7).toFixed(2) + 's';
document.body.appendChild(h);
setTimeout(() => h.remove(), 4200);
}
}
return {
refreshUI, showStartupGuide, setLoadingProgress, hideLoading, showLoadingError,
showPhoto, showWashPanels, showPetPanel, burstHearts,
};
}

return {createUI};
})();
const __m_model_parts=(()=>{
const EYES = [
{ name: 'left',  center: [-0.1286, 0.6271, 0.6860], normal: [-0.465, -0.077, 0.882], uv: [0.1059, 0.8986], outward: -1 },
{ name: 'right', center: [ 0.1200, 0.6279, 0.6854], normal: [ 0.384,  0.030, 0.923], uv: [0.9107, 0.6864], outward:  1 },
];
const EYE_R = 0.068;
const EYE_SINK = 0.046;
const PAWS = [
{ name: 'FrontPawL', bone: 'FrontPawL', center: [ 0.240, -0.874,  0.352], scale: 1.00 },
{ name: 'FrontPawR', bone: 'FrontPawR', center: [-0.242, -0.874,  0.348], scale: 0.99 },
{ name: 'RearPawL',  bone: 'RearPawL',  center: [ 0.233, -0.874, -0.786], scale: 0.95 },
{ name: 'RearPawR',  bone: 'RearPawR',  center: [-0.231, -0.874, -0.787], scale: 0.95 },
];
function repaintPaintedEyes(furMat) {
const src = furMat.map;
if (!src || !src.image) return;
const img = src.image;
const W = img.width, H = img.height;
if (!W || !H) return;
const c = document.createElement('canvas');
c.width = W; c.height = H;
const ctx = c.getContext('2d', { willReadFrequently: true });
ctx.drawImage(img, 0, 0);
const median = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
for (const eye of EYES) {
const cx = eye.uv[0] * W, cy = (1 - eye.uv[1]) * H;
const rIn = 0.02 * W, rOut = 0.03 * W;
const rs = [], gs = [], bs = [];
const x0 = Math.max(0, Math.floor(cx - rOut)), x1 = Math.min(W - 1, Math.ceil(cx + rOut));
const y0 = Math.max(0, Math.floor(cy - rOut)), y1 = Math.min(H - 1, Math.ceil(cy + rOut));
const rw = x1 - x0 + 1, rh = y1 - y0 + 1;
const px = ctx.getImageData(x0, y0, rw, rh).data;
for (let y = y0; y <= y1; y += 2) {
for (let x = x0; x <= x1; x += 2) {
const dx = x - cx, dy = y - cy;
const d = Math.sqrt(dx * dx + dy * dy);
if (d < rIn || d > rOut) continue;
const i = ((y - y0) * rw + (x - x0)) * 4;
rs.push(px[i]); gs.push(px[i + 1]); bs.push(px[i + 2]);
}
}
if (!rs.length) continue;
const r = median(rs), g = median(gs), b = median(bs);
const R = 0.027 * W;
const grad = ctx.createRadialGradient(cx, cy, R * 0.55, cx, cy, R);
grad.addColorStop(0, `rgba(${r},${g},${b},1)`);
grad.addColorStop(0.72, `rgba(${r},${g},${b},1)`);
grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
ctx.fillStyle = grad;
ctx.beginPath();
ctx.arc(cx, cy, R, 0, Math.PI * 2);
ctx.fill();
}
const tex = new THREE.CanvasTexture(c);
tex.colorSpace = src.colorSpace;
tex.flipY = src.flipY;
tex.wrapS = src.wrapS; tex.wrapT = src.wrapT;
tex.offset.copy(src.offset); tex.repeat.copy(src.repeat);
tex.center.copy(src.center); tex.rotation = src.rotation;
furMat.map = tex;
furMat.needsUpdate = true;
}
function makeEyeball(eye) {
const n = new THREE.Vector3(eye.normal[0], eye.normal[1], eye.normal[2]).normalize();
const center = new THREE.Vector3(eye.center[0], eye.center[1], eye.center[2]).addScaledVector(n, -EYE_SINK);
const group = new THREE.Group();
group.position.copy(center);
const xAxis = new THREE.Vector3(0, 1, 0).cross(n).normalize();
const yAxis = new THREE.Vector3().crossVectors(n, xAxis);
group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, n));
const ball = new THREE.Mesh(
new THREE.SphereGeometry(EYE_R, 32, 22),
new THREE.MeshPhysicalMaterial({
color: 0x20100a, roughness: 0.12, metalness: 0,
clearcoat: 1.0, clearcoatRoughness: 0.12,
})
);
const glintDir = new THREE.Vector3(0, 0, 1)
.applyEuler(new THREE.Euler(-0.34, eye.outward * 0.30, 0));
const glint = new THREE.Mesh(
new THREE.SphereGeometry(0.007, 14, 10),
new THREE.MeshBasicMaterial({ color: 0xffffff })
);
glint.position.copy(glintDir).multiplyScalar(EYE_R - 0.002);
group.add(ball, glint);
group.userData.ball = ball;
group.userData.glint = glint;
return group;
}
function makeClosedEye(eye) {
const n = new THREE.Vector3(eye.normal[0], eye.normal[1], eye.normal[2]).normalize();
const center = new THREE.Vector3(eye.center[0], eye.center[1], eye.center[2]).addScaledVector(n, -EYE_SINK);
const group = new THREE.Group();
group.position.copy(center);
const xAxis = new THREE.Vector3(0, 1, 0).cross(n).normalize();
const yAxis = new THREE.Vector3().crossVectors(n, xAxis);
group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, n));
const SEGS = 28;
const pos = [];
const idx = [];
const rArc = 0.043;
const surfZ = EYE_R * 0.78;
for (let i = 0; i <= SEGS; i++) {
const u = i / SEGS;
const ang = 0.14 * Math.PI + u * 0.72 * Math.PI;
const cx = Math.cos(ang) * rArc;
const cy = Math.sin(ang) * rArc * 0.76 - 0.015;
const taper = Math.pow(Math.sin(u * Math.PI), 0.75);
const halfThick = 0.0012 + 0.0062 * taper;
const zCurve = surfZ - (cx * cx + cy * cy) * 1.65;
const nx = Math.cos(ang), ny = Math.sin(ang);
pos.push(cx - nx * halfThick, cy - ny * halfThick, zCurve);
pos.push(cx + nx * halfThick, cy + ny * halfThick, zCurve + 0.0015);
}
for (let i = 0; i < SEGS; i++) {
const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
idx.push(a, b, c, b, d, c);
}
const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
geo.setIndex(idx);
geo.computeVertexNormals();
const arcMat = new THREE.MeshStandardMaterial({
color: 0x261309,
roughness: 0.62,
metalness: 0,
transparent: true,
opacity: 0,
side: THREE.DoubleSide,
depthWrite: false,
});
const arc = new THREE.Mesh(geo, arcMat);
group.add(arc);
group.userData.arcMat = arcMat;
group.visible = false;
return group;
}
function makePawPadMaterials() {
const S = 128;
const cCol = document.createElement('canvas');
cCol.width = cCol.height = S;
const ctx = cCol.getContext('2d');
const grad = ctx.createRadialGradient(S * 0.5, S * 0.5, S * 0.04, S * 0.5, S * 0.5, S * 0.5);
grad.addColorStop(0.00, '#ffc4cf');
grad.addColorStop(0.45, '#f9a3b3');
grad.addColorStop(0.78, '#e87e93');
grad.addColorStop(1.00, '#c25e73');
ctx.fillStyle = grad;
ctx.fillRect(0, 0, S, S);
ctx.fillStyle = 'rgba(255,232,238,0.13)';
ctx.beginPath();
for (let i = 0; i < 160; i++) {
const px = Math.random() * S, py = Math.random() * S, r = 0.8 + Math.random() * 1.4;
ctx.moveTo(px + r, py); ctx.arc(px, py, r, 0, Math.PI * 2);
}
ctx.fill();
ctx.fillStyle = 'rgba(186,84,106,0.11)';
ctx.beginPath();
for (let i = 0; i < 160; i++) {
const px = Math.random() * S, py = Math.random() * S, r = 0.8 + Math.random() * 1.4;
ctx.moveTo(px + r, py); ctx.arc(px, py, r, 0, Math.PI * 2);
}
ctx.fill();
const colorTex = new THREE.CanvasTexture(cCol);
colorTex.colorSpace = THREE.SRGBColorSpace;
const cBump = document.createElement('canvas');
cBump.width = cBump.height = S;
const bCtx = cBump.getContext('2d');
bCtx.fillStyle = '#808080';
bCtx.fillRect(0, 0, S, S);
const bumpBuckets = ['#6e6e6e', '#7a7a7a', '#8d8d8d', '#9c9c9c'];
for (let b = 0; b < bumpBuckets.length; b++) {
bCtx.fillStyle = bumpBuckets[b];
bCtx.beginPath();
for (let i = 0; i < 150; i++) {
const px = Math.random() * S, py = Math.random() * S, r = 0.8 + Math.random() * 1.3;
bCtx.moveTo(px + r, py); bCtx.arc(px, py, r, 0, Math.PI * 2);
}
bCtx.fill();
}
const bumpTex = new THREE.CanvasTexture(cBump);
const padMat = new THREE.MeshPhysicalMaterial({
map: colorTex,
bumpMap: bumpTex,
bumpScale: 0.0022,
roughness: 0.46,
metalness: 0,
clearcoat: 0.24,
clearcoatRoughness: 0.42,
sheen: 0.38,
sheenRoughness: 0.65,
sheenColor: new THREE.Color(0xffd8e1),
});
const underMat = new THREE.MeshStandardMaterial({
color: 0xe6c8b6,
roughness: 0.84,
metalness: 0,
});
return { padMat, underMat };
}
function makePlumpPadGeometry(rx, rz, depth, shapeFn, rings = 10, segs = 28) {
const pos = [];
const uvs = [];
const idx = [];
const bury = 0.0032;
pos.push(0, -depth, 0);
uvs.push(0.5, 0.5);
for (let r = 1; r <= rings; r++) {
const rho = r / rings;
const dome = Math.pow(Math.max(0, 1 - rho * rho), 0.54);
const y = bury - (bury + depth) * dome;
for (let s = 0; s <= segs; s++) {
const th = (s / segs) * Math.PI * 2;
const scaleR = shapeFn ? shapeFn(th) : 1.0;
pos.push(Math.cos(th) * rx * rho * scaleR, y, Math.sin(th) * rz * rho * scaleR);
uvs.push(0.5 + Math.cos(th) * 0.48 * rho, 0.5 + Math.sin(th) * 0.48 * rho);
}
}
const stride = segs + 1;
for (let s = 0; s < segs; s++) idx.push(0, 1 + s, 1 + s + 1);
for (let r = 1; r < rings; r++) {
const row0 = 1 + (r - 1) * stride;
const row1 = 1 + r * stride;
for (let s = 0; s < segs; s++) {
const a = row0 + s, b = a + 1, c = row1 + s, d = c + 1;
idx.push(a, c, b, b, c, d);
}
}
const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
geo.setIndex(idx);
geo.computeVertexNormals();
return geo;
}
function makePawPadGroup(paw, mats) {
const s = paw.scale;
const group = new THREE.Group();
group.name = 'PawPads_' + paw.name;
group.position.set(paw.center[0], paw.center[1], paw.center[2]);
const mainPadShape = (th) => {
const sinT = Math.sin(th);
const cosT = Math.cos(th);
const backLobes = Math.max(0, -sinT) * 0.24 * Math.pow(Math.abs(cosT), 1.3);
const backNotch = Math.pow(Math.max(0, -sinT), 3.0) * (1 - Math.min(1, cosT * cosT * 3.8)) * 0.26;
const frontTip = Math.pow(Math.max(0, sinT), 2.2) * 0.08;
return 0.94 + backLobes - backNotch + frontTip;
};
const mainPad = new THREE.Mesh(
makePlumpPadGeometry(0.032 * s, 0.0245 * s, 0.0066, mainPadShape, 12, 32),
mats.padMat
);
mainPad.position.set(0, 0, -0.0155 * s);
group.add(mainPad);
const toeSpecs = [
{ x: -0.0152, z:  0.0335, rx: 0.0124, rz: 0.0168, rotY:  0.16 },
{ x:  0.0152, z:  0.0335, rx: 0.0124, rz: 0.0168, rotY: -0.16 },
{ x: -0.0365, z:  0.0140, rx: 0.0114, rz: 0.0152, rotY:  0.42 },
{ x:  0.0365, z:  0.0140, rx: 0.0114, rz: 0.0152, rotY: -0.42 },
];
const toeShape = (th) => 1.0 + 0.05 * Math.sin(th);
for (const toe of toeSpecs) {
const mesh = new THREE.Mesh(
makePlumpPadGeometry(toe.rx * s, toe.rz * s, 0.0060, toeShape, 8, 22),
mats.padMat
);
mesh.position.set(toe.x * s, 0, toe.z * s);
mesh.rotation.y = toe.rotY;
group.add(mesh);
}
const underMesh = new THREE.Mesh(
makePlumpPadGeometry(0.044 * s, 0.042 * s, 0.0012, null, 6, 20),
mats.underMat
);
underMesh.position.set(0, 0.0005, 0.004 * s);
group.add(underMesh);
return group;
}
function buildOralInterior({
furGeo, skeleton, bindMatrix, parentObj, gltfScene, headB, jawB, isLowerJaw, scene, skinRemapInfo,
}) {
const boneNames = skeleton.bones.map((b) => b.name);
const iHead = boneNames.indexOf('Head');
const iJaw = boneNames.indexOf('Jaw');
if (iHead < 0 || iJaw < 0) return;
const posA = furGeo.getAttribute('position');
const idxA = furGeo.getAttribute('skinIndex');
const wA = furGeo.getAttribute('skinWeight');
const indexA = furGeo.getIndex();
if (!posA || !indexA) return;
const pKey = (i) =>
Math.round(posA.getX(i) * 10000) + ',' + Math.round(posA.getY(i) * 10000) + ',' + Math.round(posA.getZ(i) * 10000);
const upperKeySet = new Set();
const lowerKeySet = new Set();
for (let i = 0; i < posA.count; i++) {
const pz = posA.getZ(i), py = posA.getY(i);
if (pz > 0.705 && py < 0.44) {
if (isLowerJaw[i]) lowerKeySet.add(pKey(i));
else upperKeySet.add(pKey(i));
}
}
const seamKeys = new Set();
for (const k of lowerKeySet) if (upperKeySet.has(k)) seamKeys.add(k);
const verts = [], norms = [], sIdx = [], sWgt = [], triIdx = [];
function pushV(x, y, z, nx, ny, nz, j0, w0, j1 = 0, w1 = 0, j2 = 0, w2 = 0, j3 = 0, w3 = 0) {
const id = verts.length / 3;
verts.push(x, y, z);
norms.push(nx, ny, nz);
sIdx.push(j0, j1, j2, j3);
sWgt.push(w0, w1, w2, w3);
return id;
}
function copyMeshVert(vi, nySign) {
return pushV(
posA.getX(vi), posA.getY(vi), posA.getZ(vi),
0, nySign, 0.15,
idxA.getComponent(vi, 0), wA.getComponent(vi, 0),
idxA.getComponent(vi, 1), wA.getComponent(vi, 1),
idxA.getComponent(vi, 2), wA.getComponent(vi, 2),
idxA.getComponent(vi, 3), wA.getComponent(vi, 3)
);
}
const roofCenter = pushV(0, 0.402, 0.712, 0, -1, 0.2, iHead, 1);
const floorCenter = pushV(0, 0.372, 0.712, 0, 1, 0.2, iJaw, 1);
const arr = indexA.array;
let seamEdgeCount = 0;
for (let t = 0; t < arr.length; t += 3) {
const tri = [arr[t], arr[t + 1], arr[t + 2]];
const low = isLowerJaw[tri[0]] === 1;
for (let e = 0; e < 3; e++) {
const v0 = tri[e], v1 = tri[(e + 1) % 3];
const k0 = pKey(v0), k1 = pKey(v1);
if (k0 !== k1 && seamKeys.has(k0) && seamKeys.has(k1)) {
seamEdgeCount++;
const x0 = posA.getX(v0), y0 = posA.getY(v0), z0 = posA.getZ(v0);
const x1 = posA.getX(v1), y1 = posA.getY(v1), z1 = posA.getZ(v1);
if (!low) {
const a = copyMeshVert(v0, -1);
const b = copyMeshVert(v1, -1);
const ai = pushV(x0 * 0.46, Math.max(y0 + 0.011, 0.398), 0.718 + (z0 - 0.718) * 0.56, 0, -1, 0.15, iHead, 1);
const bi = pushV(x1 * 0.46, Math.max(y1 + 0.011, 0.398), 0.718 + (z1 - 0.718) * 0.56, 0, -1, 0.15, iHead, 1);
triIdx.push(a, b, bi, a, bi, ai, ai, bi, roofCenter);
} else {
const a = copyMeshVert(v0, 1);
const b = copyMeshVert(v1, 1);
const ai = pushV(x0 * 0.46, Math.min(y0 - 0.008, 0.376), 0.718 + (z0 - 0.718) * 0.56, 0, 1, 0.15, iJaw, 1);
const bi = pushV(x1 * 0.46, Math.min(y1 - 0.008, 0.376), 0.718 + (z1 - 0.718) * 0.56, 0, 1, 0.15, iJaw, 1);
triIdx.push(a, bi, b, a, ai, bi, ai, floorCenter, bi);
}
}
}
}
if (skinRemapInfo) skinRemapInfo.lipSeamEdges = seamEdgeCount;
const ARCH_N = 14;
for (let s = 0; s < ARCH_N; s++) {
const a0 = -Math.PI * 0.52 + (s / ARCH_N) * Math.PI * 1.04;
const a1 = -Math.PI * 0.52 + ((s + 1) / ARCH_N) * Math.PI * 1.04;
const ux0 = Math.sin(a0) * 0.076, uz0 = 0.712 + (1 - Math.cos(a0)) * 0.075;
const ux1 = Math.sin(a1) * 0.076, uz1 = 0.712 + (1 - Math.cos(a1)) * 0.075;
const u0 = pushV(ux0, 0.404, uz0, -Math.sin(a0) * 0.3, 0, 1, iHead, 1);
const u1 = pushV(ux1, 0.404, uz1, -Math.sin(a1) * 0.3, 0, 1, iHead, 1);
const l0 = pushV(ux0, 0.370, uz0, -Math.sin(a0) * 0.3, 0, 1, iJaw, 1);
const l1 = pushV(ux1, 0.370, uz1, -Math.sin(a1) * 0.3, 0, 1, iJaw, 1);
triIdx.push(u0, u1, l1, u0, l1, l0);
}
const oralGeo = new THREE.BufferGeometry();
oralGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
oralGeo.setAttribute('normal', new THREE.Float32BufferAttribute(norms, 3));
oralGeo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(sIdx, 4));
oralGeo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sWgt, 4));
oralGeo.setIndex(triIdx);
const oralMesh = new THREE.SkinnedMesh(
oralGeo,
new THREE.MeshStandardMaterial({ color: 0x4a171e, roughness: 0.78, metalness: 0, side: THREE.DoubleSide })
);
oralMesh.bind(skeleton, bindMatrix);
oralMesh.frustumCulled = false;
parentObj.add(oralMesh);
const tGroup = new THREE.Group();
const tPos = [], tIdx = [];
const RINGS = 10, COLS = 9;
for (let r = 0; r <= RINGS; r++) {
const v = r / RINGS;
const z = 0.735 + v * 0.123;
const tipRound = v < 0.72 ? 1 : Math.sqrt(Math.max(0.02, 1 - Math.pow((v - 0.72) / 0.28, 2)));
const halfW = (0.024 + 0.007 * Math.sin(v * Math.PI * 0.8)) * tipRound;
const archY = 0.380 + 0.010 * Math.sin(v * Math.PI * 0.85) - (v > 0.8 ? (v - 0.8) * 0.012 : 0);
const thick = 0.0055 * (1 - 0.45 * v * v);
for (let c = 0; c <= COLS; c++) {
const th = (c / COLS) * Math.PI * 2;
const cx = Math.cos(th), sy = Math.sin(th);
const groove = sy > 0 ? -0.0024 * Math.max(0, 1 - cx * cx * 2.4) * sy : 0;
tPos.push(cx * halfW, archY + sy * thick + groove, z);
}
}
const stride = COLS + 1;
for (let r = 0; r < RINGS; r++) {
for (let c = 0; c < COLS; c++) {
const a = r * stride + c, b = a + 1, d = a + stride, e = d + 1;
tIdx.push(a, d, b, b, d, e);
}
}
const tongueGeo = new THREE.BufferGeometry();
tongueGeo.setAttribute('position', new THREE.Float32BufferAttribute(tPos, 3));
tongueGeo.setIndex(tIdx);
tongueGeo.computeVertexNormals();
tGroup.add(new THREE.Mesh(
tongueGeo,
new THREE.MeshStandardMaterial({ color: 0xf07c88, roughness: 0.36, metalness: 0 })
));
const toothMat = new THREE.MeshStandardMaterial({ color: 0xfbf7ef, roughness: 0.28, metalness: 0 });
const fangGeo = new THREE.ConeGeometry(0.0046, 0.011, 10);
const incGeo = new THREE.SphereGeometry(0.0031, 8, 6);
for (const sx of [-1, 1]) {
const fang = new THREE.Mesh(fangGeo, toothMat);
fang.position.set(sx * 0.031, 0.389, 0.844);
fang.rotation.x = 0.12;
tGroup.add(fang);
}
for (let k = -1.5; k <= 1.5; k += 1) {
const inc = new THREE.Mesh(incGeo, toothMat);
inc.scale.set(1, 1.25, 0.85);
inc.position.set(k * 0.0075, 0.391, 0.855 - Math.abs(k) * 0.0015);
tGroup.add(inc);
}
gltfScene.add(tGroup);
const uTeethGroup = new THREE.Group();
const uFangGeo = new THREE.ConeGeometry(0.0048, 0.011, 10);
for (const sx of [-1, 1]) {
const uFang = new THREE.Mesh(uFangGeo, toothMat);
uFang.position.set(sx * 0.035, 0.402, 0.842);
uFang.rotation.x = Math.PI - 0.1;
uTeethGroup.add(uFang);
}
gltfScene.add(uTeethGroup);
scene.updateMatrixWorld(true);
if (jawB) jawB.attach(tGroup);
if (headB) headB.attach(uTeethGroup);
}

return {EYES,EYE_R,EYE_SINK,PAWS,repaintPaintedEyes,makeEyeball,makeClosedEye,makePawPadMaterials,makePawPadGroup,buildOralInterior};
})();
const __m_fur=(()=>{
const { HEAD_Z0, HEAD_Z1, smoothstep } = __m_grid;
const FUR_LEN_DRY = 0.042;
const FUR_LEN_WET = 0.028;
function createFur({ eyeCenters, pawCenters = [] }) {
const defaultPaws = [
[ 0.240, -0.874,  0.352],
[-0.242, -0.874,  0.348],
[ 0.233, -0.874, -0.786],
[-0.231, -0.874, -0.787],
];
const paws = pawCenters.length >= 4 ? pawCenters : defaultPaws;
const sharedUniforms = {
uWet: { value: 0 },
uDirtColor: { value: new THREE.Color(0x2e2f33) },
uDirt3D: { value: null },
uWet3D: { value: null },
uDirtMin: { value: new THREE.Vector3() },
uDirtInvSize: { value: new THREE.Vector3(1, 1, 1) },
uFurLen: { value: 0.042 },
uFlutter: { value: 0 },
uTime: { value: 0 },
uHitLocal: { value: new THREE.Vector3(0, -10, 0) },
uPushDir: { value: new THREE.Vector3(0, 0, 1) },
uPushAmt: { value: 0 },
uHeadZ: { value: new THREE.Vector2(HEAD_Z0, HEAD_Z1) },
uEyeA: { value: new THREE.Vector3(eyeCenters[0][0], eyeCenters[0][1], eyeCenters[0][2])},
uEyeB: { value: new THREE.Vector3(eyeCenters[1][0], eyeCenters[1][1], eyeCenters[1][2])},
uPaw0: { value: new THREE.Vector2(paws[0][0], paws[0][2]) },
uPaw1: { value: new THREE.Vector2(paws[1][0], paws[1][2]) },
uPaw2: { value: new THREE.Vector2(paws[2][0], paws[2][2]) },
uPaw3: { value: new THREE.Vector2(paws[3][0], paws[3][2]) },
};
function furLengthForWet(wet) {
return FUR_LEN_DRY + (FUR_LEN_WET - FUR_LEN_DRY) * smoothstep(0, 0.7, wet);
}
let wetSmooth = 0;
function bindGrids(dirtGrid, wetGrid) {
sharedUniforms.uDirt3D.value = dirtGrid.texture;
sharedUniforms.uWet3D.value = wetGrid.texture;
const { min, size} = dirtGrid.bounds;
sharedUniforms.uDirtMin.value.set(min.x, min.y, min.z);
sharedUniforms.uDirtInvSize.value.set(1 / size.x, 1 / size.y, 1 / size.z);
}
function setToolForce(hitLocal, pushDirLocal) {
if (hitLocal) sharedUniforms.uHitLocal.value.copy(hitLocal);
if (pushDirLocal) sharedUniforms.uPushDir.value.copy(pushDirLocal);
}
function update({ t, dt, wet, done, flutterTarget, pushTarget}) {
sharedUniforms.uTime.value = t;
wetSmooth += (wet - wetSmooth) * Math.min(1, dt * 5);
sharedUniforms.uWet.value = wetSmooth;
sharedUniforms.uFlutter.value += (flutterTarget - sharedUniforms.uFlutter.value) * Math.min(1, dt * 6);
sharedUniforms.uPushAmt.value += (pushTarget - sharedUniforms.uPushAmt.value) * Math.min(1, dt * 10);
sharedUniforms.uFurLen.value = furLengthForWet(wetSmooth) * (done? 1.12: 1);
}
function makeFurNoiseTexture() {
const S = 256;
const c = document.createElement('canvas');
c.width = c.height = S;
const x = c.getContext('2d');
x.fillStyle = '#000'; x.fillRect(0, 0, S, S);
x.lineCap = 'round';
const BUCKETS = 12;
const perBucket = 220;
for (let b = 0; b < BUCKETS; b++) {
const v = 142 + Math.round((b / (BUCKETS - 1)) * 113);
x.strokeStyle = `rgb(${v},${v},${v})`;
x.lineWidth = 1.45 + (b % 3) * 0.25;
x.beginPath();
for (let i = 0; i < perBucket; i++) {
const cx = Math.random() * S, cy = Math.random() * S;
const len = 5.5 + Math.random() * 6.0;
const tilt = (Math.random() - 0.5) * 0.7;
x.moveTo(cx, cy);
x.lineTo(cx + Math.sin(tilt) * len, cy + Math.cos(tilt) * len);
}
x.stroke();
}
const tex = new THREE.CanvasTexture(c);
tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
return tex;
}
function patchBaseFur(mat) {
mat.customProgramCacheKey = () => 'beagle-fur-base-v2';
mat.onBeforeCompile = (shader) => {
shader.uniforms.uWet = sharedUniforms.uWet;
shader.uniforms.uDirtColor = sharedUniforms.uDirtColor;
shader.uniforms.uDirt3D = sharedUniforms.uDirt3D;
shader.uniforms.uWet3D = sharedUniforms.uWet3D;
shader.uniforms.uDirtMin = sharedUniforms.uDirtMin;
shader.uniforms.uDirtInvSize = sharedUniforms.uDirtInvSize;
shader.uniforms.uHeadZ = sharedUniforms.uHeadZ;
shader.uniforms.uPaw0 = sharedUniforms.uPaw0;
shader.uniforms.uPaw1 = sharedUniforms.uPaw1;
shader.uniforms.uPaw2 = sharedUniforms.uPaw2;
shader.uniforms.uPaw3 = sharedUniforms.uPaw3;
shader.vertexShader = shader.vertexShader
.replace('#include <common>', '#include <common>\nvarying vec3 vLocalPos;')
.replace('#include <begin_vertex>', '#include <begin_vertex>\nvLocalPos = position;');
shader.fragmentShader = shader.fragmentShader
.replace('#include <common>', '#include <common>\nvarying vec3 vLocalPos;\nuniform float uWet;\nuniform vec3 uDirtColor;\nuniform highp sampler3D uDirt3D;\nuniform highp sampler3D uWet3D;\nuniform vec3 uDirtMin;\nuniform vec3 uDirtInvSize;\nuniform vec2 uHeadZ;\nuniform vec2 uPaw0;\nuniform vec2 uPaw1;\nuniform vec2 uPaw2;\nuniform vec2 uPaw3;')
        .replace('#include <map_fragment>', `#include <map_fragment>
          {
            // 脚底板周边毛色美化：中和原模型脚底发暗发黑的烘焙阴影，润色成温暖干净的浅奶棕色软毛，衬托粉色梅花肉垫
            float pawBaseD = min(
              min( length( vLocalPos.xz - uPaw0 ), length( vLocalPos.xz - uPaw1 ) ),
              min( length( vLocalPos.xz - uPaw2 ), length( vLocalPos.xz - uPaw3 ) )
            );
            float soleClean = ( 1.0 - smoothstep( -0.858, -0.812, vLocalPos.y ) ) * ( 1.0 - smoothstep( 0.058, 0.105, pawBaseD ) );
            vec3 warmPawTan = vec3( 0.72, 0.56, 0.43 );
            diffuseColor.rgb = mix( diffuseColor.rgb, warmPawTan, soleClean * 0.88 );
            // 脏污直接按 3D 网格采样（dirt.js 已保留眼周、鼻尖与脚底板干净），胸前与头部白毛上的深灰泥斑清晰可见
            float dirtA = texture2D( uDirt3D, ( vLocalPos - uDirtMin ) * uDirtInvSize ).r;
            dirtA = pow( dirtA, 0.68 ) * ( 1.0 - soleClean * 0.92 );
            diffuseColor.rgb = mix( diffuseColor.rgb, uDirtColor, dirtA * 0.94 );
            // 湿透态改柔和的清爽浅灰水润感（不再发黑），擦干/吹干后平滑恢复雪白蓬松
            float wetA = texture2D( uWet3D, ( vLocalPos - uDirtMin ) * uDirtInvSize ).r;
            diffuseColor.rgb *= mix( 1.0, 0.76, wetA * ( 1.0 - soleClean * 0.5 ) );
            diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.95, 0.97, 1.0 ), wetA * 0.45 );
}`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          {
            // 脚底板轻补柔和暖光，中和原贴图 ORM 踩地黑 AO 阴影，侧躺露脚底板时清爽干净不发黑
            float pawEmitD = min(
              min( length( vLocalPos.xz - uPaw0 ), length( vLocalPos.xz - uPaw1 ) ),
              min( length( vLocalPos.xz - uPaw2 ), length( vLocalPos.xz - uPaw3 ) )
            );
            float soleLift = ( 1.0 - smoothstep( -0.858, -0.815, vLocalPos.y ) ) * ( 1.0 - smoothstep( 0.055, 0.102, pawEmitD ) );
            totalEmissiveRadiance += diffuseColor.rgb * ( 0.18 * soleLift );
}`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
          {
            float wetR = texture2D( uWet3D, ( vLocalPos - uDirtMin ) * uDirtInvSize ).r;
            roughnessFactor = mix( roughnessFactor, 0.42, wetR * 0.65 );
}`);
};
}
function patchShell(mat, t, furTexture, noiseTexture) {
mat.customProgramCacheKey = () => 'beagle-fur-shell-v2';
mat.onBeforeCompile = (shader) => {
shader.uniforms.uShellT = { value: t };
shader.uniforms.uFurMap = { value: furTexture };
shader.uniforms.uNoiseMap = { value: noiseTexture };
shader.uniforms.uWet = sharedUniforms.uWet;
shader.uniforms.uDirtColor = sharedUniforms.uDirtColor;
shader.uniforms.uDirt3D = sharedUniforms.uDirt3D;
shader.uniforms.uWet3D = sharedUniforms.uWet3D;
shader.uniforms.uDirtMin = sharedUniforms.uDirtMin;
shader.uniforms.uDirtInvSize = sharedUniforms.uDirtInvSize;
shader.uniforms.uFurLen = sharedUniforms.uFurLen;
shader.uniforms.uFlutter = sharedUniforms.uFlutter;
shader.uniforms.uTime = sharedUniforms.uTime;
shader.uniforms.uHitLocal = sharedUniforms.uHitLocal;
shader.uniforms.uPushDir = sharedUniforms.uPushDir;
shader.uniforms.uPushAmt = sharedUniforms.uPushAmt;
shader.uniforms.uHeadZ = sharedUniforms.uHeadZ;
shader.uniforms.uEyeA = sharedUniforms.uEyeA;
shader.uniforms.uEyeB = sharedUniforms.uEyeB;
shader.uniforms.uPaw0 = sharedUniforms.uPaw0;
shader.uniforms.uPaw1 = sharedUniforms.uPaw1;
shader.uniforms.uPaw2 = sharedUniforms.uPaw2;
shader.uniforms.uPaw3 = sharedUniforms.uPaw3;
shader.vertexShader = shader.vertexShader
.replace('#include <common>', '#include <common>\nvarying vec3 vLocalPos;\nvarying vec2 vShellUv;\nuniform float uShellT;\nuniform float uFurLen;\nuniform float uFlutter;\nuniform float uTime;\nuniform vec2 uHeadZ;\nuniform vec3 uHitLocal;\nuniform vec3 uPushDir;\nuniform float uPushAmt;\nuniform vec3 uEyeA;\nuniform vec3 uEyeB;\nuniform vec2 uPaw0;\nuniform vec2 uPaw1;\nuniform vec2 uPaw2;\nuniform vec2 uPaw3;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vLocalPos = position;
vShellUv = uv;`)
        .replace('#include <skinning_vertex>', `#include <skinning_vertex>
          {
            // 壳层外扩必须在蒙皮之后做：begin_vertex 时 transformed 还是绑定姿态，
            // 在那里沿法线外扩会被 skinning 再转一次方向（腿抬起时毛会歪）。
            // 这里 transformed 已是当前姿态的本地坐标，objectNormal 也已蒙皮，
            // 沿它外扩才是正确的毛尖方向；vLocalPos 仍是绑定姿态坐标，
            // 脸部掩码和污渍采样用的都是它，和 CPU 端一致。
            // 脸部毛长约为身体的四成：有一点毛茸茸，但比身上短、五官仍清楚
            float furMask = mix( 0.42, 1.0, 1.0 - smoothstep( uHeadZ.x, uHeadZ.y, vLocalPos.z ) );
            // 眼睛周围一小圈完全不长毛：眼球半径 0.068，内圈 0.075 内长度归零，
            // 到 0.135 平滑恢复，避免绒毛糊住、挡住眼睛显得诡异
            float eyeDist = min( distance( vLocalPos, uEyeA ), distance( vLocalPos, uEyeB ) );
            float eyeMask = smoothstep( 0.075, 0.135, eyeDist );
            // 脚底板梅花肉垫无毛区：只压平四只脚底板正中肉垫区的壳层毛发，保留脚掌外圈一圈蓬松白毛包边
            float pawD = min(
              min( length( vLocalPos.xz - uPaw0 ), length( vLocalPos.xz - uPaw1 ) ),
              min( length( vLocalPos.xz - uPaw2 ), length( vLocalPos.xz - uPaw3 ) )
            );
            float soleZone = 1.0 - smoothstep( -0.858, -0.836, vLocalPos.y );
            float pawMask = mix( 1.0, smoothstep( 0.048, 0.072, pawD ), soleZone );
            // 嘴唇内缘无长毛掩码：上唇底面法线朝下，若不压短毛长，张嘴时壳层毛束会挂进嘴缝里挡住舌头
            float lipBox = ( 1.0 - smoothstep( 0.070, 0.105, abs( vLocalPos.x ) ) )
                         * smoothstep( 0.71, 0.75, vLocalPos.z )
                         * ( 1.0 - smoothstep( 0.875, 0.905, vLocalPos.z ) )
                         * ( 1.0 - smoothstep( 0.012, 0.036, abs( vLocalPos.y - 0.390 ) ) );
            furMask *= eyeMask * pawMask * ( 1.0 - 0.85 * lipBox );
            // 工具作用点附近：毛发被压伏（press）并顺受力方向倒伏（pushT），
            // 吹风时同处的飘动也更强（flutter 乘 hitFall 加成）
            float hitFall = exp( -pow( distance( vLocalPos, uHitLocal ) / 0.34, 2.0 ) );
            float flutter = sin( uTime * 34.0 + vLocalPos.x * 40.0 + vLocalPos.y * 30.0 ) * 0.006 * uFlutter * ( 1.0 + hitFall * 2.2 );
            float press = 1.0 - 0.5 * uPushAmt * hitFall;
            transformed += objectNormal * ( ( uShellT * uFurLen + flutter ) * furMask * press );
            vec3 pushT = uPushDir - objectNormal * dot( uPushDir, objectNormal );
            transformed += pushT * ( uPushAmt * hitFall * ( 0.008 + uShellT * 0.045 ) * furMask );
}`);
shader.uniforms.uEyeA = sharedUniforms.uEyeA;
shader.uniforms.uEyeB = sharedUniforms.uEyeB;
shader.fragmentShader = shader.fragmentShader
.replace('#include <common>', '#include <common>\nvarying vec3 vLocalPos;\nvarying vec2 vShellUv;\nuniform float uShellT;\nuniform float uWet;\nuniform highp sampler2D uFurMap;\nuniform highp sampler2D uNoiseMap;\nuniform vec3 uDirtColor;\nuniform highp sampler3D uDirt3D;\nuniform highp sampler3D uWet3D;\nuniform vec3 uDirtMin;\nuniform vec3 uDirtInvSize;\nuniform vec2 uHeadZ;\nuniform vec3 uEyeA;\nuniform vec3 uEyeB;\nuniform vec2 uPaw0;\nuniform vec2 uPaw1;\nuniform vec2 uPaw2;\nuniform vec2 uPaw3;')
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
          {
            // 边缘绒光（fresnel rim）：轮廓处毛尖透光，湿透时仍留柔和亮边避免剪影发黑
            float wetRim = texture2D( uWet3D, ( vLocalPos - uDirtMin ) * uDirtInvSize ).r;
            vec3 rimViewDir = normalize( vViewPosition );
            float rimFres = pow( 1.0 - abs( dot( normalize( normal ), rimViewDir ) ), 3.0 );
            float rimAmt = rimFres * mix( 0.06, 0.5, uShellT ) * ( 1.0 - wetRim * 0.45 );
            totalEmissiveRadiance += diffuseColor.rgb * rimAmt;
}`)
        .replace('#include <map_fragment>', `
          {
            // 眼周无毛区：壳层片元直接丢弃，和顶点 furMask 归零双保险，眼睛周围干干净净
            float eyeDistF = min( distance( vLocalPos, uEyeA ), distance( vLocalPos, uEyeB ) );
            if ( eyeDistF < 0.088 ) discard;
            // 脚底板梅花肉垫核心区清毛：躺下露出脚底板时粉色嫩肉干干净净、不被毛发盖住
            float pawDF = min(
              min( length( vLocalPos.xz - uPaw0 ), length( vLocalPos.xz - uPaw1 ) ),
              min( length( vLocalPos.xz - uPaw2 ), length( vLocalPos.xz - uPaw3 ) )
            );
            if ( vLocalPos.y < -0.858 && pawDF < 0.056 ) discard;
            float soleEdge = ( 1.0 - smoothstep( -0.856, -0.812, vLocalPos.y ) ) * ( 1.0 - smoothstep( 0.060, 0.105, pawDF ) );
            // 脸上也长毛（长度在顶点阶段已按 furMask 压短），不再整片 discard
            // 毛色取自模型 diffuse 贴图（mint 的毛色在贴图里，不在顶点色里）
            vec3 furCol = texture2D( uFurMap, vShellUv ).rgb;
            furCol = mix( furCol, vec3( 0.76, 0.60, 0.46 ), soleEdge * 0.85 );
            float strand = texture2D( uNoiseMap, vShellUv * 8.0 ).r;
            if ( strand < mix( 0.28, 0.80, uShellT ) ) discard;
            float dirtA = texture2D( uDirt3D, ( vLocalPos - uDirtMin ) * uDirtInvSize ).r;
            dirtA = pow( dirtA, 0.68 ) * ( 1.0 - soleEdge * 0.92 );
            diffuseColor.rgb = furCol * mix( 0.86, 1.08, uShellT );
            diffuseColor.rgb = mix( diffuseColor.rgb, uDirtColor, dirtA * 0.92 );
            // 湿透态改柔和浅灰，擦干半白，吹干后恢复干净雪白
            float wetA = texture2D( uWet3D, ( vLocalPos - uDirtMin ) * uDirtInvSize ).r;
            diffuseColor.rgb *= mix( 1.0, 0.78, wetA );
            diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.95, 0.97, 1.0 ), wetA * 0.42 );
}`);
};
}
return {
sharedUniforms, bindGrids, setToolForce, update,
makeFurNoiseTexture, patchBaseFur, patchShell, furLengthForWet,
get wetSmooth() { return wetSmooth;},
};
}

return {FUR_LEN_DRY,FUR_LEN_WET,createFur};
})();
const __m_dirt=(()=>{
const { VoxelGrid, boundsFromGeometry, buildSurfaceMask, fbm, vnoise, smoothstep, byteOf } = __m_grid;
function createDirt() {
let grid = null;
let bounds = null;
let furVertCount = 0;
let furPositions = null;
let initialDirtSum = 1;
let cleanliness = 0;
let surfaceIndices = null;
function init(geometry, vertCountOrIndices, positions) {
bounds = boundsFromGeometry(geometry);
grid = new VoxelGrid(bounds);
const surf = buildSurfaceMask(geometry, bounds, grid.res);
surfaceIndices = surf.indices;
furVertCount = typeof vertCountOrIndices === 'number'
? vertCountOrIndices
: (vertCountOrIndices ? vertCountOrIndices.length : 0);
furPositions = positions;
}
function generate() {
if (!grid) return 0;
const seed = 7.31;
const R = grid.res, R2 = R * R;
const dirtMinV = bounds.min, dirtSizeV = bounds.size;
grid.dataF.fill(0);
grid.dataB.fill(0);
if (surfaceIndices) {
for (let m = 0; m < surfaceIndices.length; m++) {
const idx = surfaceIndices[m];
const ix = idx % R;
const iy = ((idx / R) | 0) % R;
const iz = (idx / R2) | 0;
const pz = dirtMinV.z + (iz + 0.5) / R * dirtSizeV.z;
const py = dirtMinV.y + (iy + 0.5) / R * dirtSizeV.y;
const ny = (py - dirtMinV.y) / dirtSizeV.y;
const px = dirtMinV.x + (ix + 0.5) / R * dirtSizeV.x;
const dEyeL = Math.hypot(px + 0.1286, py - 0.6271, pz - 0.6860);
const dEyeR = Math.hypot(px - 0.1200, py - 0.6279, pz - 0.6854);
const eyeKeep = smoothstep(0.095, 0.165, Math.min(dEyeL, dEyeR));
const noseKeep = 1 - smoothstep(0.78, 0.87, pz) * 0.92;
const pawD = Math.min(
Math.hypot(px - 0.240, pz - 0.352),
Math.hypot(px + 0.242, pz - 0.348),
Math.hypot(px - 0.233, pz + 0.786),
Math.hypot(px + 0.231, pz + 0.787)
);
const soleMask = (1 - smoothstep(-0.858, -0.818, py)) * (1 - smoothstep(0.062, 0.098, pawD));
const pawSoleKeep = 1 - soleMask * 0.96;
const faceMask = eyeKeep * noseKeep * pawSoleKeep;
const lowBoost = 1 - smoothstep(0.06, 0.48, ny);
const chestWhiteBoost = (pz > 0.18 && pz < 0.60 && py < 0.34) ? 0.22 : 0;
const nLarge = fbm(px * 3.1 + seed, py * 3.1 + seed * 0.7, pz * 3.1 - seed);
const nMid = fbm(px * 7.2 - seed, py * 7.2, pz * 7.2 + seed);
const nFine = fbm(px * 13.5 + seed * 1.7, py * 13.5, pz * 13.5 - seed * 0.5);
const nSpeck = vnoise(px * 22.0 - seed, py * 22.0 + seed, pz * 22.0);
let d = smoothstep(0.32, 0.49, nLarge) * 1.0;
d = Math.max(d, smoothstep(0.38, 0.55, nMid) * 0.95);
d = Math.max(d, smoothstep(0.46, 0.63, nFine) * 0.88);
d = Math.max(d, smoothstep(0.64, 0.79, nSpeck) * 0.78);
d = Math.min(1.0, d + lowBoost * smoothstep(0.40, 0.58, nMid) * 0.46 + lowBoost * smoothstep(0.52, 0.68, nFine) * 0.32 + chestWhiteBoost * smoothstep(0.34, 0.54, nMid));
d *= faceMask;
grid.dataF[idx] = d;
grid.dataB[idx] = byteOf(d);
}
}
grid.flushTexture();
let sum = 0;
for (let i = 0; i < furVertCount; i++) {
const o = i * 3;
sum += grid.sample(furPositions[o], furPositions[o + 1], furPositions[o + 2]);
}
initialDirtSum = Math.max(sum, 0.001);
cleanliness = 0;
return cleanliness;
}
function refresh() {
if (!grid) return cleanliness;
grid.flushTexture();
let sum = 0;
for (let i = 0; i < furVertCount; i++) {
const o = i * 3;
sum += grid.sample(furPositions[o], furPositions[o + 1], furPositions[o + 2]);
}
cleanliness = THREE.MathUtils.clamp(1 - sum / initialDirtSum, 0, 1);
return cleanliness;
}
function eraseAt(localPoint, radius, strength) {
if (!grid) return;
grid.modifySphere(localPoint, radius, (before, fall) => {
if (before <= 0) return null;
return before * (1 - strength * (0.35 + 0.65 * fall));
});
}
return {
init, generate, refresh, eraseAt,
get grid() { return grid;},
get bounds() { return bounds;},
get surfaceIndices() { return surfaceIndices;},
get dirty() { return!!(grid && grid.dirty);},
get cleanliness() { return cleanliness;},
};
}

return {createDirt};
})();
const __m_wetness=(()=>{
const { VoxelGrid, zoneOf, byteOf } = __m_grid;
const WET_HALF = 0.48;
const ZONE_WET_DONE = { 2: 0.62, 3: 0.16};
const ZONE_NEED = 3;
function createWetness() {
let grid = null;
let furVertCount = 0;
let furPositions = null;
let vertZones = null;
const zoneCounts = new Int32Array(4);
let surfaceIndices = null;
let wet = 0;
const zoneWetAvg = { front: 0, right: 0, back: 0, left: 0 };
const ZONE_NAMES = ['front', 'right', 'back', 'left'];
function init(bounds, vertCountOrIndices, positions, surfIndices = null) {
grid = new VoxelGrid(bounds);
furVertCount = typeof vertCountOrIndices === 'number'
? vertCountOrIndices
: (vertCountOrIndices ? vertCountOrIndices.length : 0);
furPositions = positions;
surfaceIndices = surfIndices;
vertZones = new Uint8Array(furVertCount);
zoneCounts.fill(0);
const tmp = { x: 0, z: 0 };
for (let i = 0; i < furVertCount; i++) {
tmp.x = positions[i * 3];
tmp.z = positions[i * 3 + 2];
const zk = zoneOf(tmp);
const zi = zk === 'front' ? 0 : zk === 'right' ? 1 : zk === 'back' ? 2 : 3;
vertZones[i] = zi;
zoneCounts[zi]++;
}
}
function sampleLocal(px, py, pz) {
return grid ? grid.sample(px, py, pz) : 0;
}
function evaporate(amount) {
if (!grid || amount <= 0) return;
const dataF = grid.dataF, dataB = grid.dataB;
let touched = false;
if (surfaceIndices) {
for (let m = 0; m < surfaceIndices.length; m++) {
const idx = surfaceIndices[m];
const before = dataF[idx];
if (before <= 0) continue;
const nv = before > amount ? before - amount : 0;
dataF[idx] = nv;
dataB[idx] = byteOf(nv);
touched = true;
}
} else {
for (let idx = 0; idx < dataF.length; idx++) {
const before = dataF[idx];
if (before <= 0) continue;
const nv = before > amount ? before - amount : 0;
dataF[idx] = nv;
dataB[idx] = byteOf(nv);
touched = true;
}
}
if (touched) grid.dirty = true;
}
const zoneSums = new Float64Array(4);
function computeStats() {
if (!grid || !furPositions || !vertZones) return;
let sum = 0;
zoneSums.fill(0);
for (let i = 0; i < furVertCount; i++) {
const o = i * 3;
const w = grid.sample(furPositions[o], furPositions[o + 1], furPositions[o + 2]);
sum += w;
zoneSums[vertZones[i]] += w;
}
const cnt = Math.max(furVertCount, 1);
wet = THREE.MathUtils.clamp(sum / cnt, 0, 1);
for (let z = 0; z < 4; z++) {
zoneWetAvg[ZONE_NAMES[z]] = zoneCounts[z] ? zoneSums[z] / zoneCounts[z] : 0;
}
}
function refresh() {
if (!grid) return wet;
grid.flushTexture();
computeStats();
return wet;
}
function fill(value) {
if (!grid) return wet;
grid.fill(value);
computeStats();
return wet;
}
function modifyAt(localPoint, radius, strength, mode, floor) {
if (!grid) return;
grid.modifySphere(localPoint, radius, (before, fall) => {
const k = strength * (0.35 + 0.65 * fall);
if (mode === 'add') {
if (before >= 1) return null;
return before + (1 - before) * k;
}
if (before <= floor) return null;
return floor + (before - floor) * (1 - k);
});
}
function zonesDone(step) {
const lim = ZONE_WET_DONE[step];
return ['front', 'right', 'back', 'left'].filter((k) => zoneWetAvg[k] <= lim).length;
}
function stepFrac(step, gateAvg, startAvg) {
const span = startAvg - gateAvg;
const avgFrac = span <= 0.001
? (wet <= gateAvg ? 1 : 0)
: THREE.MathUtils.clamp((startAvg - wet) / span, 0, 1);
const zoneVals = ['front', 'right', 'back', 'left'].map((k) => zoneWetAvg[k]).sort((a, b) => a - b);
const thirdDriest = zoneVals[ZONE_NEED - 1];
const zoneSpan = startAvg - ZONE_WET_DONE[step];
const zoneFracWet = zoneSpan <= 0.001
? (thirdDriest <= ZONE_WET_DONE[step] ? 1 : 0)
: THREE.MathUtils.clamp((startAvg - thirdDriest) / zoneSpan, 0, 1);
return Math.min(avgFrac, zoneFracWet);
}
return {
init, fill, refresh, modifyAt, evaporate, sampleLocal, zonesDone, stepFrac,
get grid() { return grid;},
get dirty() { return!!(grid && grid.dirty);},
get wet() { return wet;},
get zoneWetAvg() { return zoneWetAvg;},
};
}

return {WET_HALF,ZONE_WET_DONE,ZONE_NEED,createWetness};
})();
const __m_actions=(()=>{
const { smoothstep } = __m_grid;
const LIE_ANIM_CONFIG = {
crouchDuration: 0.5,
rollDuration: 0.6,
standBraceDuration: 0.35,
standUpperLegDelay: 0.12,
standRollUpDuration: 0.45,
standPushUpDuration: 0.40,
proneOffsetY: -0.40,
rollAxis: 'z',
rollAngleDeg: 85,
legFoldAngle: 65,
upperLegRelaxAngle: 25,
headDropAngle: 15,
lowerFrontTuckAngle: 12,
upperFrontForwardOffset: 20,
upperFrontLiftOffset: 7
};
const BONE_MAP = {
root: 'Root',
pelvis: 'Hips',
spine: ['Spine', 'Chest'],
neck: 'Neck',
head: 'Head',
ears: {
L: { base: 'EarL', tip: 'EarTipL' },
R: { base: 'EarR', tip: 'EarTipR' },
},
legs: {
L: {
front: ['FrontThighL', 'FrontShinL', 'FrontPawL'],
rear: ['RearThighL', 'RearShinL', 'RearPawL'],
},
R: {
front: ['FrontThighR', 'FrontShinR', 'FrontPawR'],
rear: ['RearThighR', 'RearShinR', 'RearPawR'],
},
},
tail: ['Tail1', 'Tail2', 'Tail3'],
};
const DEG2RAD = Math.PI / 180;
function easeInOut(x) {
const t = THREE.MathUtils.clamp(x, 0, 1);
return 0.5 - 0.5 * Math.cos(t * Math.PI);
}
function createActions({ state, model, now }) {
let lieDownAt = -1;
let lieDuration = 13;
let lieLandAt = -1;
let standLandAt = -1;
let phase = 'idle';
let phaseStartAt = -1;
let standFromCrouch = 1;
let standFromRoll = 1;
let curCrouchP = 0;
let curRollP = 0;
let standStage1P = 0;
let standLowerBraceP = 0;
let standUpperBraceP = 0;
let standStage2Raw = 0;
let standRollUpP = 0;
let standStage3Raw = 0;
let standPushUpP = 0;
let poseBlend = 0;
let poseApplied = false;
const _savedQuats = new Map();
const _savedRootPos = new THREE.Vector3();
let rootPosSaved = false;
const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
const _rootEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const _qDelta = new THREE.Quaternion();
const _qTarget = new THREE.Quaternion();
const _poseBuf = {};
function resetStandProgress() {
standStage1P = 0;
standLowerBraceP = 0;
standUpperBraceP = 0;
standStage2Raw = 0;
standRollUpP = 0;
standStage3Raw = 0;
standPushUpP = 0;
}
function resetPose() {
lieDownAt = -1;
lieLandAt = -1;
standLandAt = -1;
phase = 'idle';
phaseStartAt = -1;
standFromCrouch = 1;
standFromRoll = 1;
curCrouchP = 0;
curRollP = 0;
resetStandProgress();
poseBlend = 0;
}
let bonesLogged = false;
function resolveBoneKey(name) {
if (!model.bones) return null;
if (model.bones.has(name)) return name;
const stripped = name.replace(/\./g, '');
if (model.bones.has(stripped)) return stripped;
return null;
}
function logBoneBindingsOnce() {
if (bonesLogged || !model.bones || model.bones.size === 0) return;
bonesLogged = true;
const allBones = Array.from(model.bones.keys());
const legBones = {
frontL: BONE_MAP.legs.L.front.map((n) => model.bones.get(resolveBoneKey(n)) || null),
frontR: BONE_MAP.legs.R.front.map((n) => model.bones.get(resolveBoneKey(n)) || null),
rearL:  BONE_MAP.legs.L.rear.map((n) => model.bones.get(resolveBoneKey(n)) || null),
rearR:  BONE_MAP.legs.R.rear.map((n) => model.bones.get(resolveBoneKey(n)) || null),
};
console.info('[LieSide] Skeleton Bone names:', allBones);
console.info('[LieSide] Leg bones resolved:', legBones);
}
function reactBelly(t) {
if (state.lying || state.gettingUp || state.mode === 'showcase') return;
if (model.currentAnimName !== 'Idle') return;
logBoneBindingsOnce();
state.lying = true;
state.gettingUp = false;
lieDownAt = t;
lieLandAt = -1;
lieDuration = 12 + Math.random() * 4;
phase = 'lying';
phaseStartAt = t;
resetStandProgress();
}
function startGetUp() {
if (!state.lying) return;
state.lying = false;
state.gettingUp = true;
phase = 'standingUp';
phaseStartAt = now();
standFromCrouch = curCrouchP;
standFromRoll = curRollP;
resetStandProgress();
}
function headLead(t) {
if (state.gettingUp && phase === 'standingUp' && phaseStartAt >= 0) {
const liftIn = standFromRoll > 0.05 ? standStage1P : Math.min(1, (t - phaseStartAt) / 0.18);
const rollHold = 1 - 0.45 * standRollUpP;
const pushOut = 1 - standPushUpP;
return -0.20 * standFromRoll * liftIn * rollHold * pushOut;
}
return 0;
}
function update(t) {
if (state.mode === 'showcase') {
if (state.lying || state.gettingUp || phase !== 'idle') {
state.lying = false;
state.gettingUp = false;
resetPose();
}
return;
}
const crouchDur = Math.max(0.05, LIE_ANIM_CONFIG.crouchDuration);
const rollDur = Math.max(0.05, LIE_ANIM_CONFIG.rollDuration);
if (state.lying && phase === 'lying') {
const elapsed = Math.max(0, t - phaseStartAt);
curCrouchP = THREE.MathUtils.clamp(elapsed / crouchDur, 0, 1);
const rollStart = crouchDur * 0.70;
curRollP = THREE.MathUtils.clamp((elapsed - rollStart) / rollDur, 0, 1);
if (lieLandAt < 0 && elapsed >= rollStart + rollDur) {
lieLandAt = t;
}
if (lieDownAt >= 0 && t - lieDownAt >= lieDuration) {
startGetUp();
}
poseBlend = Math.max(curCrouchP, curRollP);
} else if (state.gettingUp && phase === 'standingUp') {
const elapsed = Math.max(0, t - phaseStartAt);
const cfgBraceDur = Math.max(0.08, LIE_ANIM_CONFIG.standBraceDuration);
const cfgDelay = THREE.MathUtils.clamp(LIE_ANIM_CONFIG.standUpperLegDelay, 0, Math.max(0, cfgBraceDur - 0.06));
const cfgRollUpDur = Math.max(0.08, LIE_ANIM_CONFIG.standRollUpDuration);
const cfgPushUpDur = Math.max(0.08, LIE_ANIM_CONFIG.standPushUpDuration);
const braceDur = cfgBraceDur * standFromRoll;
const upperDelay = cfgDelay * standFromRoll;
const rollUpDur = cfgRollUpDur * standFromRoll;
const pushUpDur = cfgPushUpDur * Math.max(0.25, standFromCrouch);
const stage2Start = braceDur * 0.78;
const stage3Start = stage2Start + rollUpDur * 0.76;
if (braceDur > 1e-4) {
const lowerSpan = Math.max(0.05, braceDur - upperDelay * 0.5);
const upperSpan = Math.max(0.05, braceDur - upperDelay);
standLowerBraceP = easeInOut(elapsed / lowerSpan);
standUpperBraceP = easeInOut((elapsed - upperDelay) / upperSpan);
standStage1P = easeInOut(elapsed / braceDur);
} else {
standLowerBraceP = 1;
standUpperBraceP = 1;
standStage1P = 1;
}
if (rollUpDur > 1e-4) {
standStage2Raw = THREE.MathUtils.clamp((elapsed - stage2Start) / rollUpDur, 0, 1);
standRollUpP = easeInOut(standStage2Raw);
} else {
standStage2Raw = 1;
standRollUpP = 1;
}
standStage3Raw = THREE.MathUtils.clamp((elapsed - stage3Start) / pushUpDur, 0, 1);
standPushUpP = easeInOut(standStage3Raw);
curRollP = standFromRoll * (1 - standRollUpP) * (1 - standPushUpP);
curCrouchP = standFromCrouch * (1 - standPushUpP);
const startWeight = Math.max(standFromCrouch, standFromRoll);
poseBlend = startWeight * (1 - 0.18 * standRollUpP) * (1 - standPushUpP);
if (elapsed >= stage3Start + pushUpDur) {
curRollP = 0;
curCrouchP = 0;
resetStandProgress();
poseBlend = 0;
state.gettingUp = false;
phase = 'idle';
phaseStartAt = -1;
standLandAt = t;
}
} else {
curCrouchP = 0;
curRollP = 0;
resetStandProgress();
poseBlend = 0;
}
}
function blendBoneFromRest(name, rx, ry, rz, blendWeight) {
const key = resolveBoneKey(name);
const bone = key ? model.bones.get(key) : null;
const rest = key ? model.restPose.get(key) : null;
if (!bone || !rest) return;
if (!_savedQuats.has(bone)) {
_savedQuats.set(bone, bone.quaternion.clone());
} else {
_savedQuats.get(bone).copy(bone.quaternion);
}
_euler.set(rx, ry, rz);
_qDelta.setFromEuler(_euler);
_qTarget.copy(rest.quaternion).multiply(_qDelta);
bone.quaternion.slerp(_qTarget, blendWeight);
}
function computeLiePoseTargets(crouchP, rollP, t, breathScale, out) {
const lerp = THREE.MathUtils.lerp;
const crouchEase = easeInOut(crouchP);
const legCrouch = Math.sin(crouchP * Math.PI * 0.5);
const rootDrop = Math.pow(crouchEase, 1.9);
const rollEase = easeInOut(rollP);
const uRelax = smoothstep(0.35, 1.0, rollEase);
const lRelax = smoothstep(0.58, 1.0, rollEase);
const rollWave = Math.sin(rollEase * Math.PI);
const headRollEase = smoothstep(0.12, 1.0, rollEase);
const rollRad = LIE_ANIM_CONFIG.rollAngleDeg * DEG2RAD;
const rollSign = Math.sign(rollRad) || 1;
const foldRad = LIE_ANIM_CONFIG.legFoldAngle * DEG2RAD;
const relaxRad = LIE_ANIM_CONFIG.upperLegRelaxAngle * DEG2RAD;
const headDropRad = LIE_ANIM_CONFIG.headDropAngle * DEG2RAD;
const lowerTuckRad = LIE_ANIM_CONFIG.lowerFrontTuckAngle * DEG2RAD;
const upperFwdRad = LIE_ANIM_CONFIG.upperFrontForwardOffset * DEG2RAD;
const upperLiftRad = LIE_ANIM_CONFIG.upperFrontLiftOffset * DEG2RAD;
const settle = smoothstep(0.65, 1.0, rollEase) * breathScale;
const br = Math.sin(t * 1.8) * settle;
const brLag = Math.sin(t * 1.8 - 0.55) * settle;
const wag = Math.sin(t * 2.9) * settle;
const rollSettle = 0.18 * smoothstep(0.15, 1.0, rollEase);
const sideSettle = -0.06 * smoothstep(0.35, 1.0, rollEase);
out.masterWeight = crouchEase;
out.legWeight = legCrouch;
out.rootOffsetY = LIE_ANIM_CONFIG.proneOffsetY * (0.82 * rootDrop + rollSettle) + sideSettle;
out.rootRoll = rollRad * rollEase;
const lieTwist = -rollSign * 0.12 * rollWave;
out.pelvisX = 0.03;
out.pelvisZ = -0.02 * rollSign * rollEase;
out.spine0X = 0.06;
out.spine0Y = lieTwist;
out.spine0Z = -0.04 * rollSign * rollEase;
out.spine1X = 0.06;
out.spine1Y = 0.04 * rollSign * rollEase + lieTwist;
out.spine1Z = -0.04 * rollSign * rollEase;
out.uFTx = lerp(-1.10 * foldRad, -0.95 * relaxRad - upperFwdRad, uRelax);
out.uFTz = rollSign * (0.72 * relaxRad - upperLiftRad) * uRelax;
out.uFSx = lerp(2.05 * foldRad, 2.65 * relaxRad, uRelax) + 0.024 * br;
out.uFSz = rollSign * 0.05 * uRelax;
out.uFPx = lerp(0.45 * foldRad, 1.95 * relaxRad, uRelax) + 0.034 * brLag;
out.uFPz = rollSign * 0.08 * uRelax;
out.lFTx = lerp(-1.10 * foldRad, -0.58 * foldRad + lowerTuckRad, lRelax);
out.lFTz = -rollSign * (0.16 * relaxRad * lRelax + 0.42 * rollWave);
out.lFSx = lerp(2.05 * foldRad, 1.05 * foldRad + 0.35 * lowerTuckRad, lRelax) + 0.014 * br;
out.lFPx = lerp(0.45 * foldRad, 1.35 * relaxRad, lRelax);
out.uRTx = lerp(-1.10 * foldRad, -1.35 * relaxRad, uRelax);
out.uRTz = rollSign * 0.52 * relaxRad * uRelax;
out.uRSx = lerp(2.05 * foldRad, 2.45 * relaxRad, uRelax) + 0.022 * br;
out.uRSz = rollSign * 0.05 * uRelax;
out.uRPx = lerp(0.40 * foldRad, -0.55 * relaxRad, uRelax) + 0.026 * brLag;
out.uRPz = rollSign * 0.06 * uRelax;
out.lRTx = lerp(-1.10 * foldRad, -0.52 * foldRad, lRelax);
out.lRTz = -rollSign * (0.18 * relaxRad * lRelax + 0.38 * rollWave);
out.lRSx = lerp(2.05 * foldRad, 0.95 * foldRad, lRelax);
out.lRPx = lerp(0.40 * foldRad, -0.35 * relaxRad, lRelax);
out.headPitch = lerp(0.55 * headDropRad, 0.25 * headDropRad, headRollEase);
out.headSideYaw = -rollSign * 0.55 * headDropRad * headRollEase;
out.headSideRoll = rollSign * 0.45 * headDropRad * headRollEase;
out.uEarBaseX = 0.08 * headRollEase;
out.uEarBaseZ = rollSign * 0.14 * headRollEase;
out.uEarTipX = 0.05 * headRollEase;
out.uEarTipZ = rollSign * 0.12 * headRollEase;
out.lEarBaseX = 0.04 * headRollEase;
out.lEarBaseZ = -rollSign * 0.26 * headRollEase;
out.tail0X = -1.32 * rollEase;
out.tail0Z = rollSign * 0.08 * rollEase;
out.tail1X = -0.42 * rollEase;
out.tail1Y = 0.05 * wag;
out.tail1Z = rollSign * 0.11 * wag;
out.tail2X = -0.06 * rollEase;
out.tail2Y = 0.07 * wag;
out.tail2Z = rollSign * 0.15 * Math.sin(t * 2.9 - 0.45) * settle;
return out;
}
function applyPose(t, _dt) {
poseApplied = false;
rootPosSaved = false;
if (!model.bones || model.bones.size === 0 || !model.restPose || model.restPose.size === 0) return;
if (poseBlend < 0.0005 && phase === 'idle') return;
const lerp = THREE.MathUtils.lerp;
const rollRad = LIE_ANIM_CONFIG.rollAngleDeg * DEG2RAD;
const rollSign = Math.sign(rollRad) || 1;
const rollAxis = LIE_ANIM_CONFIG.rollAxis === 'x' || LIE_ANIM_CONFIG.rollAxis === 'y'
? LIE_ANIM_CONFIG.rollAxis
: 'z';
const foldRad = LIE_ANIM_CONFIG.legFoldAngle * DEG2RAD;
const headDropRad = LIE_ANIM_CONFIG.headDropAngle * DEG2RAD;
const upperKey = rollSign >= 0 ? 'L' : 'R';
const lowerKey = rollSign >= 0 ? 'R' : 'L';
const upperLegs = BONE_MAP.legs[upperKey];
const lowerLegs = BONE_MAP.legs[lowerKey];
const upperEar = BONE_MAP.ears[upperKey];
const lowerEar = BONE_MAP.ears[lowerKey];
let masterWeight, legWeight, rootOffsetY, rootRoll;
let pelvisX, pelvisZ, spine0X, spine0Y, spine0Z, spine1X, spine1Y, spine1Z;
let uFTx, uFTz, uFSx, uFSz, uFPx, uFPz, lFTx, lFTz, lFSx, lFPx;
let uRTx, uRTz, uRSx, uRSz, uRPx, uRPz, lRTx, lRTz, lRSx, lRPx;
let neckX, neckY, neckZ, headX, headY, headZ;
let uEarBaseX, uEarBaseZ, uEarTipX, uEarTipZ, lEarBaseX, lEarBaseZ;
let tail0X, tail0Z, tail1X, tail1Y, tail1Z, tail2X, tail2Y, tail2Z;
if (phase === 'standingUp' && state.gettingUp) {
const base = computeLiePoseTargets(
standFromCrouch,
standFromRoll,
t,
(1 - standStage1P) * (1 - standRollUpP),
_poseBuf
);
const rf = standFromRoll;
const pLow1 = standLowerBraceP;
const pUp1 = standUpperBraceP;
const s1 = standStage1P;
const s2 = standRollUpP;
const s3 = standPushUpP;
const rollWave2 = Math.sin(standStage2Raw * Math.PI) * rf;
const idleFade = 1 - smoothstep(0.65, 1.0, s3);
masterWeight = base.masterWeight * idleFade;
legWeight = base.legWeight * idleFade;
if (masterWeight < 0.0005 && legWeight < 0.0005) return;
const yStage1 = lerp(base.rootOffsetY, base.rootOffsetY + 0.018 * rf, pLow1);
const frontPropY = lerp(base.rootOffsetY, 0.475 * LIE_ANIM_CONFIG.proneOffsetY, rf);
const yStage2 = lerp(yStage1, frontPropY, Math.pow(s2, 0.65));
rootOffsetY = lerp(yStage2, 0, Math.pow(s3, 0.90));
const rStage1 = lerp(base.rootRoll, base.rootRoll * 0.96, pUp1 * rf);
rootRoll = lerp(rStage1, 0, s2) * (1 - s3);
const twist2 = -rollSign * 0.18 * rollWave2;
pelvisX = lerp(lerp(base.pelvisX, lerp(base.pelvisX, -0.15, rf), s2), 0, s3);
pelvisZ = lerp(base.pelvisZ, 0, s2) * (1 - s3);
spine0X = lerp(lerp(base.spine0X, lerp(base.spine0X, -0.05, rf), s2), 0, s3);
spine0Y = lerp(base.spine0Y, 0, s2) * (1 - s3) + twist2;
spine0Z = lerp(base.spine0Z, 0, s2) * (1 - s3);
spine1X = lerp(lerp(base.spine1X, lerp(base.spine1X, -0.03, rf), s2), 0, s3);
spine1Y = lerp(base.spine1Y, 0, s2) * (1 - s3) + twist2;
spine1Z = lerp(base.spine1Z, 0, s2) * (1 - s3);
const fShinUnfold = Math.pow(s3, 1.32);
const lFTx1 = lerp(base.lFTx, lerp(base.lFTx, -0.72 * foldRad, rf), pLow1);
const lFTz1 = lerp(base.lFTz, lerp(base.lFTz, -rollSign * 0.04, rf), pLow1);
const lFSx1 = lerp(base.lFSx, lerp(base.lFSx, 1.28 * foldRad, rf), pLow1);
const lFPx1 = lerp(base.lFPx, lerp(base.lFPx, -0.12, rf), pLow1);
lFTx = lerp(lerp(lFTx1, lerp(base.lFTx, -0.58 * foldRad, rf), s2), 0, s3) - 0.58 * foldRad * rollWave2;
lFTz = lerp(lFTz1, 0, s2) * (1 - s3) - rollSign * 0.36 * rollWave2;
lFSx = lerp(lerp(lFSx1, lerp(base.lFSx, 1.10 * foldRad, rf), s2), 0, fShinUnfold) + 1.05 * foldRad * rollWave2;
lFPx = lerp(lerp(lFPx1, lerp(base.lFPx, -0.42 * foldRad, rf), s2), 0, s3) - 0.15 * rollWave2;
const uFTx1 = lerp(base.uFTx, lerp(base.uFTx, -0.95 * foldRad, rf), pUp1);
const uFTz1 = lerp(base.uFTz, lerp(base.uFTz, rollSign * 0.36, rf), pUp1);
const uFSx1 = lerp(base.uFSx, lerp(base.uFSx, 1.18 * foldRad, rf), pUp1);
const uFSz1 = lerp(base.uFSz, 0, pUp1);
const uFPx1 = lerp(base.uFPx, lerp(base.uFPx, -0.15, rf), pUp1);
const uFPz1 = lerp(base.uFPz, 0, pUp1);
uFTx = lerp(lerp(uFTx1, lerp(base.uFTx, -0.60 * foldRad, rf), s2), 0, s3) - 0.30 * foldRad * rollWave2;
uFTz = lerp(uFTz1, 0, s2) * (1 - s3) - rollSign * 0.10 * rollWave2;
uFSx = lerp(lerp(uFSx1, lerp(base.uFSx, 1.10 * foldRad, rf), s2), 0, fShinUnfold) + 0.55 * foldRad * rollWave2;
uFSz = lerp(uFSz1, 0, s2) * (1 - s3);
uFPx = lerp(lerp(uFPx1, lerp(base.uFPx, -0.42 * foldRad, rf), s2), 0, s3) - 0.10 * rollWave2;
uFPz = lerp(uFPz1, 0, s2) * (1 - s3);
const pushKick = Math.sin(standStage3Raw * Math.PI) * standFromCrouch;
const rShinUnfold = Math.pow(s3, 1.42);
const uRTx2 = lerp(base.uRTx, lerp(base.uRTx, -0.96 * foldRad, rf), s2);
const uRSx2 = lerp(base.uRSx, lerp(base.uRSx, 1.68 * foldRad, rf), s2);
const uRPx2 = lerp(base.uRPx, lerp(base.uRPx, -0.64 * foldRad, rf), s2);
uRTx = lerp(uRTx2, 0, s3) - 0.35 * foldRad * rollWave2 + 0.14 * pushKick;
uRTz = lerp(base.uRTz, 0, s2) * (1 - s3);
uRSx = lerp(uRSx2, 0, rShinUnfold) + 0.65 * foldRad * rollWave2;
uRSz = lerp(base.uRSz, 0, s2) * (1 - s3);
uRPx = lerp(uRPx2, 0, s3) + 0.18 * pushKick;
uRPz = lerp(base.uRPz, 0, s2) * (1 - s3);
const lRTx2 = lerp(base.lRTx, lerp(base.lRTx, -0.94 * foldRad, rf), s2);
const lRSx2 = lerp(base.lRSx, lerp(base.lRSx, 1.66 * foldRad, rf), s2);
const lRPx2 = lerp(base.lRPx, lerp(base.lRPx, -0.64 * foldRad, rf), s2);
lRTx = lerp(lRTx2, 0, s3) - 0.48 * foldRad * rollWave2 + 0.14 * pushKick;
lRTz = lerp(base.lRTz, 0, s2) * (1 - s3) - rollSign * 0.28 * rollWave2;
lRSx = lerp(lRSx2, 0, rShinUnfold) + 0.90 * foldRad * rollWave2;
lRPx = lerp(lRPx2, 0, s3) + 0.18 * pushKick;
const sideHeadFade = (1 - 0.28 * s1) * (1 - s2) * (1 - s3);
const pitchStage2 = lerp(base.headPitch, 0.16 * headDropRad * rf, s2);
neckX = lerp(pitchStage2, 0, s3);
neckY = base.headSideYaw * sideHeadFade;
neckZ = base.headSideRoll * sideHeadFade;
headX = neckX;
headY = neckY;
headZ = neckZ;
const earFade = (1 - 0.85 * s2) * (1 - s3);
uEarBaseX = base.uEarBaseX * earFade;
uEarBaseZ = base.uEarBaseZ * earFade;
uEarTipX = base.uEarTipX * earFade;
uEarTipZ = base.uEarTipZ * earFade;
lEarBaseX = base.lEarBaseX * earFade;
lEarBaseZ = base.lEarBaseZ * earFade;
const tailFade = (1 - 0.7 * s2) * (1 - s3);
tail0X = base.tail0X * tailFade;
tail0Z = base.tail0Z * tailFade;
tail1X = base.tail1X * tailFade;
tail1Y = base.tail1Y * tailFade;
tail1Z = base.tail1Z * tailFade;
tail2X = base.tail2X * tailFade;
tail2Y = base.tail2Y * tailFade;
tail2Z = base.tail2Z * tailFade;
} else {
const p = computeLiePoseTargets(curCrouchP, curRollP, t, state.lying ? 1 : 0.25, _poseBuf);
masterWeight = p.masterWeight;
legWeight = p.legWeight;
if (masterWeight < 0.0005 && legWeight < 0.0005) return;
rootOffsetY = p.rootOffsetY;
rootRoll = p.rootRoll;
pelvisX = p.pelvisX;
pelvisZ = p.pelvisZ;
spine0X = p.spine0X;
spine0Y = p.spine0Y;
spine0Z = p.spine0Z;
spine1X = p.spine1X;
spine1Y = p.spine1Y;
spine1Z = p.spine1Z;
uFTx = p.uFTx; uFTz = p.uFTz; uFSx = p.uFSx; uFSz = p.uFSz; uFPx = p.uFPx; uFPz = p.uFPz;
lFTx = p.lFTx; lFTz = p.lFTz; lFSx = p.lFSx; lFPx = p.lFPx;
uRTx = p.uRTx; uRTz = p.uRTz; uRSx = p.uRSx; uRSz = p.uRSz; uRPx = p.uRPx; uRPz = p.uRPz;
lRTx = p.lRTx; lRTz = p.lRTz; lRSx = p.lRSx; lRPx = p.lRPx;
neckX = p.headPitch; neckY = p.headSideYaw; neckZ = p.headSideRoll;
headX = p.headPitch; headY = p.headSideYaw; headZ = p.headSideRoll;
uEarBaseX = p.uEarBaseX; uEarBaseZ = p.uEarBaseZ;
uEarTipX = p.uEarTipX;   uEarTipZ = p.uEarTipZ;
lEarBaseX = p.lEarBaseX; lEarBaseZ = p.lEarBaseZ;
tail0X = p.tail0X; tail0Z = p.tail0Z;
tail1X = p.tail1X; tail1Y = p.tail1Y; tail1Z = p.tail1Z;
tail2X = p.tail2X; tail2Y = p.tail2Y; tail2Z = p.tail2Z;
}
poseApplied = true;
const rootBone = model.bones.get(BONE_MAP.root);
const rootRest = model.restPose.get(BONE_MAP.root);
if (rootBone && rootRest) {
_savedRootPos.copy(rootBone.position);
rootPosSaved = true;
if (!_savedQuats.has(rootBone)) {
_savedQuats.set(rootBone, rootBone.quaternion.clone());
} else {
_savedQuats.get(rootBone).copy(rootBone.quaternion);
}
const targetRootY = rootRest.position.y + rootOffsetY;
rootBone.position.y = lerp(_savedRootPos.y, targetRootY, masterWeight);
_rootEuler.set(0, 0, 0);
_rootEuler[rollAxis] = rootRoll;
_qDelta.setFromEuler(_rootEuler);
_qTarget.copy(rootRest.quaternion).multiply(_qDelta);
rootBone.quaternion.slerp(_qTarget, masterWeight);
}
blendBoneFromRest(BONE_MAP.pelvis, pelvisX, 0, pelvisZ, masterWeight);
blendBoneFromRest(BONE_MAP.spine[0], spine0X, spine0Y, spine0Z, masterWeight);
blendBoneFromRest(BONE_MAP.spine[1], spine1X, spine1Y, spine1Z, masterWeight);
blendBoneFromRest(upperLegs.front[0], uFTx, 0, uFTz, legWeight);
blendBoneFromRest(upperLegs.front[1], uFSx, 0, uFSz, legWeight);
blendBoneFromRest(upperLegs.front[2], uFPx, 0, uFPz, legWeight);
blendBoneFromRest(lowerLegs.front[0], lFTx, 0, lFTz, legWeight);
blendBoneFromRest(lowerLegs.front[1], lFSx, 0, 0, legWeight);
blendBoneFromRest(lowerLegs.front[2], lFPx, 0, 0, legWeight);
blendBoneFromRest(upperLegs.rear[0], uRTx, 0, uRTz, legWeight);
blendBoneFromRest(upperLegs.rear[1], uRSx, 0, uRSz, legWeight);
blendBoneFromRest(upperLegs.rear[2], uRPx, 0, uRPz, legWeight);
blendBoneFromRest(lowerLegs.rear[0], lRTx, 0, lRTz, legWeight);
blendBoneFromRest(lowerLegs.rear[1], lRSx, 0, 0, legWeight);
blendBoneFromRest(lowerLegs.rear[2], lRPx, 0, 0, legWeight);
blendBoneFromRest(BONE_MAP.neck, neckX, neckY, neckZ, masterWeight);
blendBoneFromRest(BONE_MAP.head, headX, headY, headZ, masterWeight);
blendBoneFromRest(upperEar.base, uEarBaseX, 0, uEarBaseZ, masterWeight);
blendBoneFromRest(upperEar.tip,  uEarTipX,  0, uEarTipZ,  masterWeight);
blendBoneFromRest(lowerEar.base, lEarBaseX, 0, lEarBaseZ, masterWeight);
blendBoneFromRest(BONE_MAP.tail[0], tail0X, 0, tail0Z, masterWeight);
blendBoneFromRest(BONE_MAP.tail[1], tail1X, tail1Y, tail1Z, masterWeight);
blendBoneFromRest(BONE_MAP.tail[2], tail2X, tail2Y, tail2Z, masterWeight);
}
function restorePose() {
if (!poseApplied) return;
if (rootPosSaved) {
const rootBone = model.bones && model.bones.get(BONE_MAP.root);
if (rootBone) rootBone.position.copy(_savedRootPos);
rootPosSaved = false;
}
for (const [bone, q] of _savedQuats.entries()) {
bone.quaternion.copy(q);
}
poseApplied = false;
}
function weightOffset(t) {
let settleY = 0, settleRoll = 0;
if (lieLandAt >= 0) {
const st = t - lieLandAt;
if (st < 1.1) {
const d = Math.exp(-3.4 * st);
settleY += -0.014 * d * Math.cos(st * 13);
settleRoll += 0.022 * d * Math.sin(st * 11);
}
}
if (standLandAt >= 0) {
const st = t - standLandAt;
if (st < 1.1) {
const d = Math.exp(-3.6 * st);
settleY += 0.012 * d * Math.cos(st * 15);
settleRoll += 0.016 * d * Math.sin(st * 12);
}
}
return { dip: 0, y: settleY, rotX: 0, rotZ: settleRoll };
}
function handleAnimFinished(e) {
if (model.celebrateQueue.length) {
model.playAnim(model.celebrateQueue.shift(), 0.25);
} else if (e.action === model.animActions.Bark || e.action === model.animActions.HappyJump) {
if (state.mode !== 'showcase') model.playAnim('Idle', 0.4);
}
}
return {
reactBelly, startGetUp, resetPose, update, applyPose, restorePose,
headLead, weightOffset, handleAnimFinished,
get poseBlend() { return poseBlend; },
};
}

return {createActions};
})();
const __m_dynamics=(()=>{
const { smoothstep } = __m_grid;
const EAR_CENTERS = {
L: new THREE.Vector3( 0.26, 0.44, 0.51),
R: new THREE.Vector3(-0.26, 0.44, 0.51),
};
const EAR_BONES = {
L: { base: 'EarL', tip: 'EarTipL', sideSign:  1 },
R: { base: 'EarR', tip: 'EarTipR', sideSign: -1 },
};
const TAIL_BONES = ['Tail1', 'Tail2', 'Tail3'];
function createDynamics({ state, model }) {
const _savedQuats = new Map();
const _euler = new THREE.Euler(0, 0, 0, 'XYZ');
const _qDelta = new THREE.Quaternion();
const _qTarget = new THREE.Quaternion();
const _tmpV = new THREE.Vector3();
let applied = false;
function makeEarState() {
return {
lift: 0, velLift: 0, targetLift: 0,
back: 0, velBack: 0, targetBack: 0,
tipLift: 0, velTipLift: 0,
tipBack: 0, velTipBack: 0,
flutterEnv: 0,
flutterPhase: Math.random() * Math.PI * 2,
flutterKind: 'none',
lastHitAt: -10,
};
}
const ears = { L: makeEarState(), R: makeEarState() };
let happyUntil = -1;
let happyAmt = 0;
let wagPhase = 0;
let lastLookYaw = 0;
function reset() {
happyUntil = -1;
happyAmt = 0;
for (const side of ['L', 'R']) {
const e = ears[side];
e.lift = e.velLift = e.targetLift = 0;
e.back = e.velBack = e.targetBack = 0;
e.tipLift = e.velTipLift = e.tipBack = e.velTipBack = 0;
e.flutterEnv = 0;
e.flutterKind = 'none';
e.lastHitAt = -10;
}
}
function triggerHappyTail(now) {
if (state.lying || state.gettingUp) return;
happyUntil = Math.max(happyUntil, now + 3.2);
}
function sustainHappyTail(now) {
if (state.lying || state.gettingUp) return;
if (happyAmt > 0.15 || now < happyUntil) {
happyUntil = Math.max(happyUntil, now + 2.6);
}
}
function cancelHappyTail() {
happyUntil = -1;
}
function applyToolImpulse({ now, local, pushDirLocal, step, mode }) {
if (!local) return;
const isWind = mode === 'wash' && step === 3;
const isWater = mode === 'wash' && step === 1;
const isBrush = mode === 'pet' || (mode === 'wash' && step === 2);
const reach = isWind ? 0.54 : (isWater ? 0.44 : 0.38);
for (const side of ['L', 'R']) {
const center = EAR_CENTERS[side];
const dist = _tmpV.copy(local).distanceTo(center);
if (dist >= reach) continue;
const prox = smoothstep(reach, 0.10, dist);
const e = ears[side];
const sgn = EAR_BONES[side].sideSign;
const px = pushDirLocal ? pushDirLocal.x : 0;
const py = pushDirLocal ? pushDirLocal.y : 0;
const pz = pushDirLocal ? pushDirLocal.z : 0;
e.lastHitAt = now;
if (isWind) {
const dirOut = THREE.MathUtils.clamp(px * sgn * 0.22 + py * 0.16, -0.06, 0.24);
e.targetLift = Math.max(e.targetLift, (0.58 + dirOut) * prox);
e.targetBack = THREE.MathUtils.clamp((0.26 - pz * 0.30) * prox, -0.22, 0.52);
e.flutterEnv = Math.max(e.flutterEnv, Math.min(1, 0.42 + prox * 0.85));
e.flutterKind = 'wind';
} else if (isWater) {
const dirOut = THREE.MathUtils.clamp(px * sgn * 0.20 + Math.abs(py) * 0.10, -0.04, 0.22);
e.targetLift = Math.max(e.targetLift, (0.42 + dirOut) * prox);
e.targetBack = THREE.MathUtils.clamp((0.30 - pz * 0.36) * prox, -0.22, 0.50);
e.flutterEnv = Math.max(e.flutterEnv, Math.min(1, 0.32 + prox * 0.72));
e.flutterKind = 'water';
} else if (isBrush) {
e.targetLift = Math.max(e.targetLift, (0.28 + Math.max(0, px * sgn) * 0.18) * prox);
e.targetBack = THREE.MathUtils.clamp((-pz * 0.26 + 0.10) * prox, -0.20, 0.34);
e.flutterEnv = Math.max(e.flutterEnv, prox * 0.28);
e.flutterKind = 'brush';
}
}
}
function snapshotBone(bone) {
if (!_savedQuats.has(bone)) {
_savedQuats.set(bone, bone.quaternion.clone());
} else {
_savedQuats.get(bone).copy(bone.quaternion);
}
}
function stepSpring(pos, vel, target, stiffness, damping, dt) {
const acc = (target - pos) * stiffness - vel * damping;
const nextVel = vel + acc * dt;
const nextPos = pos + nextVel * dt;
return [nextPos, nextVel];
}
function update({ now, dt, poseBlend = 0, lookYaw = 0 }) {
applied = false;
if (!model.bones || model.bones.size === 0 || !model.restPose || model.restPose.size === 0) return;
const safeDt = Math.min(Math.max(dt, 0.001), 0.04);
const yawVel = THREE.MathUtils.clamp((lookYaw - lastLookYaw) / safeDt, -4, 4);
lastLookYaw = lookYaw;
const earLayerScale = 1 - 0.35 * poseBlend;
for (const side of ['L', 'R']) {
const cfg = EAR_BONES[side];
const e = ears[side];
const baseBone = model.bones.get(cfg.base);
const tipBone = model.bones.get(cfg.tip);
if (!baseBone || !tipBone) continue;
const activeHit = (now - e.lastHitAt) < 0.11;
if (!activeHit) {
const decay = Math.exp(-safeDt * 12);
e.targetLift *= decay;
e.targetBack *= decay;
e.flutterEnv *= Math.exp(-safeDt * (e.flutterKind === 'wind' ? 4.8 : 6.2));
if (e.flutterEnv < 0.005) {
e.flutterEnv = 0;
e.flutterKind = 'none';
}
}
const phaseOff = side === 'L' ? 0 : 0.85;
const ambientLift = (0.075 + 0.042 * Math.sin(now * 1.85 + phaseOff) + 0.018 * Math.sin(now * 3.1 + phaseOff * 2.0) + 0.055 * happyAmt) * (1 - poseBlend);
const ambientBack = (0.022 * Math.sin(now * 1.45 + phaseOff + 0.6)) * (1 - poseBlend);
const headInertia = THREE.MathUtils.clamp(-yawVel * cfg.sideSign * 0.085, -0.14, 0.22) * (1 - poseBlend);
const isWind = e.flutterKind === 'wind';
const isWater = e.flutterKind === 'water';
const stiff = isWind ? 34 : (isWater ? 24 : 26);
const damp = isWind ? 6.2 : (isWater ? 5.2 : 5.6);
[e.lift, e.velLift] = stepSpring(e.lift, e.velLift, e.targetLift + ambientLift + Math.max(0, headInertia), stiff, damp, safeDt);
[e.back, e.velBack] = stepSpring(e.back, e.velBack, e.targetBack + ambientBack + headInertia * 0.65, stiff * 0.9, damp, safeDt);
[e.tipLift, e.velTipLift] = stepSpring(e.tipLift, e.velTipLift, e.lift * 0.92, 20, 4.4, safeDt);
[e.tipBack, e.velTipBack] = stepSpring(e.tipBack, e.velTipBack, e.back * 1.05, 18, 4.4, safeDt);
const flutterFreq = isWind ? 102 : (isWater ? 62 : 30);
e.flutterPhase += safeDt * flutterFreq;
const f1 = Math.sin(e.flutterPhase);
const f2 = Math.sin(e.flutterPhase * 1.63 + 1.1);
const fTip = Math.sin(e.flutterPhase - 0.85);
const fTip2 = Math.sin(e.flutterPhase * 1.63 + 0.25);
const baseFlutAmp = isWind ? 0.13 : (isWater ? 0.08 : 0.025);
const tipFlutAmp = isWind ? 0.26 : (isWater ? 0.16 : 0.055);
const baseLift = THREE.MathUtils.clamp((e.lift + (f1 * 0.72 + f2 * 0.28) * baseFlutAmp * e.flutterEnv) * earLayerScale, -0.04, 0.76);
const baseBack = THREE.MathUtils.clamp((e.back + f2 * baseFlutAmp * 0.55 * e.flutterEnv) * earLayerScale, -0.28, 0.62);
const tipLift = THREE.MathUtils.clamp((e.tipLift * 0.52 + (fTip * 0.7 + fTip2 * 0.3) * tipFlutAmp * e.flutterEnv) * earLayerScale, -0.10, 0.68);
const tipBack = THREE.MathUtils.clamp((e.tipBack * 0.48 + fTip2 * tipFlutAmp * 0.5 * e.flutterEnv) * earLayerScale, -0.28, 0.56);
if (Math.abs(baseLift) > 0.0005 || Math.abs(baseBack) > 0.0005) {
snapshotBone(baseBone);
_euler.set(baseBack, 0, -cfg.sideSign * baseLift);
_qDelta.setFromEuler(_euler);
baseBone.quaternion.multiply(_qDelta);
applied = true;
}
if (Math.abs(tipLift) > 0.0005 || Math.abs(tipBack) > 0.0005) {
snapshotBone(tipBone);
_euler.set(tipBack, 0, -cfg.sideSign * tipLift);
_qDelta.setFromEuler(_euler);
tipBone.quaternion.multiply(_qDelta);
applied = true;
}
}
const isLyingOrRising = state.lying || state.gettingUp || poseBlend > 0.02;
if (isLyingOrRising) {
happyUntil = -1;
}
const wantHappy = (!isLyingOrRising && now < happyUntil) ? 1 : 0;
const happySpeed = isLyingOrRising ? 11.0 : (wantHappy > happyAmt ? 6.8 : 2.2);
happyAmt += (wantHappy - happyAmt) * (1 - Math.exp(-safeDt * happySpeed));
if (happyAmt < 0.002 && wantHappy === 0) happyAmt = 0;
const curWagFreq = THREE.MathUtils.lerp(3.4, 9.6, happyAmt);
wagPhase = (wagPhase + safeDt * curWagFreq) % (Math.PI * 200);
const showcaseMute = (state.mode === 'photo' || (state.mode === 'showcase' && now >= happyUntil && happyAmt < 0.02)) ? 0 : 1;
const tailWeight = (1 - poseBlend) * showcaseMute;
if (tailWeight > 0.001) {
const h = smoothstep(0, 1, happyAmt);
const pitch1 = THREE.MathUtils.lerp(-1.64, -0.18, h);
const pitch2 = THREE.MathUtils.lerp(-0.74,  0.06, h);
const pitch3 = THREE.MathUtils.lerp(-0.08,  0.10, h);
const amp1 = THREE.MathUtils.lerp(0.11, 0.22, h);
const amp2 = THREE.MathUtils.lerp(0.16, 0.28, h);
const amp3 = THREE.MathUtils.lerp(0.21, 0.34, h);
const wag1 = Math.sin(wagPhase) * amp1;
const wag2 = Math.sin(wagPhase - 0.55) * amp2;
const wag3 = Math.sin(wagPhase - 1.08) * amp3;
const pitches = [pitch1, pitch2, pitch3];
const wags = [wag1, wag2, wag3];
for (let i = 0; i < TAIL_BONES.length; i++) {
const name = TAIL_BONES[i];
const bone = model.bones.get(name);
const rest = model.restPose.get(name);
if (!bone || !rest) continue;
snapshotBone(bone);
_euler.set(pitches[i], 0, wags[i]);
_qDelta.setFromEuler(_euler);
_qTarget.copy(rest.quaternion).multiply(_qDelta);
bone.quaternion.slerp(_qTarget, tailWeight);
applied = true;
}
}
}
function restorePose() {
if (!applied) return;
for (const [bone, q] of _savedQuats.entries()) {
bone.quaternion.copy(q);
}
applied = false;
}
return {
reset,
triggerHappyTail,
sustainHappyTail,
cancelHappyTail,
applyToolImpulse,
update,
restorePose,
get happyAmt() { return happyAmt; },
get earState() {
return {
L: { lift: ears.L.lift, back: ears.L.back, flutter: ears.L.flutterEnv, kind: ears.L.flutterKind },
R: { lift: ears.R.lift, back: ears.R.back, flutter: ears.R.flutterEnv, kind: ears.R.flutterKind },
};
},
};
}

return {createDynamics};
})();
const __m_input=(()=>{
const { bindLocalFromHit } = __m_grid;
function createInput({ canvas, camera, sceneApi, model, state, onHit, onMiss, onBlink, onGestureEnd}) {
const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
let lastLocal = null;
let pendingHit = false;
function setNDC(e) {
const r = canvas.getBoundingClientRect();
const touchLiftPx = e.pointerType === 'touch' ? Math.min(72, Math.max(48, r.height * 0.085)) : 0;
const adjY = e.clientY - touchLiftPx;
pointerNDC.x = ((e.clientX - r.left) / r.width) * 2 - 1;
pointerNDC.y = -((adjY - r.top) / r.height) * 2 + 1;
}
function raycastDog() {
raycaster.setFromCamera(pointerNDC, camera);
const dogMesh = model.dogMesh;
if (!dogMesh) return null;
const hits = raycaster.intersectObject(dogMesh, false);
return hits.length ? hits[0] : null;
}
const activePointers = new Set();
let scrubPointerId = null;
function resetPointerState() {
activePointers.clear();
scrubPointerId = null;
pendingHit = false;
lastLocal = null;
state.scrubbing = false;
state.petting = false;
onGestureEnd();
sceneApi.resetControls();
}
window.addEventListener('pointerdown', (e) => {
if (e.isPrimary && activePointers.size > 0) resetPointerState();
}, true);
window.addEventListener('blur', () => { if (activePointers.size > 0) resetPointerState(); });
window.addEventListener('pagehide', () => { if (activePointers.size > 0) resetPointerState(); });
document.addEventListener('visibilitychange', () => {
if (activePointers.size > 0) resetPointerState();
});
window.addEventListener('touchcancel', () => {
if (activePointers.size > 0) resetPointerState();
}, { passive: true });
canvas.addEventListener('pointerdown', (e) => {
if (e.pointerType === 'mouse' && e.button !== 0) return;
activePointers.add(e.pointerId);
setNDC(e);
onBlink();
if (state.mode === 'showcase' || state.mode === 'photo') return;
if (activePointers.size >= 2) {
state.scrubbing = false;
state.petting = false;
scrubPointerId = null;
pendingHit = false;
lastLocal = null;
onGestureEnd();
sceneApi.controls.enabled = true;
return;
}
state.scrubbing = true;
scrubPointerId = e.pointerId;
if (e.pointerType !== 'touch') sceneApi.controls.enabled = false;
try { canvas.setPointerCapture(e.pointerId); } catch (_) {   }
const hit = raycastDog();
if (hit) {
lastLocal = bindLocalFromHit(hit, model.dogMesh);
if (state.mode === 'pet') state.petting = true;
const nl = onHit(hit, lastLocal);
if (nl) lastLocal = nl;
} else {
lastLocal = null;
state.petting = false;
if (onMiss) onMiss(raycaster);
}
});
canvas.addEventListener('pointermove', (e) => {
if (!state.scrubbing || e.pointerId !== scrubPointerId) return;
setNDC(e);
pendingHit = true;
});
function endScrub() {
state.scrubbing = false;
state.petting = false;
scrubPointerId = null;
pendingHit = false;
sceneApi.controls.enabled = true;
lastLocal = null;
onGestureEnd();
}
function onPointerEnd(e) {
if (!activePointers.has(e.pointerId)) return;
activePointers.delete(e.pointerId);
endScrub();
}
window.addEventListener('pointerup', onPointerEnd);
window.addEventListener('pointercancel', onPointerEnd);
canvas.addEventListener('lostpointercapture', (e) => {
if (!activePointers.has(e.pointerId)) return;
activePointers.delete(e.pointerId);
if (activePointers.size === 0) resetPointerState();
else endScrub();
});
function processPending() {
if (!state.scrubbing || !pendingHit) return;
pendingHit = false;
const hit = raycastDog();
if (hit) {
if (state.mode === 'pet') state.petting = true;
const nl = onHit(hit, lastLocal);
if (nl) lastLocal = nl;
} else {
lastLocal = null;
state.petting = false;
if (onMiss) onMiss(raycaster);
}
}
return {
processPending, raycastDog,
get activePointerCount() { return activePointers.size;},
};
}

return {createInput};
})();
const __m_gaze=(()=>{
const { smoothstep } = __m_grid;
const { playBark } = __m_audio;
function createGaze({ state, camera, model}) {
const _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const eyeCtl = {
amt: 0,
nextBlinkAt: 2.5,
blinkStart: -1,
faceCloseUntil: -1,
faceHold: false,
happyClose: false,
faceBobStart: -1,
faceLiftStart: -1,
barkStart: -1,
barkCount: 1,
barkPeak: 0.34,
howlStart: -1,
howlDur: 2.35,
jawOpen: 0,
lookYaw: 0, lookPitch: 0,
targetYaw: 0, targetPitch: 0,
};
const _neckBaseQ = new THREE.Quaternion();
const _headBaseQ = new THREE.Quaternion();
const _jawBaseQ = new THREE.Quaternion();
let gazeApplied = false;
let jawApplied = false;
const _qYaw = new THREE.Quaternion(), _qPitch = new THREE.Quaternion();
const _qWorldDelta = new THREE.Quaternion(), _qLocalDelta = new THREE.Quaternion();
const _qParent = new THREE.Quaternion(), _qParentInv = new THREE.Quaternion();
const _qJaw = new THREE.Quaternion();
const _axisUp = new THREE.Vector3(0, 1, 0);
const _axisLocalX = new THREE.Vector3(1, 0, 0);
const _pitchAxis = new THREE.Vector3(1, 0, 0);
function applyWorldDelta(bone, yawA, pitchA) {
if (!bone || (Math.abs(yawA) < 0.0004 && Math.abs(pitchA) < 0.0004)) return;
_qYaw.setFromAxisAngle(_axisUp, yawA);
_qPitch.setFromAxisAngle(_pitchAxis, pitchA);
_qWorldDelta.multiplyQuaternions(_qYaw, _qPitch);
bone.parent.getWorldQuaternion(_qParent);
_qParentInv.copy(_qParent).invert();
_qLocalDelta.multiplyQuaternions(_qParentInv, _qWorldDelta).multiply(_qParent);
bone.quaternion.premultiply(_qLocalDelta);
}
const BLINK_DUR = 0.22;
function triggerBlink(now) {
if (eyeCtl.blinkStart < 0) eyeCtl.blinkStart = now;
}
function updateEyes(now, dt, eyeGroups, closedEyeGroups) {
if (now >= eyeCtl.nextBlinkAt) {
triggerBlink(now);
eyeCtl.nextBlinkAt = now + 2.2 + Math.random() * 2.8;
}
let target = 0;
if (eyeCtl.happyClose || eyeCtl.faceHold) target = 1;
else if (now < eyeCtl.faceCloseUntil) target = 1;
else if (eyeCtl.blinkStart >= 0) {
const p = (now - eyeCtl.blinkStart) / BLINK_DUR;
if (p >= 1) eyeCtl.blinkStart = -1;
else target = Math.sin(p * Math.PI);
}
const speed = target > eyeCtl.amt ? 15 : 11;
eyeCtl.amt += (target - eyeCtl.amt) * Math.min(1, dt * speed);
if (Math.abs(target - eyeCtl.amt) < 0.002) eyeCtl.amt = target;
const amt = eyeCtl.amt;
const eyeOpenFrac = 1 - smoothstep(0.0, 0.52, amt);
for (const g of eyeGroups) {
const ball = g.userData.ball, glint = g.userData.glint;
g.visible = eyeOpenFrac > 0.02;
if (ball) ball.scale.set(1, Math.max(0.01, eyeOpenFrac), Math.max(0.15, 0.35 + 0.65 * eyeOpenFrac));
if (glint) glint.visible = amt < 0.28;
}
const smileOpacity = smoothstep(0.30, 0.82, amt);
for (const g of closedEyeGroups) {
const m = g.userData.arcMat;
g.visible = smileOpacity > 0.01;
if (m) m.opacity = smileOpacity;
const sx = 0.86 + 0.14 * smileOpacity;
const sy = 0.55 + 0.45 * smileOpacity;
g.scale.set(sx, sy, 1);
}
}
let lastFaceBarkAt = -10;
function triggerBark(now, count = 1, peak = 0.44) {
eyeCtl.barkStart = now;
eyeCtl.barkCount = Math.max(1, Math.min(3, count | 0));
eyeCtl.barkPeak = peak;
}
function triggerHowl(now, dur = 2.35) {
eyeCtl.howlStart = now;
eyeCtl.howlDur = Math.max(1.2, dur);
eyeCtl.barkStart = -1;
}
function setFaceHold(holding, now = 0) {
const next = !!holding;
if (eyeCtl.faceHold && !next && now > 0) {
eyeCtl.faceCloseUntil = Math.max(eyeCtl.faceCloseUntil, now + 0.12);
}
eyeCtl.faceHold = next;
}
function reactFace(now, { allowBark = true } = {}) {
eyeCtl.faceHold = true;
const lyingNow = state.lying || state.gettingUp;
eyeCtl.faceCloseUntil = Math.max(eyeCtl.faceCloseUntil, now + (lyingNow ? 0.65 : 0.38));
if (!allowBark) return false;
if (now - lastFaceBarkAt < 1.8) return false;
lastFaceBarkAt = now;
playBark(1);
triggerBark(now, 1, 0.34);
eyeCtl.faceBobStart = now;
if (state.lying) eyeCtl.faceLiftStart = now;
return true;
}
function computeHowlEnvelope(t) {
if (eyeCtl.howlStart < 0) return 0;
const elapsed = t - eyeCtl.howlStart;
const dur = eyeCtl.howlDur;
if (elapsed < 0 || elapsed >= dur) {
if (elapsed >= dur) eyeCtl.howlStart = -1;
return 0;
}
const rise = smoothstep(0, 0.32, elapsed);
const fall = 1 - smoothstep(Math.max(0.4, dur - 0.48), dur, elapsed);
const wave = 1 + 0.05 * Math.sin(elapsed * 7.5);
return THREE.MathUtils.clamp(rise * fall * wave, 0, 1.05);
}
function computeDesiredJawOpen(t, howlEnv = 0) {
let open = 0;
if (howlEnv > 0.01) {
const vib = 0.032 * Math.sin((t - eyeCtl.howlStart) * 14.0);
open = Math.max(open, (0.37 + vib) * Math.min(1, howlEnv));
}
if (eyeCtl.barkStart >= 0) {
const elapsed = t - eyeCtl.barkStart;
const dur = 0.34, stride = 0.42;
const total = (eyeCtl.barkCount - 1) * stride + dur;
if (elapsed >= total) {
eyeCtl.barkStart = -1;
} else if (elapsed >= 0) {
const idx = Math.floor(elapsed / stride);
const localT = elapsed - idx * stride;
if (idx < eyeCtl.barkCount && localT < dur) {
const p = localT / dur;
open = Math.max(open, eyeCtl.barkPeak * Math.pow(Math.sin(p * Math.PI), 0.68));
}
}
}
if (model.currentAnimName === 'Bark' && model.currentAnimAction) {
const at = model.currentAnimAction.time;
if (at >= 0.06 && at < 0.42) {
const p = (at - 0.06) / 0.36;
open = Math.max(open, 0.46 * Math.pow(Math.sin(p * Math.PI), 0.65));
} else if (at >= 0.46 && at < 0.88) {
const p = (at - 0.46) / 0.42;
open = Math.max(open, 0.41 * Math.pow(Math.sin(p * Math.PI), 0.62));
} else if (at >= 0.88 && at < 1.92) {
const fade = 1 - smoothstep(1.55, 1.92, at);
const pant = 0.22 + 0.05 * Math.sin((at - 0.88) * 11.0);
open = Math.max(open, pant * fade);
}
}
return THREE.MathUtils.clamp(open, 0, 0.50);
}
function update({ now, dt, headLead}) {
const t = now;
const headBone = model.headBone, neckBone = model.neckBone, dogGroup = model.dogGroup;
updateEyes(t, dt, model.eyeGroups, model.closedEyeGroups);
if (headBone && neckBone) {
dogGroup.updateMatrixWorld(true);
const lyingPose = state.lying || state.gettingUp;
const gazeScale = lyingPose ? 0 : (state.mode === 'showcase' ? 0.35 : 1);
const headW = _v3.setFromMatrixPosition(headBone.matrixWorld);
const dx = camera.position.x - headW.x;
const dz = camera.position.z - headW.z;
const dy = camera.position.y - headW.y;
const rawDiff = Math.atan2(dx, dz) - dogGroup.rotation.y;
const diff = Math.atan2(Math.sin(rawDiff), Math.cos(rawDiff));
let yawAim = THREE.MathUtils.clamp(diff, -0.55, 0.55);
yawAim *= 1 - smoothstep(2.35, 2.95, Math.abs(diff));
let targetYaw = yawAim * gazeScale;
const horiz = Math.max(0.4, Math.hypot(dx, dz));
let targetPitch = THREE.MathUtils.clamp(-Math.atan2(dy, horiz) + 0.12, -0.3, 0.34) * gazeScale;
if (Math.abs(targetYaw - eyeCtl.lookYaw) < 0.01) targetYaw = eyeCtl.lookYaw;
if (Math.abs(targetPitch - eyeCtl.lookPitch) < 0.01) targetPitch = eyeCtl.lookPitch;
eyeCtl.targetYaw = targetYaw;
eyeCtl.targetPitch = targetPitch;
const kk = 1 - Math.exp(-dt * 7);
const maxStep = 1.6 * dt;
eyeCtl.lookYaw += THREE.MathUtils.clamp((targetYaw - eyeCtl.lookYaw) * kk, -maxStep, maxStep);
eyeCtl.lookPitch += THREE.MathUtils.clamp((targetPitch - eyeCtl.lookPitch) * kk, -maxStep, maxStep);
eyeCtl.lookYaw = THREE.MathUtils.clamp(eyeCtl.lookYaw, -0.58, 0.58);
eyeCtl.lookPitch = THREE.MathUtils.clamp(eyeCtl.lookPitch, -0.36, 0.4);
let bob = 0;
if (eyeCtl.faceBobStart >= 0) {
const bp = (t - eyeCtl.faceBobStart) / 0.55;
if (bp >= 1) eyeCtl.faceBobStart = -1;
else bob = Math.sin(bp * Math.PI * 2) * 0.1 * (1 - bp * 0.4);
}
let faceLift = 0;
if (eyeCtl.faceLiftStart >= 0) {
const lp = (t - eyeCtl.faceLiftStart) / 0.7;
if (lp >= 1) eyeCtl.faceLiftStart = -1;
else faceLift = -0.26 * Math.sin(lp * Math.PI);
}
_v4.setFromMatrixColumn(camera.matrixWorld, 0); _v4.y = 0;
if (_v4.lengthSq() < 0.001) _v4.set(1, 0, 0); else _v4.normalize();
_pitchAxis.copy(_v4);
_neckBaseQ.copy(neckBone.quaternion);
_headBaseQ.copy(headBone.quaternion);
gazeApplied = true;
const howlEnv = computeHowlEnvelope(t);
const desiredJaw = computeDesiredJawOpen(t, howlEnv);
const barkHeadPerk = -0.09 * desiredJaw * (1 - Math.min(1, howlEnv));
const gazeDamp = 1 - 0.85 * Math.min(1, howlEnv);
const NECK_SHARE = 0.55;
applyWorldDelta(neckBone, eyeCtl.lookYaw * NECK_SHARE * gazeDamp, eyeCtl.lookPitch * NECK_SHARE * gazeDamp);
applyWorldDelta(headBone, eyeCtl.lookYaw * (1 - NECK_SHARE) * gazeDamp, eyeCtl.lookPitch * (1 - NECK_SHARE) * gazeDamp + bob + headLead + faceLift + barkHeadPerk);
if (howlEnv > 0.001) {
_v4.set(1, 0, 0).applyQuaternion(dogGroup.quaternion);
_v4.y = 0;
if (_v4.lengthSq() < 0.001) _v4.set(1, 0, 0); else _v4.normalize();
_pitchAxis.copy(_v4);
const skyPitch = -0.66 * howlEnv;
applyWorldDelta(neckBone, 0, skyPitch * 0.55);
applyWorldDelta(headBone, 0, skyPitch * 0.45);
}
const jawBone = model.jawBone;
if (jawBone) {
const restJ = model.restPose.get('Jaw');
const restAngle = restJ ? 2 * Math.atan2(restJ.quaternion.x, restJ.quaternion.w) : 0.2496;
const curAngle = 2 * Math.atan2(jawBone.quaternion.x, jawBone.quaternion.w);
const clipOpen = Math.max(0, curAngle - restAngle);
const extraOpen = Math.max(0, desiredJaw - clipOpen);
eyeCtl.jawOpen = Math.max(clipOpen, desiredJaw);
if (extraOpen > 0.001) {
_jawBaseQ.copy(jawBone.quaternion);
jawApplied = true;
_qJaw.setFromAxisAngle(_axisLocalX, extraOpen);
jawBone.quaternion.multiply(_qJaw);
}
}
}
}
function restorePose() {
if (jawApplied && model.jawBone) {
model.jawBone.quaternion.copy(_jawBaseQ);
jawApplied = false;
}
if (gazeApplied && model.headBone && model.neckBone) {
model.neckBone.quaternion.copy(_neckBaseQ);
model.headBone.quaternion.copy(_headBaseQ);
gazeApplied = false;
}
}
return {
eyeCtl, triggerBlink, triggerBark, triggerHowl, setFaceHold, reactFace, update, restorePose,
get lookState() {
return { yaw: eyeCtl.lookYaw, pitch: eyeCtl.lookPitch, targetYaw: eyeCtl.targetYaw, targetPitch: eyeCtl.targetPitch, jawOpen: eyeCtl.jawOpen, gazeApplied, lying: state.lying, gettingUp: state.gettingUp};
},
get faceReact() { return { lastAt: lastFaceBarkAt, closeUntil: eyeCtl.faceCloseUntil, hold: eyeCtl.faceHold, liftStart: eyeCtl.faceLiftStart};},
};
}

return {createGaze};
})();
const __m_model_rig=(()=>{
const { smoothstep } = __m_grid;
const { EYES } = __m_model_parts;
function rebindEarAndTailSkeleton(gltfScene, mesh) {
const skel = mesh.skeleton;
if (!skel) return;
gltfScene.updateMatrixWorld(true);
const byName = new Map(skel.bones.map((b) => [b.name, b]));
const moveWorldPos = (name, x, y, z) => {
const bone = byName.get(name);
if (!bone || !bone.parent) return;
const childWorld = bone.children.map((ch) => ({
ch,
wp: ch.getWorldPosition(new THREE.Vector3()),
}));
bone.position.copy(bone.parent.worldToLocal(new THREE.Vector3(x, y, z)));
gltfScene.updateMatrixWorld(true);
for (const item of childWorld) {
item.ch.position.copy(bone.worldToLocal(item.wp));
}
gltfScene.updateMatrixWorld(true);
};
moveWorldPos('Tail1', 0, 0.29, -0.84);
moveWorldPos('Tail2', 0, 0.45, -0.88);
moveWorldPos('Tail3', 0, 0.66, -0.86);
moveWorldPos('EarL',     0.175, 0.635, 0.515);
moveWorldPos('EarTipL',  0.265, 0.425, 0.515);
moveWorldPos('EarR',    -0.175, 0.635, 0.515);
moveWorldPos('EarTipR', -0.265, 0.425, 0.515);
gltfScene.updateMatrixWorld(true);
const meshInv = mesh.matrixWorld.clone().invert();
for (let i = 0; i < skel.bones.length; i++) {
const b = skel.bones[i];
if (!skel.boneInverses[i]) skel.boneInverses[i] = new THREE.Matrix4();
skel.boneInverses[i].copy(b.matrixWorld).premultiply(meshInv).invert();
}
mesh.bind(skel, mesh.matrixWorld.clone());
}
function classifyLowerJawVertices(geo) {
const posA = geo.getAttribute('position');
const nrmA = geo.getAttribute('normal');
const indexA = geo.getIndex();
const count = posA.count;
const isLower = new Uint8Array(count);
if (!indexA) return isLower;
const parent = new Int32Array(count);
for (let i = 0; i < count; i++) parent[i] = i;
const find = (x) => {
while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
return x;
};
const idxArr = indexA.array;
for (let t = 0; t < idxArr.length; t += 3) {
const ra = find(idxArr[t]), rb = find(idxArr[t + 1]);
if (ra !== rb) parent[rb] = ra;
const ra2 = find(idxArr[t + 1]), rc = find(idxArr[t + 2]);
if (ra2 !== rc) parent[rc] = ra2;
}
const stats = new Map();
for (let i = 0; i < count; i++) {
const r = find(i);
let s = stats.get(r);
if (!s) {
s = { minY: 999, snoutMaxY: -999, minZ: 999, maxZ: -999, sumNY: 0, cnt: 0 };
stats.set(r, s);
}
const py = posA.getY(i), pz = posA.getZ(i);
if (py < s.minY) s.minY = py;
if (pz > 0.68 && py > s.snoutMaxY) s.snoutMaxY = py;
if (pz < s.minZ) s.minZ = pz;
if (pz > s.maxZ) s.maxZ = pz;
if (nrmA) s.sumNY += nrmA.getY(i);
s.cnt++;
}
for (let i = 0; i < count; i++) {
const s = stats.get(find(i));
const avgNY = s.sumNY / Math.max(1, s.cnt);
if (s.maxZ > 0.68 && s.snoutMaxY <= 0.408) {
if (s.minY < 0.355 || (s.minZ > 0.70 && avgNY > -0.45)) {
isLower[i] = 1;
}
}
}
return isLower;
}
function buildSpatialWeldReps(posA) {
const count = posA.count;
const rep = new Int32Array(count);
const posMap = new Map();
const OFFSET = 32768;
for (let i = 0; i < count; i++) {
const ix = Math.round(posA.getX(i) * 10000) + OFFSET;
const iy = Math.round(posA.getY(i) * 10000) + OFFSET;
const iz = Math.round(posA.getZ(i) * 10000) + OFFSET;
const k = (ix * 65536 + iy) * 65536 + iz;
let r = posMap.get(k);
if (r === undefined) { r = i; posMap.set(k, r); }
rep[i] = r;
}
return rep;
}
function classifyEarFlapVertices(posA, indexA, rep) {
const count = posA.count;
const earSide = new Int8Array(count);
if (!posA || !indexA) return earSide;
const adj = new Map();
const addEdge = (u, v) => {
if (u === v) return;
const ux = Math.abs(posA.getX(u)), vx = Math.abs(posA.getX(v));
const uy = posA.getY(u), vy = posA.getY(v);
const uz = posA.getZ(u), vz = posA.getZ(v);
if (ux <= 0.13 || vx <= 0.13 || uy <= 0.18 || vy <= 0.18 || uz <= 0.34 || vz <= 0.34 || uz >= 0.70 || vz >= 0.70) return;
let lu = adj.get(u); if (!lu) { lu = []; adj.set(u, lu); }
let lv = adj.get(v); if (!lv) { lv = []; adj.set(v, lv); }
lu.push(v); lv.push(u);
};
const arr = indexA.array;
for (let t = 0; t < arr.length; t += 3) {
const a = rep[arr[t]], b = rep[arr[t + 1]], c = rep[arr[t + 2]];
addEdge(a, b); addEdge(b, c); addEdge(c, a);
}
for (const sgn of [1, -1]) {
const vis = new Set();
const queue = [];
for (let i = 0; i < count; i++) {
if (rep[i] !== i) continue;
const ax = posA.getX(i) * sgn;
const py = posA.getY(i), pz = posA.getZ(i);
if (ax > 0.255 && py > 0.22 && py < 0.56 && pz > 0.40 && pz < 0.62) {
vis.add(i);
queue.push(i);
}
}
let head = 0;
while (head < queue.length) {
const u = queue[head++];
const nbs = adj.get(u);
if (!nbs) continue;
for (let k = 0; k < nbs.length; k++) {
const v = nbs[k];
if (vis.has(v)) continue;
const px = posA.getX(v), py = posA.getY(v), pz = posA.getZ(v);
const ax = px * sgn;
const minAx = py > 0.58 ? 0.165 : (pz > 0.57 ? 0.175 : 0.210);
if (ax <= minAx || py <= 0.21 || py >= 0.685 || pz <= 0.37 || pz >= 0.655) continue;
const dEyeL = Math.hypot(px - EYES[0].center[0], py - EYES[0].center[1], pz - EYES[0].center[2]);
const dEyeR = Math.hypot(px - EYES[1].center[0], py - EYES[1].center[1], pz - EYES[1].center[2]);
if (Math.min(dEyeL, dEyeR) < 0.135) continue;
vis.add(v);
queue.push(v);
}
}
for (let i = 0; i < count; i++) {
if (vis.has(rep[i])) earSide[i] = sgn;
}
}
return earSide;
}
function remapSkinWeights(geo, skeleton, isLowerJaw, skinRemapInfo) {
const boneNames = skeleton.bones.map((b) => b.name);
const NB = boneNames.length;
const iHead = boneNames.indexOf('Head');
const iNeck = boneNames.indexOf('Neck');
const iJaw = boneNames.indexOf('Jaw');
const iHips = boneNames.indexOf('Hips');
const iEarL = boneNames.indexOf('EarL');
const iEarTipL = boneNames.indexOf('EarTipL');
const iEarR = boneNames.indexOf('EarR');
const iEarTipR = boneNames.indexOf('EarTipR');
const iTail1 = boneNames.indexOf('Tail1');
const iTail2 = boneNames.indexOf('Tail2');
const iTail3 = boneNames.indexOf('Tail3');
if (iHead < 0 || iNeck < 0) return;
const keepEars = new Set([iEarL, iEarR, iEarTipL, iEarTipR].filter((idx) => idx >= 0));
const posA = geo.getAttribute('position');
const idxA = geo.getAttribute('skinIndex');
const wA = geo.getAttribute('skinWeight');
if (!posA || !idxA || !wA) return;
const count = posA.count;
const rep = buildSpatialWeldReps(posA);
const earSide = classifyEarFlapVertices(posA, geo.getIndex(), rep);
const W = new Float32Array(count * NB);
for (let i = 0; i < count; i++) {
for (let s = 0; s < 4; s++) {
const b = idxA.getComponent(i, s);
const w = wA.getComponent(i, s);
if (b >= 0 && b < NB && w) W[i * NB + b] += w;
}
}
const groups = new Map();
for (let i = 0; i < count; i++) {
const px = posA.getX(i), py = posA.getY(i), pz = posA.getZ(i);
let k = rep[i] * 2;
if (isLowerJaw && pz > 0.722 && py < 0.43 && Math.abs(px) < 0.105 && isLowerJaw[i]) {
k += 1;
}
let g = groups.get(k);
if (!g) { g = []; groups.set(k, g); }
g.push(i);
}
const avg = new Float32Array(NB);
for (const g of groups.values()) {
if (g.length < 2) continue;
if (skinRemapInfo) skinRemapInfo.weldedGroups++;
avg.fill(0);
const inv = 1 / g.length;
for (let j = 0; j < g.length; j++) {
const base = g[j] * NB;
for (let b = 0; b < NB; b++) avg[b] += W[base + b] * inv;
}
for (let j = 0; j < g.length; j++) {
const base = g[j] * NB;
for (let b = 0; b < NB; b++) W[base + b] = avg[b];
}
}
let backSum = 0, backN = 0;
for (let i = 0; i < count; i++) {
const base = i * NB;
const px = posA.getX(i), py = posA.getY(i), pz = posA.getZ(i);
const isLow = isLowerJaw && isLowerJaw[i] === 1;
const eSide = earSide[i];
if (isLow && pz > 0.68 && skinRemapInfo) skinRemapInfo.lowerJawVerts++;
const f = smoothstep(0.14, 0.52, pz) * smoothstep(0.02, 0.28, py);
if (f > 0.001) {
if (skinRemapInfo) skinRemapInfo.zoneVerts++;
let pool = 0;
for (let b = 0; b < NB; b++) {
if ((eSide !== 0 && keepEars.has(b)) || (b === iJaw && isLow)) continue;
pool += W[base + b];
}
if (pool > 1e-6) {
const headShare = smoothstep(0.30, 0.56, pz);
for (let b = 0; b < NB; b++) {
if ((eSide !== 0 && keepEars.has(b)) || (b === iJaw && isLow)) continue;
const target = (b === iHead ? headShare : b === iNeck ? 1 - headShare : 0) * pool;
W[base + b] += (target - W[base + b]) * f;
}
}
}
if (eSide !== 0 && iEarL >= 0 && iEarR >= 0) {
const bBase = eSide > 0 ? iEarL : iEarR;
const bTip = eSide > 0 ? iEarTipL : iEarTipR;
if (skinRemapInfo) {
if (eSide > 0) skinRemapInfo.earLVerts++; else skinRemapInfo.earRVerts++;
}
const dEyeL = Math.hypot(px - EYES[0].center[0], py - EYES[0].center[1], pz - EYES[0].center[2]);
const dEyeR = Math.hypot(px - EYES[1].center[0], py - EYES[1].center[1], pz - EYES[1].center[2]);
const eyeSafe = smoothstep(0.135, 0.175, Math.min(dEyeL, dEyeR));
const rootBlend = (1 - smoothstep(0.555, 0.675, py)) * smoothstep(0.168, 0.215, Math.abs(px)) * eyeSafe;
const tipFrac = bTip >= 0 ? (1 - smoothstep(0.32, 0.50, py)) : 0;
for (let b = 0; b < NB; b++) W[base + b] = 0;
W[base + iHead] = 1 - rootBlend;
W[base + bBase] = rootBlend * (1 - tipFrac);
if (bTip >= 0) W[base + bTip] = rootBlend * tipFrac;
} else if (keepEars.size > 0) {
let leak = 0;
for (const eb of keepEars) { leak += W[base + eb]; W[base + eb] = 0; }
if (leak > 0) W[base + iHead] += leak;
}
if (iHips >= 0 && iTail1 >= 0 && iTail2 >= 0 && iTail3 >= 0 && pz < -0.73 && Math.abs(px) < 0.125 && py > 0.22) {
const wTail = smoothstep(0.23, 0.35, py) * smoothstep(-0.73, -0.78, pz);
if (wTail > 0.001) {
if (skinRemapInfo) skinRemapInfo.tailVerts++;
const f2 = smoothstep(0.38, 0.52, py);
const f3 = smoothstep(0.59, 0.74, py);
const wT1 = wTail * (1 - f2);
const wT2 = wTail * f2 * (1 - f3);
const wT3 = wTail * f2 * f3;
let nonTail = 0;
for (let b = 0; b < NB; b++) {
if (b === iTail1 || b === iTail2 || b === iTail3) W[base + b] = 0;
else nonTail += W[base + b];
}
if (nonTail > 1e-5) {
const scale = (1 - wTail) / nonTail;
for (let b = 0; b < NB; b++) {
if (b !== iTail1 && b !== iTail2 && b !== iTail3) W[base + b] *= scale;
}
} else {
W[base + iHips] = 1 - wTail;
}
W[base + iTail1] += wT1;
W[base + iTail2] += wT2;
W[base + iTail3] += wT3;
}
}
if (iJaw >= 0 && !isLow && pz > 0.62 && W[base + iJaw] > 0) {
W[base + iHead] += W[base + iJaw];
W[base + iJaw] = 0;
}
if (iJaw >= 0 && isLow && pz > 0.66 && py < 0.425) {
let nonEarPool = 0;
for (let b = 0; b < NB; b++) if (!keepEars.has(b)) nonEarPool += W[base + b];
if (nonEarPool > 1e-6) {
const jawShare = smoothstep(0.67, 0.735, pz) * (1 - smoothstep(0.412, 0.435, py));
for (let b = 0; b < NB; b++) {
if (keepEars.has(b)) continue;
if (b === iJaw) W[base + b] = nonEarPool * jawShare;
else if (b === iHead) W[base + b] = nonEarPool * (1 - jawShare);
else W[base + b] = 0;
}
}
}
if (pz > 0.28 && pz <= 0.45 && py > 0.45 && Math.abs(px) < 0.22) {
backSum += W[base + iHead] + W[base + iNeck];
backN++;
}
}
if (backN && skinRemapInfo) skinRemapInfo.backHeadNeckW = backSum / backN;
const topB = new Int32Array(4);
const topW = new Float32Array(4);
for (let i = 0; i < count; i++) {
const base = i * NB;
topB[0] = topB[1] = topB[2] = topB[3] = 0;
topW[0] = topW[1] = topW[2] = topW[3] = 0;
for (let b = 0; b < NB; b++) {
const w = W[base + b];
if (w <= 1e-5 || w <= topW[3]) continue;
let p = 3;
while (p > 0 && w > topW[p - 1]) {
topW[p] = topW[p - 1];
topB[p] = topB[p - 1];
p--;
}
topW[p] = w;
topB[p] = b;
}
let sum = topW[0] + topW[1] + topW[2] + topW[3];
if (sum <= 0) { topB[0] = 0; topW[0] = 1; sum = 1; }
const inv = 1 / sum;
for (let s = 0; s < 4; s++) {
idxA.setComponent(i, s, topW[s] > 0 ? topB[s] : topB[0]);
wA.setComponent(i, s, topW[s] * inv);
}
}
idxA.needsUpdate = true;
wA.needsUpdate = true;
}

return {rebindEarAndTailSkeleton,classifyLowerJawVertices,remapSkinWeights};
})();
const __m_model=(()=>{
const { EYES, EYE_R, EYE_SINK, PAWS, repaintPaintedEyes, makeEyeball, makeClosedEye, makePawPadMaterials, makePawPadGroup, buildOralInterior, } = __m_model_parts;
const { rebindEarAndTailSkeleton, classifyLowerJawVertices, remapSkinWeights, } = __m_model_rig;
function createModel({ sceneApi, fur, dirt, wetness, modelUrl }) {
let dogMesh = null;
const eyeGroups = [];
const closedEyeGroups = [];
let headBone = null;
let neckBone = null;
let jawBone = null;
const bones = new Map();
const shellMeshes = [];
const dogGroup = new THREE.Group();
dogGroup.position.y = sceneApi.PLATFORM_TOP;
dogGroup.position.z = sceneApi.DOG_Z || 0;
dogGroup.rotation.y = 0.55;
sceneApi.scene.add(dogGroup);
const restPose = new Map();
let animFinishedHandler = null;
function setAnimFinishedHandler(fn) { animFinishedHandler = fn; }
let mixer = null;
let animActions = {};
let currentAnimAction = null;
let currentAnimName = 'idle';
let celebrateQueue = [];
const skinRemapInfo = {
weldedGroups: 0, zoneVerts: 0, backHeadNeckW: 0,
lowerJawVerts: 0, lipSeamEdges: 0, earLVerts: 0, earRVerts: 0, tailVerts: 0,
};
function setupAnimations(gltf) {
mixer = new THREE.AnimationMixer(gltf.scene);
const stripPosBones = new Set(['Tail1', 'Tail2', 'Tail3', 'EarL', 'EarTipL', 'EarR', 'EarTipR']);
for (const clip of gltf.animations) {
clip.tracks = clip.tracks.filter((tr) => {
if (!tr.name.endsWith('.position')) return true;
const bName = tr.name.slice(0, tr.name.length - '.position'.length);
return !stripPosBones.has(bName);
});
const action = mixer.clipAction(clip);
const loop = clip.name === 'Idle' || clip.name === 'Walk';
action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
action.clampWhenFinished = !loop;
animActions[clip.name] = action;
}
if (!animActions.Idle) throw new Error('模型里没有 Idle 动画');
mixer.addEventListener('finished', (e) => { if (animFinishedHandler) animFinishedHandler(e); });
playAnim('Idle', 0);
}
function playAnim(name, fade = 0.35) {
const next = animActions[name];
if (!next) return false;
if (currentAnimAction === next) return true;
if (name !== 'HappyJump' && name !== 'Bark') celebrateQueue = [];
if (currentAnimAction) currentAnimAction.fadeOut(fade);
next.reset().fadeIn(fade).play();
currentAnimAction = next;
currentAnimName = name;
return true;
}
const nextFrame = () => new Promise((r) => requestAnimationFrame(r));
async function fetchArrayBufferWithProgress(url, { onBytes, onRetry, expectedBytes = 1051520, maxRetries = 2, timeoutMs = 28000 } = {}) {
let lastErr = null;
for (let attempt = 0; attempt <= maxRetries; attempt++) {
if (attempt > 0) {
if (onRetry) onRetry(attempt, maxRetries);
await new Promise((r) => setTimeout(r, 700 * attempt));
}
const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : 0;
try {
const res = await fetch(url, { signal: ctrl ? ctrl.signal : undefined, cache: 'default' });
if (!res.ok) throw new Error('HTTP ' + res.status);
const headerLen = parseInt(res.headers.get('content-length') || '0', 10);
const total = headerLen > 0 ? headerLen : expectedBytes;
if (res.body && res.body.getReader) {
const reader = res.body.getReader();
const chunks = [];
let loaded = 0;
while (true) {
const { done, value } = await reader.read();
if (done) break;
chunks.push(value);
loaded += value.byteLength;
if (onBytes) onBytes(loaded, Math.max(total, loaded));
}
const merged = new Uint8Array(loaded);
let off = 0;
for (let i = 0; i < chunks.length; i++) {
merged.set(chunks[i], off);
off += chunks[i].byteLength;
}
if (timer) clearTimeout(timer);
return merged.buffer;
}
const buf = await res.arrayBuffer();
if (onBytes) onBytes(buf.byteLength, buf.byteLength);
if (timer) clearTimeout(timer);
return buf;
} catch (err) {
if (timer) clearTimeout(timer);
lastErr = err;
}
}
throw lastErr || new Error('模型下载失败');
}
async function load(onProgress) {
const report = (pct, title, sub) => { if (onProgress) onProgress(pct, title, sub); };
const loader = new GLTFLoader();
report(18, '正在接小比格来后花园洗澡…', '正在下载 3D 模型…');
const buffer = await fetchArrayBufferWithProgress(modelUrl, {
onBytes: (loaded, total) => {
const ratio = Math.min(1, loaded / Math.max(total, 1));
const pct = 18 + Math.round(ratio * 66);
const kbNow = Math.round(loaded / 1024);
const kbTot = Math.round(total / 1024);
report(pct, '正在接小比格来后花园洗澡…', `下载小比格模型 ${kbNow} KB / ${kbTot} KB`);
},
onRetry: (attempt, maxRetries) => {
report(20, '网络稍有波动，正在自动重连…', `第 ${attempt}/${maxRetries} 次重试下载小比格模型`);
},
});
report(86, '小比格到啦，正在梳毛准备…', '解析 3D 骨骼与贴图');
await nextFrame();
const gltf = await loader.parseAsync(buffer, './assets/');
gltf.scene.traverse((o) => { if (o.isMesh && !dogMesh) dogMesh = o; });
if (!dogMesh) throw new Error('模型里没找到网格');
if (!dogMesh.isSkinnedMesh || !dogMesh.skeleton) throw new Error('模型没有骨骼');
rebindEarAndTailSkeleton(gltf.scene, dogMesh);
const isLowerJaw = classifyLowerJawVertices(dogMesh.geometry);
remapSkinWeights(dogMesh.geometry, dogMesh.skeleton, isLowerJaw, skinRemapInfo);
restPose.clear();
bones.clear();
for (const bone of dogMesh.skeleton.bones) {
bones.set(bone.name, bone);
restPose.set(bone.name, {
position: bone.position.clone(),
quaternion: bone.quaternion.clone(),
scale: bone.scale.clone(),
});
}
dogMesh.castShadow = true;
dogMesh.frustumCulled = false;
const furGeo = dogMesh.geometry;
furGeo.computeBoundingBox();
const bb = furGeo.boundingBox;
const sizeY = Math.max(bb.max.y - bb.min.y, 1e-4);
const s = 1.55 / sizeY;
gltf.scene.scale.setScalar(s);
gltf.scene.position.y = -bb.min.y * s;
dogGroup.add(gltf.scene);
headBone = gltf.scene.getObjectByName('Head');
if (!headBone) throw new Error('模型里没找到 Head 骨骼');
neckBone = gltf.scene.getObjectByName('Neck');
if (!neckBone) throw new Error('模型里没找到 Neck 骨骼');
jawBone = gltf.scene.getObjectByName('Jaw');
for (const eye of EYES) {
const g = makeEyeball(eye);
gltf.scene.add(g);
eyeGroups.push(g);
const cg = makeClosedEye(eye);
gltf.scene.add(cg);
closedEyeGroups.push(cg);
}
const pawPadMats = makePawPadMaterials();
const pawPadEntries = [];
for (const paw of PAWS) {
const pg = makePawPadGroup(paw, pawPadMats);
gltf.scene.add(pg);
pawPadEntries.push({ group: pg, bone: bones.get(paw.bone) });
}
sceneApi.scene.updateMatrixWorld(true);
for (const g of eyeGroups) headBone.attach(g);
for (const g of closedEyeGroups) headBone.attach(g);
for (const entry of pawPadEntries) {
if (entry.bone) entry.bone.attach(entry.group);
}
buildOralInterior({
furGeo,
skeleton: dogMesh.skeleton,
bindMatrix: dogMesh.bindMatrix,
parentObj: dogMesh.parent,
gltfScene: gltf.scene,
headB: headBone,
jawB: jawBone,
isLowerJaw,
scene: sceneApi.scene,
skinRemapInfo,
});
setupAnimations(gltf);
report(91, '小比格到啦，正在梳毛准备…', '整理五官与毛发细节');
await nextFrame();
const furMat = Array.isArray(dogMesh.material) ? dogMesh.material[0] : dogMesh.material;
repaintPaintedEyes(furMat);
const furTexture = furMat.map;
sceneApi.setMaxAnisotropy(sceneApi.renderer.capabilities.getMaxAnisotropy());
const maxAnisotropyValue = sceneApi.maxAnisotropy;
if (furMat.map) { furMat.map.anisotropy = maxAnisotropyValue; furMat.map.needsUpdate = true; }
if (furMat.normalMap) { furMat.normalMap.anisotropy = maxAnisotropyValue; furMat.normalMap.needsUpdate = true; }
const vcount = furGeo.getAttribute('position').count;
const furPositions = furGeo.getAttribute('position').array;
dirt.init(furGeo, vcount, furPositions);
dirt.generate();
wetness.init(dirt.bounds, vcount, furPositions, dirt.surfaceIndices);
wetness.fill(0);
fur.bindGrids(dirt.grid, wetness.grid);
fur.patchBaseFur(furMat);
report(96, '马上就好啦…', '准备绒毛与阳光花园场景');
await nextFrame();
const noiseTex = fur.makeFurNoiseTexture();
for (let i = 1; i <= sceneApi.SHELL_COUNT; i++) {
const t = i / sceneApi.SHELL_COUNT;
const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95, metalness: 0 });
fur.patchShell(m, t, furTexture, noiseTex);
const shell = new THREE.SkinnedMesh(furGeo, m);
shell.bind(dogMesh.skeleton, dogMesh.bindMatrix);
shell.position.copy(dogMesh.position);
shell.quaternion.copy(dogMesh.quaternion);
shell.scale.copy(dogMesh.scale);
shell.frustumCulled = false;
dogMesh.parent.add(shell);
shellMeshes.push(shell);
}
try { sceneApi.renderer.compile(sceneApi.scene, sceneApi.camera); } catch (e) {   }
report(100, '准备完成！', '欢迎来到午后小花园');
}
return {
load, playAnim, setAnimFinishedHandler,
dogGroup, eyeGroups, closedEyeGroups, shellMeshes, restPose, bones, skinRemapInfo,
get dogMesh() { return dogMesh; },
get headBone() { return headBone; },
get neckBone() { return neckBone; },
get jawBone() { return jawBone; },
get mixer() { return mixer; },
get animActions() { return animActions; },
get currentAnimName() { return currentAnimName; },
get currentAnimAction() { return currentAnimAction; },
get celebrateQueue() { return celebrateQueue; },
set celebrateQueue(v) { celebrateQueue = v; },
};
}

return {EYES,EYE_R,EYE_SINK,PAWS,createModel};
})();
(()=>{
const { createScene } = __m_scene;
const { createFur, FUR_LEN_DRY, FUR_LEN_WET } = __m_fur;
const { createDirt } = __m_dirt;
const { createWetness, WET_HALF, ZONE_WET_DONE, ZONE_NEED } = __m_wetness;
const { createTools } = __m_tools;
const { createModel, EYES, EYE_R, EYE_SINK, PAWS } = __m_model;
const { createGaze } = __m_gaze;
const { createActions } = __m_actions;
const { createDynamics } = __m_dynamics;
const { createInput } = __m_input;
const { createUI } = __m_ui;
const { playBark, playHowl, playStepSwitch, initAudio, prefetchAudioAssets, toggleBgmMute, toggleSfxMute, isBgmMuted, isSfxMuted, updateToolAudio, stopToolAudio, } = __m_audio;
const { GRID_RES, bindLocalFromHit, worldDirToLocal, isFaceLocal, isBellyLocal, zoneOf } = __m_grid;
const state = {
step: 1,
done: false,
mode: 'wash',
lying: false,
gettingUp: false,
petting: false,
washStartAt: 0,
wet: 0,
peakWet: 0,
cleanliness: 0,
scrub: [0, 0, 0, 0],
zoneScrub: { 2: { front: 0, right: 0, back: 0, left: 0 }, 3: { front: 0, right: 0, back: 0, left: 0 } },
stepDone: { 1: false, 2: false, 3: false },
stepAutoAdvanced: { 1: false, 2: false, 3: false },
scrubbing: false,
wetAvgStart2: 1,
wetAvgStart3: 0.62,
};
const STEP_NAMES = { 1: '冲洗', 2: '擦干', 3: '吹干' };
const GATE = {
clean1: 0.88, wet1: 0.45, scrub1: 2.5,
scrub2: 2.8, zoneScrub2: 0.35,
wet3: 0.16, scrub3: 3.6, zoneScrub3: 0.45,
};
const TOWEL_GATE_AVG = ZONE_WET_DONE[2];
const clock = new THREE.Clock();
const sceneApi = createScene(document.getElementById('scene'));
const fur = createFur({ eyeCenters: EYES.map((e) => e.center), pawCenters: PAWS.map((p) => p.center) });
const dirt = createDirt();
const wetness = createWetness();
const tools = createTools(sceneApi.scene, sceneApi.PLATFORM_TOP);
const model = createModel({ sceneApi, fur, dirt, wetness, modelUrl: './assets/beagle.glb' });
const gaze = createGaze({ state, camera: sceneApi.camera, model });
const actions = createActions({ state, model, now: () => clock.elapsedTime });
const dynamics = createDynamics({ state, model });
model.setAnimFinishedHandler(actions.handleAnimFinished);
initAudio();
const ui = createUI({
state,
getStepProgress: (s) => stepProgress(s),
isStepDone: (s) => stepGateMet(s),
isZoneDone: (s, k) => zoneDoneForStep(s, k),
onSelectStep: (s) => selectStep(s, true),
onResetView: () => sceneApi.resetCameraView(),
onToggleBgm: () => toggleBgmMute(),
onToggleSfx: () => toggleSfxMute(),
getBgmMuted: () => isBgmMuted(),
getSfxMuted: () => isSfxMuted(),
onReset: () => resetWash(),
onPet: () => enterPetMode(),
});
const input = createInput({
canvas: sceneApi.renderer.domElement,
camera: sceneApi.camera,
sceneApi, model, state,
onHit: (hit, lastLocal) => {
isHittingDog = true;
if (state.mode === 'pet') return applyPet(hit, lastLocal);
if (!state.done) return applyScrub(hit, lastLocal);
return lastLocal;
},
onMiss: (raycaster) => {
isHittingDog = false;
releaseFaceHoldOnly(clock.elapsedTime);
if (state.mode === 'wash' && !state.done && raycaster) {
tools.positionForAir(state.step, raycaster.ray, sceneApi.camera, sceneApi.controls.target);
}
},
onBlink: () => gaze.triggerBlink(clock.elapsedTime),
onGestureEnd: () => {
isHittingDog = false;
tools.resetFlow();
scrubFrameMoved = 0;
scrubSpeedSmooth = 0;
releaseTouchTargets(clock.elapsedTime);
},
});
window.addEventListener('resize', () => sceneApi.resize());
const BELLY_LIE_HOLD_SEC = 1.0;
let isHittingDog = false;
let isTouchingFace = false;
let faceBarkedInGesture = false;
let isTouchingBelly = false;
let bellyHoldSec = 0;
let bellyMissSec = 0;
function handleFaceTouch(nowT) {
if (gaze.reactFace(nowT)) {
dynamics.triggerHappyTail(nowT);
} else {
dynamics.sustainHappyTail(nowT);
}
}
function handleBellyTouch(nowT) {
actions.reactBelly(nowT);
if (state.lying || state.gettingUp) dynamics.cancelHappyTail();
}
function releaseFaceHoldOnly(nowT) {
if (isTouchingFace) {
isTouchingFace = false;
gaze.setFaceHold(false, nowT);
}
isTouchingBelly = false;
}
function releaseTouchTargets(nowT) {
releaseFaceHoldOnly(nowT);
faceBarkedInGesture = false;
bellyHoldSec = 0;
bellyMissSec = 0;
}
function updateBodyTouchState(local, nowT) {
const onFace = isFaceLocal(local);
const onBelly = !onFace && isBellyLocal(local);
if (onFace) {
if (!isTouchingFace) {
isTouchingFace = true;
if (!faceBarkedInGesture) {
faceBarkedInGesture = true;
handleFaceTouch(nowT);
} else {
gaze.setFaceHold(true, nowT);
dynamics.sustainHappyTail(nowT);
}
} else {
gaze.setFaceHold(true, nowT);
dynamics.sustainHappyTail(nowT);
}
} else if (isTouchingFace) {
isTouchingFace = false;
gaze.setFaceHold(false, nowT);
}
isTouchingBelly = onBelly;
}
function applyPet(hit, lastLocal) {
const local = bindLocalFromHit(hit, model.dogMesh);
const now = clock.elapsedTime;
updateBodyTouchState(local, now);
let dirLocal = null;
fur.setToolForce(local, null);
if (lastLocal) {
const d = local.distanceTo(lastLocal);
if (d > 0.004) {
dirLocal = local.clone().sub(lastLocal).normalize();
fur.setToolForce(null, dirLocal);
state.scrub[0] += d;
if (Math.random() < 0.3) {
const p = hit.point;
tools.spawnParticle(p.x, p.y + 0.05, p.z,
(Math.random() - 0.5) * 0.1, 0.35 + Math.random() * 0.2, (Math.random() - 0.5) * 0.1,
0.7, 0.06, 1.0, 0.45, 0.55, 0.85, -0.15, 0);
}
}
}
dynamics.applyToolImpulse({ now, local, pushDirLocal: dirLocal, step: 0, mode: state.mode });
return local;
}
function applyScrub(hit, lastLocal) {
const local = bindLocalFromHit(hit, model.dogMesh);
const nowT = clock.elapsedTime;
updateBodyTouchState(local, nowT);
let moved = 0;
if (lastLocal) moved = local.distanceTo(lastLocal);
if (moved > 0.001) {
scrubFrameMoved += moved;
lastScrubMoveAt = nowT;
} else if (!lastLocal && state.step === 2) {
scrubFrameMoved += 0.022;
lastScrubMoveAt = nowT;
}
if (state.step === 1 && moved > 0.02) {
const radius = 0.072;
const strength = 0.38;
const steps = Math.min(8, Math.ceil(moved / 0.04));
for (let s = 1; s <= steps; s++) {
const p = lastLocal.clone().lerp(local, s / steps);
dirt.eraseAt(p, radius, strength);
wetness.modifyAt(p, 0.15, 0.62, 'add', 0);
}
} else if (state.step === 1) {
dirt.eraseAt(local, 0.072, 0.38);
wetness.modifyAt(local, 0.15, 0.62, 'add', 0);
}
if (state.step === 2 && moved > 0.02) {
const steps = Math.min(10, Math.ceil(moved / 0.03));
for (let s = 1; s <= steps; s++) {
const p = lastLocal.clone().lerp(local, s / steps);
wetness.modifyAt(p, 0.09, 0.38, 'clear', WET_HALF);
}
} else if (state.step === 2) {
wetness.modifyAt(local, 0.09, 0.38, 'clear', WET_HALF);
}
if (state.step === 3 && moved > 0.02) {
const steps = Math.min(10, Math.ceil(moved / 0.03));
for (let s = 1; s <= steps; s++) {
const p = lastLocal.clone().lerp(local, s / steps);
wetness.modifyAt(p, 0.095, 0.36, 'clear', 0);
}
} else if (state.step === 3) {
wetness.modifyAt(local, 0.095, 0.36, 'clear', 0);
}
const push = tools.positionForHit(state.step, hit, local, lastLocal, moved, sceneApi.camera);
const pushDirLocal = push.pushDirLocal
|| (push.pushDirWorld ? worldDirToLocal(push.pushDirWorld, model.dogMesh) : null);
fur.setToolForce(local, pushDirLocal);
dynamics.applyToolImpulse({ now: nowT, local, pushDirLocal, step: state.step, mode: state.mode });
state.scrub[state.step] += moved;
if ((state.step === 2 || state.step === 3) && moved > 0) {
state.zoneScrub[state.step][zoneOf(local)] += moved;
}
tools.spawnStepParticles(state.step, hit);
ui.refreshUI();
checkStepDone();
return local;
}
const ZONES = ['front', 'right', 'back', 'left'];
function zoneDoneForStep(step, k) {
if (step === 2) {
return state.zoneScrub[2][k] >= GATE.zoneScrub2 && wetness.zoneWetAvg[k] <= ZONE_WET_DONE[2];
}
if (step === 3) {
return state.zoneScrub[3][k] >= GATE.zoneScrub3 && wetness.zoneWetAvg[k] <= ZONE_WET_DONE[3];
}
return false;
}
function zonesClearedCount(step) {
let n = 0;
for (let i = 0; i < ZONES.length; i++) {
if (zoneDoneForStep(step, ZONES[i])) n++;
}
return n;
}
function stepGateMet(step = state.step) {
if (step === 1) {
return state.cleanliness >= GATE.clean1 && state.peakWet >= GATE.wet1 && state.scrub[1] >= GATE.scrub1;
}
if (step === 2) {
return state.wet <= TOWEL_GATE_AVG && state.scrub[2] >= GATE.scrub2 && zonesClearedCount(2) >= ZONE_NEED;
}
if (step === 3) {
return state.wet <= GATE.wet3 && state.scrub[3] >= GATE.scrub3 && zonesClearedCount(3) >= ZONE_NEED;
}
return false;
}
function stepProgress(step = state.step) {
let raw = 0;
if (step === 1) {
raw = Math.min(
1,
0.50 * Math.min(1, state.cleanliness / GATE.clean1) +
0.25 * Math.min(1, state.peakWet / GATE.wet1) +
0.25 * Math.min(1, state.scrub[1] / GATE.scrub1)
);
} else if (step === 2) {
const scrubFrac = Math.min(1, state.scrub[2] / GATE.scrub2);
const zoneFrac = Math.min(1, zonesClearedCount(2) / ZONE_NEED);
const workFrac = 0.55 * scrubFrac + 0.45 * zoneFrac;
if (state.wet <= TOWEL_GATE_AVG) {
raw = workFrac;
} else {
const refStart = Math.max(state.wetAvgStart2, state.peakWet, 0.85);
const wetFrac = THREE.MathUtils.clamp((refStart - state.wet) / Math.max(0.15, refStart - TOWEL_GATE_AVG), 0, 1);
raw = workFrac * (0.45 + 0.55 * wetFrac);
}
} else if (step === 3) {
const scrubFrac = Math.min(1, state.scrub[3] / GATE.scrub3);
const zoneFrac = Math.min(1, zonesClearedCount(3) / ZONE_NEED);
const workFrac = 0.55 * scrubFrac + 0.45 * zoneFrac;
if (state.wet <= GATE.wet3) {
raw = workFrac;
} else {
const refStart = Math.max(state.wetAvgStart3, state.peakWet, 0.55);
const wetFrac = THREE.MathUtils.clamp((refStart - state.wet) / Math.max(0.15, refStart - GATE.wet3), 0, 1);
raw = workFrac * (0.45 + 0.55 * wetFrac);
}
}
if (!state.done && !stepGateMet(step)) return Math.min(raw, 0.99);
return raw;
}
function selectStep(targetStep, fromUser = false) {
if (state.done || state.mode !== 'wash') return;
const next = Number(targetStep);
if (next !== 1 && next !== 2 && next !== 3) return;
if (state.step === next) return;
state.step = next;
state.scrubbing = false;
isHittingDog = false;
scrubFrameMoved = 0;
scrubSpeedSmooth = 0;
releaseTouchTargets(clock.elapsedTime);
tools.resetFlow();
if (fromUser) playStepSwitch(next);
if (next === 2) {
state.wetAvgStart2 = Math.max(state.wet, TOWEL_GATE_AVG + 0.18);
} else if (next === 3) {
state.wetAvgStart3 = Math.max(state.wet, GATE.wet3 + 0.25);
if (state.lying) actions.startGetUp();
if (model.currentAnimName !== 'Idle') model.playAnim('Idle', 0.45);
}
ui.refreshUI();
}
function checkStepDone() {
if (state.done) return;
const d1 = stepGateMet(1);
const d2 = stepGateMet(2);
const d3 = stepGateMet(3);
state.stepDone[1] = d1;
state.stepDone[2] = d2;
state.stepDone[3] = d3;
if (d1 && d2 && d3) {
completeGame();
return;
}
if (state.step === 1 && d1 && !state.stepAutoAdvanced[1]) {
state.stepAutoAdvanced[1] = true;
selectStep(!d2 ? 2 : 3);
} else if (state.step === 2 && d2 && !state.stepAutoAdvanced[2]) {
state.stepAutoAdvanced[2] = true;
selectStep(!d3 ? 3 : 1);
} else if (state.step === 3 && d3 && !state.stepAutoAdvanced[3]) {
state.stepAutoAdvanced[3] = true;
selectStep(!d1 ? 1 : 2);
}
}
let celebrateTimers = [];
function clearCelebrateTimers() {
for (const id of celebrateTimers) clearTimeout(id);
celebrateTimers = [];
}
function completeGame() {
clearCelebrateTimers();
stopToolAudio();
isHittingDog = false;
releaseTouchTargets(clock.elapsedTime);
scrubFrameMoved = 0;
scrubSpeedSmooth = 0;
state.done = true;
state.mode = 'showcase';
state.scrubbing = false;
if (state.lying || state.gettingUp) {
state.lying = false;
state.gettingUp = false;
actions.resetPose();
}
sceneApi.controls.enabled = true;
ui.refreshUI();
gaze.eyeCtl.happyClose = true;
model.celebrateQueue = [];
model.playAnim('HappyJump', 0.28);
ui.burstHearts();
celebrateTimers.push(setTimeout(() => {
if (state.mode !== 'showcase') return;
model.playAnim('Idle', 0.25);
gaze.eyeCtl.happyClose = true;
playHowl();
gaze.triggerHowl(clock.elapsedTime, 2.08);
dynamics.triggerHappyTail(clock.elapsedTime);
}, 1150));
celebrateTimers.push(setTimeout(() => {
if (state.mode !== 'showcase') return;
takeSnapshot();
}, 3150));
}
function takeSnapshot() {
let url = null;
try {
sceneApi.renderer.render(sceneApi.scene, sceneApi.camera);
url = sceneApi.renderer.domElement.toDataURL('image/png');
} catch (err) { console.warn('快照失败', err); }
const secs = Math.max(0, Math.round((performance.now() - state.washStartAt) / 1000));
ui.showPhoto(url, secs);
state.mode = 'photo';
ui.refreshUI();
}
function resetWash() {
clearCelebrateTimers();
stopToolAudio();
isHittingDog = false;
releaseTouchTargets(clock.elapsedTime);
scrubFrameMoved = 0;
scrubSpeedSmooth = 0;
state.cleanliness = dirt.generate();
state.wet = wetness.fill(0);
state.peakWet = 0;
state.step = 1; state.done = false; state.mode = 'wash';
state.lying = false; state.gettingUp = false; state.petting = false;
gaze.eyeCtl.happyClose = false;
gaze.eyeCtl.faceLiftStart = -1;
gaze.eyeCtl.barkStart = -1;
gaze.eyeCtl.howlStart = -1;
actions.resetPose();
dynamics.reset();
state.wetAvgStart2 = 1; state.wetAvgStart3 = 0.62;
state.scrub = [0, 0, 0, 0];
state.zoneScrub = { 2: { front: 0, right: 0, back: 0, left: 0 }, 3: { front: 0, right: 0, back: 0, left: 0 } };
state.stepDone = { 1: false, 2: false, 3: false };
state.stepAutoAdvanced = { 1: false, 2: false, 3: false };
state.washStartAt = performance.now();
if (model.animActions.SideLie) { model.animActions.SideLie.timeScale = 1; model.animActions.SideLie.paused = false; }
model.playAnim('Idle', 0.3);
ui.showWashPanels();
ui.refreshUI();
}
function enterPetMode() {
clearCelebrateTimers();
stopToolAudio();
isHittingDog = false;
releaseTouchTargets(clock.elapsedTime);
scrubFrameMoved = 0;
scrubSpeedSmooth = 0;
state.mode = 'pet';
state.lying = false; state.gettingUp = false;
gaze.eyeCtl.happyClose = false;
gaze.eyeCtl.barkStart = -1;
gaze.eyeCtl.howlStart = -1;
actions.resetPose();
dynamics.reset();
if (model.animActions.SideLie) { model.animActions.SideLie.timeScale = 1; model.animActions.SideLie.paused = false; }
model.playAnim('Idle', 0.35);
ui.showPetPanel();
}
let lastCleanCheck = 0;
let airDryAcc = 0;
let scrubFrameMoved = 0;
let scrubSpeedSmooth = 0;
let lastScrubMoveAt = -10;
function animate() {
requestAnimationFrame(animate);
const dt = Math.min(clock.getDelta(), 0.05);
const t = clock.elapsedTime;
if (model.mixer) model.mixer.update(dt);
actions.update(t);
actions.applyPose(t, dt);
input.processPending();
gaze.update({ now: t, dt, headLead: actions.headLead(t) });
const holdingActive = state.scrubbing && ((state.mode === 'wash' && !state.done) || state.mode === 'pet');
if (holdingActive) {
if (isTouchingFace) {
gaze.setFaceHold(true, t);
dynamics.sustainHappyTail(t);
}
if (isTouchingBelly && !state.lying && !state.gettingUp && state.mode !== 'showcase') {
bellyMissSec = 0;
bellyHoldSec += dt;
if (bellyHoldSec >= BELLY_LIE_HOLD_SEC) {
bellyHoldSec = 0;
bellyMissSec = 0;
isTouchingBelly = false;
handleBellyTouch(t);
}
} else if (!isTouchingBelly && bellyHoldSec > 0) {
bellyMissSec += dt;
if (bellyMissSec > 0.25) {
bellyHoldSec = Math.max(0, bellyHoldSec - dt * 1.1);
}
}
if (isHittingDog) {
dynamics.applyToolImpulse({
now: t,
local: fur.sharedUniforms.uHitLocal.value,
pushDirLocal: fur.sharedUniforms.uPushDir.value,
step: state.step,
mode: state.mode,
});
}
} else if (isTouchingFace || isTouchingBelly || bellyHoldSec > 0) {
releaseTouchTargets(t);
}
dynamics.update({ now: t, dt, poseBlend: actions.poseBlend, lookYaw: gaze.eyeCtl.lookYaw });
if (state.mode === 'wash' && !state.done && state.step === 3 && state.wet > 0.005) {
airDryAcc += dt;
if (airDryAcc >= 0.25) {
const span = Math.max(0.20, state.wetAvgStart3 - GATE.wet3);
wetness.evaporate(span * 0.005 * airDryAcc);
airDryAcc = 0;
}
} else {
airDryAcc = 0;
}
if ((dirt.dirty || wetness.dirty) && t - lastCleanCheck > 0.2) {
lastCleanCheck = t;
if (dirt.dirty) state.cleanliness = dirt.refresh();
if (wetness.dirty) {
state.wet = wetness.refresh();
if (state.wet > state.peakWet) state.peakWet = state.wet;
}
checkStepDone();
ui.refreshUI();
}
const toolActive = tools.updateFrame({
mode: state.mode, done: state.done, step: state.step,
scrubbing: state.scrubbing, t, dt,
camera: sceneApi.camera, controlsTarget: sceneApi.controls.target,
});
const recentlyMoved = (t - lastScrubMoveAt) < 0.09;
const rawSpeed = (toolActive && recentlyMoved)
? THREE.MathUtils.clamp((scrubFrameMoved / Math.max(dt, 0.008)) / 1.35, 0, 1)
: 0;
scrubFrameMoved = 0;
const speedRate = rawSpeed > scrubSpeedSmooth ? 18 : 14;
scrubSpeedSmooth += (rawSpeed - scrubSpeedSmooth) * (1 - Math.exp(-dt * speedRate));
if (scrubSpeedSmooth < 0.004 && rawSpeed === 0) scrubSpeedSmooth = 0;
updateToolAudio({ active: toolActive, step: state.step, speed: scrubSpeedSmooth, dt });
if (state.mode === 'wash' && !state.done && state.wet > 0.35) {
tools.updateWetDrips(dt, model.dogMesh, wetness.sampleLocal, state.wet);
}
const flutterTarget = (state.mode === 'wash' && state.step === 3 && state.scrubbing && isHittingDog) ? 1 : 0;
const pushTarget = (toolActive && isHittingDog) ? (state.step === 3 ? 0.55 : 1.0) : (state.petting && isHittingDog ? 0.8 : 0);
fur.update({ t, dt, wet: state.wet, done: state.done, flutterTarget, pushTarget });
sceneApi.updateAmbient(t, dt);
const breath = Math.sin(t * 1.8);
model.dogGroup.scale.set(1 + breath * 0.006, 1 + breath * 0.013, 1 + breath * 0.006);
const w = actions.weightOffset(t);
model.dogGroup.position.y = sceneApi.PLATFORM_TOP + w.y;
model.dogGroup.rotation.x = w.rotX;
model.dogGroup.rotation.z = w.rotZ;
tools.updateParticles(dt);
sceneApi.controls.update();
const t0 = performance.now();
sceneApi.renderer.render(sceneApi.scene, sceneApi.camera);
sceneApi.adaptQuality(performance.now() - t0, model.shellMeshes);
dynamics.restorePose();
gaze.restorePose();
actions.restorePose();
}
window.__beagle = {
state,
selectStep,
getCleanliness: () => state.cleanliness,
playAnim: (name, fade) => model.playAnim(name, fade),
playBark: (count = 1) => { playBark(count); gaze.triggerBark(clock.elapsedTime, count, 0.44); },
playHowl: () => { playHowl(); gaze.triggerHowl(clock.elapsedTime, 2.08); dynamics.triggerHappyTail(clock.elapsedTime); },
reactFace: () => handleFaceTouch(clock.elapsedTime),
reactBelly: () => handleBellyTouch(clock.elapsedTime),
get tailHappyAmt() { return dynamics.happyAmt; },
get earState() { return dynamics.earState; },
get blinkAmt() { return gaze.eyeCtl.amt; },
get lookYaw() { return gaze.eyeCtl.lookYaw; },
completeGame,
enterPetMode,
takeSnapshot,
get currentAnim() { return model.currentAnimName; },
get animations() { return Object.keys(model.animActions); },
get scene() { return model.dogGroup; },
setAnimTime(t) {
if (!model.currentAnimAction) return false;
model.currentAnimAction.time = t;
if (model.mixer) model.mixer.update(0);
return true;
},
getAnimTime() { return model.currentAnimAction ? model.currentAnimAction.time : -1; },
};
window.__beagleDiag = {
get pixelRatio() { return sceneApi.renderer.getPixelRatio(); },
get shellCount() { return model.shellMeshes.filter((s) => s.visible).length; },
get activeShellCount() { return model.shellMeshes.filter((s) => s.visible).length; },
get totalShellCount() { return sceneApi.SHELL_COUNT; },
get anisotropy() { return sceneApi.maxAnisotropy; },
get maxAnisotropy() { return sceneApi.maxAnisotropy; },
get degraded() { return sceneApi.degradedEver; },
get hasDegraded() { return sceneApi.degradedEver; },
get degradeLevel() { return sceneApi.degradeLevel; },
get isSoftwareGL() { return sceneApi.isSoftwareGL; },
get dirtRes() { return GRID_RES; },
get cleanGate1() { return GATE.clean1; },
get furLengthDry() { return FUR_LEN_DRY; },
get furLengthWet() { return FUR_LEN_WET; },
get tools() { return { gun: tools.gunGroup.visible, jet: tools.jetMesh.visible, towel: tools.towelGroup.visible, dryer: tools.dryerGroup.visible }; },
get zones() { return JSON.parse(JSON.stringify(state.zoneScrub)); },
get wetAvg() { return state.wet; },
get zoneWet() { return Object.assign({}, wetness.zoneWetAvg); },
get towelFrac() { return wetness.stepFrac(2, TOWEL_GATE_AVG, state.wetAvgStart2); },
get dryerFrac() { return wetness.stepFrac(3, GATE.wet3, state.wetAvgStart3); },
get stepGateMet() { return stepGateMet(); },
get stepProgress() { return stepProgress(); },
get stepsProgress() { return { 1: stepProgress(1), 2: stepProgress(2), 3: stepProgress(3) }; },
get stepsDone() { return { 1: stepGateMet(1), 2: stepGateMet(2), 3: stepGateMet(3) }; },
get zonesWetDone() { return zonesClearedCount(state.step === 3 ? 3 : 2); },
get activePointerCount() { return input.activePointerCount; },
get wetHalf() { return WET_HALF; },
get towelGateAvg() { return TOWEL_GATE_AVG; },
get hosePos() { return tools.gunGroup.position.toArray(); },
get hoseAimPos() { return tools.hoseAim.toArray(); },
get pushAmt() { return fur.sharedUniforms.uPushAmt.value; },
get animations() { return Object.keys(model.animActions); },
get currentAnim() { return model.currentAnimName; },
get eyes() {
return EYES.map((e) => ({ name: e.name, center: e.center.slice(), normal: e.normal.slice(), uv: e.uv.slice(), radius: EYE_R, sink: EYE_SINK }));
},
get eyesHeadLocal() { return model.eyeGroups.map((g) => g.position.toArray()); },
get headWorldQuat() {
if (!model.headBone) return null;
const q = model.headBone.getWorldQuaternion(new THREE.Quaternion());
return [q.x, q.y, q.z, q.w];
},
get lookState() { return gaze.lookState; },
get faceReact() { return gaze.faceReact; },
get liePoseBlend() { return actions.poseBlend; },
get jawOpen() { return gaze.eyeCtl.jawOpen; },
get skinRemap() { return Object.assign({}, model.skinRemapInfo); },
get restPoseBones() { return Array.from(model.restPose.keys()); },
};
function startModelLoad() {
ui.setLoadingProgress(15, '正在接小比格来后花园洗澡…', '已就绪，开始下载小比格模型');
let audioPrefetched = false;
model.load((pct, title, sub) => {
ui.setLoadingProgress(pct, title, sub);
if (!audioPrefetched && pct >= 84) {
audioPrefetched = true;
prefetchAudioAssets();
}
}).then(() => {
state.washStartAt = performance.now();
state.cleanliness = dirt.cleanliness;
state.wet = wetness.wet;
ui.setLoadingProgress(100, '准备完成！', '欢迎来到午后小花园');
ui.hideLoading();
ui.refreshUI();
ui.showStartupGuide();
prefetchAudioAssets();
}).catch((err) => {
console.error(err);
ui.showLoadingError('小比格路上堵车啦', '网络不太稳定，点下方按钮重试即可。', () => {
const btn = document.getElementById('loading-retry');
if (btn) btn.style.display = 'none';
startModelLoad();
});
});
}
startModelLoad();
animate();

})();
