export const FEED_INTRO_KEY = 'foodtinder:feed-intro-seen';
const shown = new WeakSet();
const storageNames = ['localStorage', 'sessionStorage'];

export function showFeedIntroduction(dialog, browser = globalThis.window) {
  if (!dialog || dialog.open || shown.has(dialog)) return false;

  // Independent of the workspace/account lifecycle. Private browsing and storage
  // restrictions must not prevent the visitor from using the product.
  for (const name of storageNames) {
    try {
      if (browser?.[name]?.getItem(FEED_INTRO_KEY) === '1') return false;
    } catch { /* Storage is unavailable. Try the next scope. */ }
  }

  dialog.showModal();
  shown.add(dialog);
  for (const name of storageNames) {
    try {
      const storage = browser?.[name];
      if (!storage) continue;
      storage.setItem(FEED_INTRO_KEY, '1');
      break;
    } catch { /* Fall back to the tab, then to the current document. */ }
  }
  dialog.addEventListener('close', () => {
    const document = browser?.document;
    if (document?.activeElement === document?.body) {
      document?.getElementById('main-content')?.focus({preventScroll: true});
    }
  }, {once: true});
  return true;
}
