// audio.js —— Web Audio 音效与温馨午后背景音乐引擎：
// 1. playBark(count)：BDCE 四条真实比格犬原声录音随机混用（防连重，C 号自动单声切片轮换），
//    碰脸时自然发声；素材未就绪前自动回退兜底合成音。
// 2. playHowl()：洗完澡结尾庆祝时的真实比格犬悠长仰天长啸“嗷呜呜呜~”。
// 3. updateToolAudio({ active, step, speed, dt })：实时物理合成三种连续洗澡音效——
//    第 1 步花洒流水与水花声、第 2 步随手速响应的棉毛巾“沙沙”擦干声、第 3 步带启停转速的温暖吹风机风声。
// 4. playStepSwitch(step)：切换冲洗/擦干/吹干工具时的轻脆柔和木琴水滴音。
// 5. 轻快舒缓的后花园背景音乐（F 大调 92 BPM，温暖尼龙吉他分解和弦 + 轻盈拇指琴旋律 + 柔和低音拨弦 +
//    极轻的午后草坪微风与偶发远景鸟鸣），首次手势自动解锁淡入，支持一键静音与切后台自动暂停。
// 音频致谢：bark_{b,d,e}.mp3 源自 Freesound `Beagle_Boy_Bark` by n_audioman (CC BY 3.0)；
//          bark_c.mp3 / beagle_howl.mp3 源自 Freesound by Jace (CC0 Public Domain)。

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

// 真实比格犬录音样本库：日常碰脸随机混用 B / D / C / E；洗完澡庆祝播放长嚎 beagle_howl
const REAL_BARK_SPECS = [
  { key: 'b', url: './assets/audio/bark_b.mp3', splitMulti: false, gain: 0.92 },
  { key: 'd', url: './assets/audio/bark_d.mp3', splitMulti: false, gain: 0.92 },
  { key: 'c', url: './assets/audio/bark_c.mp3', splitMulti: true,  gain: 0.96 },
  { key: 'e', url: './assets/audio/bark_e.mp3', splitMulti: false, gain: 0.88 },
];
const REAL_HOWL_SPEC = { key: 'howl', url: './assets/audio/beagle_howl.mp3', gain: 0.98 };
const rawAudioBytes = new Map();     // key -> Promise<ArrayBuffer|null>
const decodedSamples = new Map();    // key -> { buffer, slices, gain }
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

// 专门定位 beagle_howl.mp3 后半段（避开前半段尖锐惨叫，精准截取后半段浑厚悠长的“嗷呜呜~”）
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

  // 柔和短回声总线（给吉他与拇指琴添一点后花园空气空间感）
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

  // 预生成一份 1.5 秒柔化粉红/白噪声缓冲，供狗叫气声与轻刷节奏复用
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

// 温和的软饱和波形整形曲线（模拟犬类声带轻微粗糙感，去掉电子蜂鸣味）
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

export function prefetchAudioAssets() {
  prefetchRealAudio();
}

// 在首次用户交互时自动解锁 AudioContext 并轻柔淡入午后背景音乐（音频 MP3 延后至模型就绪后再预拉，避免首屏抢占 GLB 带宽）
let unlockBound = false;
export function initAudio() {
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

  // 切到后台标签页时暂停音频，回来再无缝恢复
  document.addEventListener('visibilitychange', () => {
    if (!ctx) return;
    if (document.hidden) {
      stopToolAudio();
      if (ctx.state === 'running') ctx.suspend().catch(() => {});
    } else if (!muted && unlocked) {
      ctx.resume().catch(() => {});
    }
  });

  // 刷新或关闭页面前主动停止连续工具声并挂起 AudioContext，降低内置浏览器 audio-state 竞态风险
  const suspendOnLeave = () => {
    stopToolAudio();
    if (bgmTimer) { clearInterval(bgmTimer); bgmTimer = null; bgmRunning = false; }
    if (ctx && ctx.state === 'running') ctx.suspend().catch(() => {});
  };
  window.addEventListener('pagehide', suspendOnLeave);
  window.addEventListener('beforeunload', suspendOnLeave);
}

export function isMuted() { return muted || (bgmMuted && sfxMuted); }
export function isBgmMuted() { return muted || bgmMuted; }
export function isSfxMuted() { return muted || sfxMuted; }

