import {escapeAttr} from '../utils/dom.js';

export function renderPhoto(url, className, {alt = '', lazy = false, decorative = false} = {}) {
  const placeholder = decorative ? '' : '<span class="recipe-photo-placeholder">Без фотографии</span>';
  if (!url) return `<span class="photo-frame ${className}">${placeholder}</span>`;
  return `<ft-photo class="photo-frame ${className}" data-photo-url="${escapeAttr(url)}"${lazy ? ' data-photo-lazy' : ''}>
    <img class="photo-image" alt="${escapeAttr(alt)}" decoding="async" />
    ${placeholder}
    <span class="photo-progress" role="progressbar" aria-label="Загрузка фотографии">
      <svg viewBox="0 0 34 34" aria-hidden="true">
        <circle class="photo-progress-track" cx="17" cy="17" r="15" />
        <circle class="photo-progress-arc" cx="17" cy="17" r="15" pathLength="100" />
      </svg>
    </span>
  </ft-photo>`;
}
