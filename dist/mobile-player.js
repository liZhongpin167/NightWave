(() => {
  'use strict';

  const root = document.documentElement;
  const player = document.querySelector('#immersive');
  const screen = document.querySelector('#phone-clock-screen');
  const toggle = document.querySelector('#phone-clock-toggle');
  const mainTime = document.querySelector('#phone-clock-main');
  const seconds = document.querySelector('#phone-clock-seconds');
  const time = document.querySelector('#phone-clock-time');
  const grid = document.querySelector('#immersive .immersive-grid');
  let clockTimer = 0;
  let resizeFrame = 0;

  function updatePhoneViewport() {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      const viewport = window.visualViewport;
      const zoomed = viewport && viewport.scale > 1.05;
      const width = !zoomed && viewport ? viewport.width : window.innerWidth;
      const height = !zoomed && viewport ? viewport.height : window.innerHeight;
      root.style.setProperty('--nw-viewport-width', `${Math.round(width)}px`);
      root.style.setProperty('--nw-viewport-height', `${Math.round(height)}px`);
      root.style.setProperty('--nw-phone-width', `${Math.round(width)}px`);
      root.style.setProperty('--nw-phone-height', `${Math.round(height)}px`);
      if (player?.classList.contains('phone-clock') && width > 900) setClock(false);
    });
  }

  function updateClock() {
    if (!mainTime || !seconds || !time) return;
    const now = new Date();
    const pad = value => String(value).padStart(2, '0');
    mainTime.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    seconds.textContent = pad(now.getSeconds());
    time.dateTime = now.toISOString();
  }

  function setClock(active) {
    if (!player || !screen || !toggle) return;
    const enabled = Boolean(active);
    player.classList.toggle('phone-clock', enabled);
    screen.hidden = !enabled;
    screen.setAttribute('aria-hidden', String(!enabled));
    toggle.setAttribute('aria-pressed', String(enabled));
    toggle.setAttribute('aria-label', enabled ? '关闭时钟播放界面' : '打开时钟播放界面');
    clearInterval(clockTimer);
    clockTimer = 0;
    if (enabled) {
      updateClock();
      clockTimer = window.setInterval(updateClock, 1000);
    }
  }

  toggle?.addEventListener('click', () => setClock(!player.classList.contains('phone-clock')));
  document.querySelector('#phone-clock-exit')?.addEventListener('click', () => {
    setClock(false);
    toggle?.focus({ preventScroll: true });
  });
  document.querySelector('#phone-clock-lyrics')?.addEventListener('click', () => {
    setClock(false);
    if (grid && matchMedia('(orientation: portrait)').matches) {
      grid.scrollTo({ top: grid.clientHeight, behavior: 'smooth' });
    }
  });

  const observer = new MutationObserver(() => {
    if (player?.hidden && player.classList.contains('phone-clock')) setClock(false);
  });
  if (player) observer.observe(player, { attributes: true, attributeFilter: ['hidden'] });

  window.addEventListener('resize', updatePhoneViewport, { passive: true });
  window.addEventListener('orientationchange', updatePhoneViewport, { passive: true });
  window.visualViewport?.addEventListener('resize', updatePhoneViewport, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && player?.classList.contains('phone-clock')) updateClock();
  });
  updatePhoneViewport();
})();
