// The five decorative scenes share the same 6 x 7 Blender timeline. Posters
// stay in the document, including when motion is disabled or a sheet is offline.
const frames = 42;
const columns = 6;
const duration = 1500;
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
const sheets = new Map();
const playing = new Set();

function sheetFor(name) {
  if (!['sweep', 'portfolio', 'assistant', 'wallet', 'activity'].includes(name)) return;
  if (!sheets.has(name)) {
    const sheet = new Image();
    sheet.fetchPriority = 'low';
    sheet.src = `/art/motion/${name}.webp?v=1`;
    sheets.set(name, sheet.decode().then(() => sheet).catch(() => {
      sheets.delete(name);
      return null;
    }));
  }
  return sheets.get(name);
}

const visible = new IntersectionObserver(entries => {
  for (const {target, intersectionRatio} of entries) {
    target.inView = intersectionRatio >= .4;
    if (target.inView) target.play();
    else target.stop();
  }
}, {threshold: .4});

class ToolArt extends HTMLElement {
  connectedCallback() {
    visible.observe(this);
    this.trigger = this.closest('button, .scan-prompt, .activity-prompt, .wallet-modal-head, .ai-intro') || this;
    this.trigger.addEventListener('pointerenter', this.replay);
    this.trigger.addEventListener('focusin', this.replay);
  }

  disconnectedCallback() {
    this.inView = false;
    this.stop();
    visible.unobserve(this);
    this.trigger.removeEventListener('pointerenter', this.replay);
    this.trigger.removeEventListener('focusin', this.replay);
  }

  replay = (event) => {
    if (event.pointerType !== 'touch') this.play(true);
  };

  async play(interactive = false) {
    if (!this.inView || playing.has(this) || document.hidden || reduce.matches ||
        document.documentElement.hasAttribute('data-motion-paused') ||
        (!interactive && navigator.connection?.saveData)) return;
    playing.add(this);
    // A scan result or a fast navigation can replace this element while decoding.
    const token = this.token = Symbol();
    const sheet = await sheetFor(this.dataset.art);
    if (token !== this.token) return;
    if (!sheet) return this.stop();

    const size = sheet.naturalWidth / columns;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return this.stop();

    this.canvas = canvas;
    const delay = !interactive && this.classList.contains('tool-figure')
      ? {sweep: 0, portfolio: 150, assistant: 300}[this.dataset.art] : 0;
    const start = performance.now() + delay;
    let last = -1;
    const draw = now => {
      if (now >= start + duration) return this.stop();
      const index = Math.floor((now - start) / duration * frames);
      if (index >= 0 && index !== last) {
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(sheet, index % columns * size, Math.floor(index / columns) * size,
          size, size, 0, 0, size, size);
        if (last === -1) this.append(canvas);
        last = index;
      }
      this.frame = requestAnimationFrame(draw);
    };
    this.frame = requestAnimationFrame(draw);
  }

  stop() {
    this.token = null;
    playing.delete(this);
    cancelAnimationFrame(this.frame);
    this.canvas?.remove();
    this.canvas = null;
  }
}

function stopAll() {
  for (const art of playing) art.stop();
}
reduce.addEventListener('change', stopAll);
document.addEventListener('visibilitychange', stopAll);
document.addEventListener('turgalium:motion-pause', stopAll);
customElements.define('tg-art', ToolArt);
