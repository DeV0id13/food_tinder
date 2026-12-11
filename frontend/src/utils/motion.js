// Explicit, short animations for state changes. Keep effects on the same logical
// element when a render replaces its DOM node; never restart them on every render.
const EASE = 'cubic-bezier(0.2, 0.75, 0.25, 1)';
const NAV = '.site-header [aria-current="page"] .nav-underline';

export class InterfaceMotion {
  constructor(root, browser) {
    this.root = root;
    this.browser = browser;
    this.preference = browser?.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.effects = new Map();
    this.preference?.addEventListener?.('change', () => {
      if (!this.enabled()) this.reset();
    });
  }

  enabled() {
    return Boolean(this.browser) && !this.preference?.matches && !this.browser.document?.hidden;
  }

  reset() {
    for (const animation of this.effects.values()) animation.cancel();
    this.effects.clear();
  }

  track(selector, frames, duration, options = {}) {
    if (!this.enabled()) return null;
    const element = this.root.querySelector?.(selector);
    if (!element?.animate) return null;
    this.effects.get(selector)?.cancel();
    try {
      const animation = element.animate(frames, {duration, easing: EASE, ...options});
      this.effects.set(selector, animation);
      const cleanup = () => {
        if (this.effects.get(selector) === animation) this.effects.delete(selector);
      };
      animation.finished.then(cleanup, cleanup);
      return animation;
    } catch {
      // Motion is optional; the UI and API flow must work without Web Animations.
      return null;
    }
  }

  sync() {
    if (!this.enabled()) return this.reset();
    for (const [selector, animation] of this.effects) {
      const element = this.root.querySelector?.(selector);
      if (!element) {
        animation.cancel();
        this.effects.delete(selector);
      } else if (animation.effect?.target !== element) {
        try {
          animation.effect.target = element;
        } catch {
          animation.cancel();
          this.effects.delete(selector);
        }
      }
    }
  }

  captureNavigation(view) {
    if (!this.enabled()) return null;
    const current = this.root.querySelector?.('.site-header [aria-current="page"]');
    if (!current || current.dataset?.view === view) return null;
    const rect = this.root.querySelector?.(NAV)?.getBoundingClientRect?.();
    this.reset();
    return rect;
  }

  animateNavigation(previous) {
    if (!previous?.width) return;
    const next = this.root.querySelector?.(NAV)?.getBoundingClientRect?.();
    if (!next?.width) return;
    if (Math.abs(previous.top - next.top) > 8) {
      this.track(NAV, [{opacity: 0}, {opacity: 1}], 180);
      return;
    }
    const offset = previous.left - next.left;
    const scale = previous.width / next.width;
    this.track(NAV, [
      {transform: `translateX(${offset}px) scaleX(${scale})`},
      {transform: 'translateX(0) scaleX(1)'},
    ], 180);
  }

  leaveFeed(recipeId, action) {
    const direction = action === 'like' ? 16 : -16;
    return this.track(`.feature-recipe[data-recipe-id="${recipeId}"]`, [
      {opacity: 1, transform: 'translateX(0)'},
      {opacity: 0, transform: `translateX(${direction}px)`},
    ], 140, {fill: 'forwards'});
  }

  enterFeed(previousId) {
    const recipeId = Number(this.root.querySelector?.('.feature-recipe')?.dataset?.recipeId);
    if (!Number.isInteger(recipeId) || recipeId === previousId) return previousId;
    this.track(`.feature-recipe[data-recipe-id="${recipeId}"]`, [
      {opacity: 0, transform: 'translateY(6px)'},
      {opacity: 1, transform: 'translateY(0)'},
    ], 220);
    return recipeId;
  }

  favorite(recipeId, selected) {
    this.track(`.favorite-button[data-recipe-id="${recipeId}"][aria-pressed="${selected}"] path`, [
      {fill: selected ? 'transparent' : 'currentColor'},
      {fill: selected ? 'currentColor' : 'transparent'},
    ], 160);
  }

  purchase(ingredientId, purchased) {
    this.track(`#purchase-${ingredientId} ~ span`, [
      {textDecorationColor: purchased ? 'transparent' : 'currentColor'},
      {textDecorationColor: purchased ? 'currentColor' : 'transparent'},
    ], 180);
  }

  page(scope) {
    this.track(`[data-${scope}-results] .recipe-grid`, [
      {opacity: 0.45, transform: 'translateY(4px)'},
      {opacity: 1, transform: 'translateY(0)'},
    ], 150);
  }

  notice() {
    this.track('[data-swipe-notice]', [
      {opacity: 0, transform: 'translateY(6px)'},
      {opacity: 1, transform: 'translateY(0)'},
    ], 200);
  }
}