export function onMuteChange(fn) {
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

export function setMuted(nextMuted) {
  muted = !!nextMuted;
  bgmMuted = muted;
  sfxMuted = muted;
  applyAudioMuteState();
}

export function toggleMute() {
  setMuted(!isMuted());
  return isMuted();
}

export function toggleBgmMute() {
  if (muted) { muted = false; sfxMuted = true; bgmMuted = false; }
  else bgmMuted = !bgmMuted;
  applyAudioMuteState();
  return isBgmMuted();
}

export function toggleSfxMute() {
  if (muted) { muted = false; bgmMuted = true; sfxMuted = false; }
  else sfxMuted = !sfxMuted;
  applyAudioMuteState();
  return isSfxMuted();
}

/* ================= 小比格清脆可爱的“汪！”叫声 ================= */
function triggerSingleBark(startTime, pitchMul = 1.0, vol = 0.62) {
  if (!ctx || !sfxGain) return;
  const t0 = Math.max(ctx.currentTime + 0.005, startTime);
  const dur = 0.175 + Math.random() * 0.025;
  const jit = pitchMul * (0.95 + Math.random() * 0.10);

  // 声带激励源：锯齿波 + 轻微失谐三角波 + 胸腔低八度支撑，经软饱和形成自然嗓音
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

  // 三个并联犬类口腔共振峰（喉腔 F1 + 嘴筒圆唇 F2 + 灵动清脆 F3）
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

  // 包络：短促有力的爆发发声 + 圆润自然收尾
  const env = ctx.createGain();
  env.gain.setValueAtTime(0.0001, t0);
  env.gain.linearRampToValueAtTime(vol, t0 + 0.018);
  env.gain.exponentialRampToValueAtTime(vol * 0.72, t0 + 0.075);
  env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur + 0.025);

  f1G.connect(env);
  f2G.connect(env);
  f3G.connect(env);
  env.connect(sfxGain);

  // 起音处的短暂鼻息气声（让“汪”听起来毛茸茸且像真狗吐气）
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

  // 在已就绪的 B / D / C / E 中随机抽取，且避免连续两次重复同一条录音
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

export function playBark(count = 1) {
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
  // 首次触摸时真实录音可能尚在异步解码（通常仅需 10~30ms）：
  // 等待首条真狗录音解码就绪后立即播放，绝不再回退播放早期电子合成音！
  const firedAt = performance.now();
  anyBarkReadyPromise.then(() => {
    if (performance.now() - firedAt > 1200) return;
    if (!ctx || muted || sfxMuted || !hasAnyRealBark()) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    scheduleRealBarks(ctx, count);
  });
}

/* ================= 洗完澡庆祝：比格犬悠长仰天长啸“嗷呜呜呜~” ================= */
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
  // 送一点点到后花园空间回声总线，让仰天长啸更有户外开阔清亮感
  if (delayNode) {
    const send = ctx.createGain();
    send.gain.value = 0.14;
    g.connect(send);
    send.connect(delayNode);
  }
  src.start(t0, sl.start, sl.dur + 0.02);
}

