// ui.js —— DOM 界面：顶部极简阶段百分比胶囊、中上部启动引导气泡、左下视角复位、
// 右下独立音乐/音效开关、底部拆分式立体工具选择坞、完成弹层、抚摸浮条与爱心。
// 只读 state 与注入的进度读数，不写玩法状态；按钮点击经回调通知 main。

export function createUI({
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

  // 顶部阶段小框与底部工具卡片均支持随时切换步骤，带弹性选择反馈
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

  // 启动游戏时屏幕中上部依次弹出两条操作引导对话框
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

    // 第一条：按住屏幕，把泥巴冲掉
    guideTimers.push(setTimeout(() => showMsg('按住屏幕，把泥巴冲掉', 1), 360));
    guideTimers.push(setTimeout(() => hideMsg(), 3600));
    // 第二条：双指拖动屏幕改变视角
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

    // 擦干 / 吹干步：四面覆盖轻提示豆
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
