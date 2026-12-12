export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

export function renderUnbrokenTitle(value) {
  const title = String(value ?? '').replaceAll('\u00ad', '');
  const content = title.split(/(\s+)/u).map((part) => /\S/u.test(part)
    ? `<span class="recipe-title-word">${escapeHtml(part)}</span>` : escapeHtml(part)).join('');
  return `<span class="recipe-title-text" title="${escapeAttr(title)}">${content}</span>`;
}

export function escapeAttr(value) {
  return escapeHtml(value).replaceAll('`', '&#096;');
}

export function renderStatus({kind = 'empty', title, text, action, actionLabel} = {}) {
  const button = action
    ? `<button class="button ${kind === 'error' ? 'button-primary' : 'button-secondary'}" data-action="${escapeAttr(action)}">${escapeHtml(actionLabel || 'Повторить')}</button>`
    : '';
  return `<section class="status-card status-${escapeAttr(kind)}" role="${kind === 'error' ? 'alert' : 'status'}">
    <h2>${escapeHtml(title)}</h2>
    ${kind === 'loading' ? '<div class="status-skeleton" aria-hidden="true"><span></span><span></span><span></span></div>' : ''}
    ${text ? `<p>${escapeHtml(text)}</p>` : ''}
    ${button}
  </section>`;
}