export function playHowl() {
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
  // 若玩家极速洗完澡时样本恰巧还在解码，等待解码完成后立即播放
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

/* ================= 连续洗澡工具音效：流水 / 毛巾擦干 / 吹风机 ================= */
let toolRig = null;
let waterDropCd = 0;
let dryerSpin = 0;       // 吹风机马达惯性转速 0~1（开机加速、关机减速停转）
let towelVelSmooth = 0;  // 毛巾摩擦平滑速度 0~1（手停声停、来回擦拭出节奏感沙沙声）
let bgmDuckSmooth = 0;

// 生成 4 秒无缝循环噪声缓冲（首尾 0.16s 等功率余弦交叉淡化，彻底杜绝循环咔嗒接缝）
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
      // 柔化白噪（微弱平滑去掉刺耳高频毛刺，适合水雾与棉布摩擦声）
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

  // --- 1. 冲洗流水声（花洒水流主体 + 水雾喷洒 + 柔和 LFO 涌动） ---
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

  // --- 2. 毛巾擦干声（棉布擦拭湿毛的双频段沙沙声，完全跟手速响应） ---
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

  // --- 3. 吹风机声音（温暖呼呼气流 + 风口共鸣 + 带启停惯性转速的柔和马达低嗡） ---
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

// 冲水时的随机微弱水珠/水花泡泡声（让水流听起来像真打在湿毛上而不是干噪声）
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

// 每帧由 main.js 驱动连续洗澡工具音效（零卡音、随拖动速度实时变化、松手/切步柔和收尾）
export function updateToolAudio({ active = false, step = 1, speed = 0, dt = 0.016 } = {}) {
  const safeDt = Math.min(Math.max(dt, 0.001), 0.05);
  const canPlay = !muted && !sfxMuted && active && ctx && ctx.state === 'running';
  if (!toolRig) {
    if (!canPlay) return;
    ensureToolRig();
    if (!toolRig) return;
  }

  const now = ctx.currentTime;
  const sp = Math.max(0, Math.min(1, speed));

  // 1. 冲洗流水声（第 1 步按住即响，移动冲刷时水雾更清亮活泼 + 水花泡泡点缀）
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

  // 2. 毛巾擦干声（第 2 步严格随手速响起：来回擦出节奏感沙沙声，手停立刻安静）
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

  // 3. 吹风机声音（第 3 步按住即响，带马达开机加速 / 松手减速停转惯性）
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

  // 4. 柔和 BGM 避让（使用洗澡工具时背景吉他微微退让 ~16%，松手后柔和回升）
  if (bgmRunning && bgmGain && !muted && !bgmMuted) {
    const anyTool = wantWater || (wantTowel && towelVelSmooth > 0.08) || dryerSpin > 0.08;
    const targetDuck = anyTool ? 1 : 0;
    bgmDuckSmooth += (targetDuck - bgmDuckSmooth) * (1 - Math.exp(-safeDt * 4.5));
    const targetBgm = 0.32 * (1 - 0.16 * bgmDuckSmooth);
    bgmGain.gain.setTargetAtTime(targetBgm, now, 0.12);
  }
}

export function stopToolAudio() {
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

/* ================= 工具切换轻脆提示音 ================= */
export function playStepSwitch(step = 1) {
  if (muted || sfxMuted) return;
  const c = ensureContext();
  if (!c) return;
  if (c.state === 'suspended') c.resume().catch(() => {});
  const t0 = c.currentTime + 0.005;
  // 三个工具对应 F 大调上行三个温暖清脆音（F5 / A5 / C6）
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

/* ================= 轻快舒缓的午后后花园 BGM（F 大调 · 92 BPM） ================= */
function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }

// 8 小节温暖爵士民谣进行：Fmaj7 | Dm7 | Bbmaj7 | C9sus4->C7 | Am7 | Dm7 | Gm7 | C9sus4->C7
const CHORDS = [
  { bass: 41, notes: [53, 57, 60, 64] }, // Fmaj7
  { bass: 38, notes: [50, 57, 60, 65] }, // Dm7
  { bass: 46, notes: [53, 58, 62, 65] }, // Bbmaj7
  { bass: 48, notes: [55, 60, 62, 64] }, // C9
  { bass: 45, notes: [52, 57, 60, 64] }, // Am7
  { bass: 38, notes: [50, 57, 60, 65] }, // Dm7
  { bass: 43, notes: [55, 58, 62, 65] }, // Gm7
  { bass: 48, notes: [55, 58, 62, 64] }, // C9/7
];

// 64 个八分音符的轻快舒缓旋律（0 表示休止呼吸，留出阳光空隙，不吵不腻）
const MELODY_A = [
  72, 0, 74, 72, 69, 0, 65, 0,    // Bar 1 (Fmaj7)
  69, 0, 72, 69, 65, 0, 0,  0,    // Bar 2 (Dm7)
  70, 0, 72, 74, 72, 0, 69, 0,    // Bar 3 (Bbmaj7)
  67, 0, 69, 72, 0,  0, 67, 0,    // Bar 4 (C9)
  72, 0, 76, 74, 72, 0, 69, 0,    // Bar 5 (Am7)
  74, 0, 72, 69, 65, 0, 67, 0,    // Bar 6 (Dm7)
  69, 0, 70, 69, 67, 0, 65, 0,    // Bar 7 (Gm7)
  67, 0, 0,  69, 67, 0, 0,  0,    // Bar 8 (C9)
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

// 偶发远处公园小鸟清脆轻啼（极轻点缀，增强后花园悠闲氛围）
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
  const sub = stepIdx & 7; // 0..7 八分音符步位
  const chord = CHORDS[bar];

  // 1. 柔和低音拨弦（每小节第 1 拍与第 3 拍半轻快律动）
  if (sub === 0) {
    playBass(time, midiToFreq(chord.bass), 0.19, 0.85);
  } else if (sub === 5) {
    playBass(time, midiToFreq(chord.bass + 7), 0.11, 0.45);
  }

  // 2. 温暖尼龙吉他分解伴奏（错落轻快，模拟午后指弹）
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

  // 3. 轻盈拇指琴主旋律（A / B 段每 8 小节交替，舒缓不单调）
  const melArr = (Math.floor(barCount / 8) % 2 === 0) ? MELODY_A : MELODY_B;
  const melNote = melArr[stepIdx % 64];
  if (melNote > 0) {
    playKalimba(time, midiToFreq(melNote), 0.095);
  }

  // 4. 极轻沙锤弱拍微动 + 每隔几小节偶发一声远景鸟鸣
  if (sub === 2 || sub === 6) {
    playSoftBrush(time, 0.011);
  }
  if (sub === 4 && (bar === 3 || bar === 7) && Math.random() < 0.42) {
    playDistantBird(time + 0.05);
  }
}

export function startBgm() {
  const c = ensureContext();
  if (!c || bgmRunning) return;
  bgmRunning = true;
  const now = c.currentTime;
  bgmGain.gain.cancelScheduledValues(now);
  bgmGain.gain.setValueAtTime(Math.max(0.0001, bgmGain.gain.value), now);
  bgmGain.gain.linearRampToValueAtTime((muted || bgmMuted) ? 0.0001 : 0.32, now + 1.1);

  const eighthDur = 60 / 92 / 2; // 92 BPM 八分音符 ≈ 0.326s
  nextNoteTime = now + 0.08;

  bgmTimer = setInterval(() => {
    if (!ctx || ctx.state !== 'running') return;
    while (nextNoteTime < ctx.currentTime + 0.25) {
      // 轻微摇摆感（偶数步稍长、奇数步稍轻快，营造公园散步般的悠闲节奏）
      const isOdd = (currentStep & 1) === 1;
      const swingOffset = isOdd ? 0.018 : 0;
      scheduleBgmStep(currentStep, nextNoteTime + swingOffset);
      nextNoteTime += eighthDur;
      currentStep = (currentStep + 1) % 64;
      if ((currentStep & 7) === 0) barCount++;
    }
  }, 85);
}
