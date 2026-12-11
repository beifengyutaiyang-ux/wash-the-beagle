// ui.js —— DOM 界面：步骤指示、进度条、四面参考进度、完成弹层、
// 抚摸面板、加载层、爱心粒子（DOM 版）、分享照片。
// 只读 state 与注入的进度读数，不写玩法状态；按钮经回调通知 main。
import { ZONE_WET_DONE} from './wetness.js';

export function createUI({ state, STEP_NAMES, getStepProgress, getZoneWetAvg, onReset, onPet}) {
  const $ = (id) => document.getElementById(id);
  function refreshUI() {
    for (let s = 1; s <= 3; s++) {
      const el = $('step-' + s);
      el.classList.toggle('active', !state.done && state.step === s);
      el.classList.toggle('done', state.done || state.step > s);
      if (s < 3) $('link-' + s).classList.toggle('done', state.done || state.step > s);
    }
    const pct = state.done? 100: Math.round(getStepProgress() * 100);
    $('stepbar-fill').style.width = pct + '%';
    $('stepbar-pct').textContent = pct + '%';
    $('stepbar-name').textContent = state.done ? '全部完成！' : STEP_NAMES[state.step];
    // 擦干 / 吹干步：四个面的进度只作参考显示——哪个面干了哪个面变绿，
    // 不再配文字说明、不催操作
    const zonesEl = $('zones');
    const showZones = !state.done && (state.step === 2 || state.step === 3);
    zonesEl.style.display = showZones ? 'flex' : 'none';
    if (showZones) {
      document.querySelectorAll('.zone-chip').forEach((chip) => {
        const k = chip.getAttribute('data-zone');
        chip.classList.toggle('done', getZoneWetAvg()[k] <= ZONE_WET_DONE[state.step]);
      });
    }
    const cpct = Math.round(state.cleanliness * 100);
    $('clean-fill').style.width = cpct + '%';
    $('clean-pct').textContent = cpct + '%';
    const wpct = Math.round(state.wet * 100);
    $('wet-fill').style.width = wpct + '%';
    $('wet-pct').textContent = state.wet <= 0.05 ? '干爽' : state.wet >= 0.85 ? '湿透' : wpct + '%';
  }
  $('again-link').addEventListener('click', onReset);
  $('rewash-btn').addEventListener('click', onReset);
  $('pet-btn').addEventListener('click', onPet);
  $('share-btn').addEventListener('click', async () => {
    // 分享照片：优先系统分享（带图片文件），不支持就下载这张照片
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
      if (err && err.name === 'AbortError') return; // 用户取消分享，不当失败处理
      const a = document.createElement('a');
      a.href = img.src;
      a.download = 'beagle-photo.png';
      document.body.appendChild(a); a.click(); a.remove();
    }
  });

  function hideLoading() { document.getElementById('loading').classList.add('hide');}
  function showLoadingError(title, sub) {
    const spin = document.querySelector('#loading .spinner');
    if (spin) spin.style.display = 'none';
    const t1 = document.querySelector('#loading .t1');
    if (t1) t1.textContent = title;
    document.getElementById('loading-sub').textContent = sub;
  }
  // 洗完快照弹层：闪光 + 宝丽来照片 + 用时（照片 dataURL 由 main 定格）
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
    document.getElementById('panel').style.display = '';
  }
  function showPetPanel() {
    document.getElementById('done-overlay').classList.remove('show');
    document.getElementById('steps').style.display = 'none';
    document.getElementById('panel').style.display = 'none';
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

  return { refreshUI, hideLoading, showLoadingError, showPhoto, showWashPanels, showPetPanel, burstHearts};
}
