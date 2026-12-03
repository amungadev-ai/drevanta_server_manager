(() => {
  'use strict'; const root = document.documentElement, palettes = ['original', 'slate', 'sand', 'sage', 'mauve']; let palette = 'original', dark = false;
  try { const saved = JSON.parse(sessionStorage.getItem('drevanta-theme') || '{}'); if (palettes.includes(saved.palette)) palette = saved.palette; dark = !!saved.dark; } catch {}
  function apply() { root.classList.toggle('dark', dark); if (palette === 'original') root.removeAttribute('data-palette'); else root.dataset.palette = palette; const button = document.getElementById('login-palette'), mode = document.getElementById('login-mode'); if (button) button.textContent = palette[0].toUpperCase() + palette.slice(1); if (mode) { mode.textContent = dark ? 'Light' : 'Dark'; mode.setAttribute('aria-label', 'Switch to ' + (dark ? 'light' : 'dark') + ' mode'); } }
  apply(); document.addEventListener('DOMContentLoaded', () => { apply(); document.getElementById('login-palette').addEventListener('click', () => { palette = palettes[(palettes.indexOf(palette) + 1) % palettes.length]; save(); }); document.getElementById('login-mode').addEventListener('click', () => { dark = !dark; save(); }); });
  function save() { try { sessionStorage.setItem('drevanta-theme', JSON.stringify({ palette, dark })); } catch {} apply(); }
})();
