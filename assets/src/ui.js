// ui.js —— DOM 界面：顶部一体化轻盈 HUD（三步自由切换工具徽章 + 独立环形进度 +
// 音频开关 + 内嵌清洁度/湿度与四面参考进度）、完成弹层、抚摸浮条、加载层、爱心与分享。
// 只读 state 与注入的进度读数，不写玩法状态；按钮点击经回调通知 main。

const RING_CIRC = 2 * Math.PI * 28; // 半径 28 的圆环周长 ≈ 175.93

export function createUI({
  state,
  STEP_NAMES,
  getStepProgress,
  isStepDone,
  isZoneDone,
  onSelectStep,
  onToggleAudio,
  getMuted,
  onReset,
  onPet,
}) {
  const $ = (id) => document.getElementById(id);

  // 点击顶部任意工具徽章（冲洗 / 擦干 / 吹干）即可随时切换，不冒泡外泄给画布
  for (let s = 1; s <= 3; s++) {
    const btn = $('step-' + s);
    if (btn) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (onSelectStep) onSelectStep(s);
      });
    }
  }

  const audioBtn = $('audio-btn');
  function syncAudioBtn() {
    if (!audioBtn || !getMuted) return;
    const m = !!getMuted();
    audioBtn.classList.toggle('muted', m);
    audioBtn.setAttribute('aria-pressed', m ? 'true' : 'false');
    audioBtn.title = m ? '开启音乐与音效' : '静音音乐与音效';
  }
  if (audioBtn) {
    audioBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (onToggleAudio) onToggleAudio();
      syncAudioBtn();
    });
    syncAudioBtn();
  }

  function refreshUI() {
    for (let s = 1; s <= 3; s++) {
      const el = $('step-' + s);
      const ring = $('ring-' + s);
      const subPct = $('sub-pct-' + s);
      const frac = state.done ? 1 : getStepProgress(s);
      const done = state.done || isStepDone(s);
      const active = !state.done && state.step === s;

      if (el) {
        el.classList.toggle('active', active);
        el.classList.toggle('done', done);
        el.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      if (ring) {
        ring.style.strokeDashoffset = (RING_CIRC * (1 - Math.max(0, Math.min(1, frac)))).toFixed(2);
      }
      if (subPct) {
        subPct.textContent = done ? '✓' : Math.round(frac * 100) + '%';
      }
      if (s < 3) {
        const link = $('link-' + s);
        if (link) link.classList.toggle('done', done);
      }
    }

    const curStep = state.step;
    const curDone = state.done || isStepDone(curStep);
    const pct = state.done ? 100 : Math.round(getStepProgress(curStep) * 100);
    const fill = $('stepbar-fill');
    fill.style.width = pct + '%';
    fill.setAttribute('data-theme', state.done ? 'done' : String(curStep));
    $('stepbar-pct').textContent = pct + '%';
    $('stepbar-name').textContent = state.done
      ? '全部完成！'
      : STEP_NAMES[curStep] + (curDone ? ' · 已达标' : '');

    // 擦干 / 吹干步：四个面进度在顶部卡片底沿紧凑展示
    const zonesEl = $('zones');
    const showZones = !state.done && (curStep === 2 || curStep === 3);
    zonesEl.style.display = showZones ? 'flex' : 'none';
    if (showZones) {
      document.querySelectorAll('.zone-chip').forEach((chip) => {
        const k = chip.getAttribute('data-zone');
        chip.classList.toggle('done', isZoneDone(curStep, k));
      });
    }

    const cpct = Math.round(state.cleanliness * 100);
    $('clean-fill').style.width = cpct + '%';
    $('clean-pct').textContent = cpct + '%';
    const wpct = Math.round(state.wet * 100);
    $('wet-fill').style.width = wpct + '%';
    $('wet-pct').textContent = state.wet <= 0.05 ? '干爽' : state.wet >= 0.85 ? '湿透' : wpct + '%';
    syncAudioBtn();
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

  function hideLoading() { document.getElementById('loading').classList.add('hide'); }
  function showLoadingError(title, sub) {
    const spin = document.querySelector('#loading .spinner');
    if (spin) spin.style.display = 'none';
    const t1 = document.querySelector('#loading .t1');
    if (t1) t1.textContent = title;
    document.getElementById('loading-sub').textContent = sub;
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
  }
  function showPetPanel() {
    document.getElementById('done-overlay').classList.remove('show');
    document.getElementById('steps').style.display = 'none';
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

  return { refreshUI, hideLoading, showLoadingError, showPhoto, showWashPanels, showPetPanel, burstHearts };
}
