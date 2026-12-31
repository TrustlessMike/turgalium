import { createUiIcon } from './turgalium-svg.js?v=13';

// Detail is local to a page. Opening a chart must never switch wallet execution modes.
// The host persists across quote updates, including when its children are rebuilt.
export function createAnalysisToggle(host, controls) {
  host.classList.add('analysis-view');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'analysis-toggle lite-only';
  button.setAttribute('aria-controls', controls);
  const label = document.createElement('span');
  button.append(createUiIcon('sliders', 17), label);

  function sync() {
    const open = host.classList.contains('analysis-open');
    button.setAttribute('aria-expanded', String(open));
    label.textContent = open ? 'Summary' : 'Full analysis';
  }

  button.addEventListener('click', () => {
    host.classList.toggle('analysis-open');
    sync();
  });
  sync();
  return button;
}
