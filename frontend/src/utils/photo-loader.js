const INDICATOR_DELAY = 150;
const MAX_IDLE_BYTES = 24 * 1024 * 1024;
const MAX_IDLE_PHOTOS = 48;

export async function readPhoto(response, progress) {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Photo request failed (${response.status})`);
  }
  const encoding = response.headers.get('Content-Encoding');
  const size = Number(response.headers.get('Content-Length'));
  // Fetch delivers decoded bytes. An encoded length cannot be used as their total.
  const total = (!encoding || encoding.toLowerCase() === 'identity')
    && response.type !== 'cors' && Number.isSafeInteger(size) && size > 0 ? size : null;
  const cachePolicy = response.headers.get('Cache-Control') ?? '';
  const keep = !/(?:^|,)\s*(?:no-store|no-cache|max-age\s*=\s*"?0"?)(?:\s*[,=]|\s*$)/i.test(cachePolicy);
  if (!response.body || !total) return {blob: await response.blob(), keep};

  const chunks = [];
  let received = 0;
  const reader = response.body.getReader();
  try {
    progress(0);
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      chunks.push(chunk.value);
      received += chunk.value.byteLength;
      progress(received <= total ? received / total : null);
    }
  } finally {
    reader.releaseLock();
  }
  return {blob: new Blob(chunks, {type: response.headers.get('Content-Type') ?? ''}), keep};
}

async function downloadPhoto(url, priority, signal, progress) {
  const response = await fetch(url, {priority, signal});
  return readPhoto(response, progress);
}

export class PhotoDownloads {
  constructor(download = downloadPhoto) {
    this.download = download;
    this.entries = new Map();
  }

  subscribe(url, priority, listener) {
    let entry = this.entries.get(url);
    if (!entry) {
      const controller = new AbortController();
      entry = {listeners: new Set(), controller, ratio: null, started: performance.now()};
      const report = (ratio) => {
        entry.ratio = ratio;
        for (const update of entry.listeners) update(ratio);
      };
      entry.ready = this.download(url, priority, controller.signal, report).then(({blob, keep}) => {
        controller.signal.throwIfAborted();
        entry.controller = null;
        entry.src = URL.createObjectURL(blob);
        entry.size = blob.size;
        entry.keep = keep;
        this.trim();
        return entry.src;
      }).catch((error) => {
        this.remove(url, entry);
        throw error;
      });
    }
    // Ordering entries this way lets idle photos expire from least recent use.
    this.entries.delete(url);
    this.entries.set(url, entry);
    entry.listeners.add(listener);
    listener(entry.ratio);
    return {
      ready: entry.ready,
      elapsed: entry.controller ? performance.now() - entry.started : 0,
      release: ({discard = false} = {}) => {
        if (discard) entry.keep = false;
        entry.listeners.delete(listener);
        // Screen renders replace markup synchronously. A new copy can pick up
        // the same download before the last subscriber is considered gone.
        queueMicrotask(() => {
          if (entry.listeners.size) return;
          if (!entry.src || !entry.keep) this.remove(url, entry);
          else this.trim();
        });
      },
    };
  }

  remove(url, entry) {
    if (this.entries.get(url) !== entry) return;
    this.entries.delete(url);
    entry.controller?.abort();
    if (entry.src) URL.revokeObjectURL(entry.src);
  }

  trim() {
    const idle = [...this.entries].filter(([, entry]) => entry.src && !entry.listeners.size);
    let bytes = idle.reduce((total, [, entry]) => total + entry.size, 0);
    let count = idle.length;
    for (const [url, entry] of idle) {
      if (count <= MAX_IDLE_PHOTOS && bytes <= MAX_IDLE_BYTES) break;
      this.remove(url, entry);
      bytes -= entry.size;
      count -= 1;
    }
  }
}

export function installPhotoLoader() {
  const downloads = new PhotoDownloads();
  const viewport = new IntersectionObserver((entries) => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting) continue;
      viewport.unobserve(target);
      if (target.isConnected) target.loadPhoto();
    }
  }, {rootMargin: '200px'});

  customElements.define('ft-photo', class extends HTMLElement {
    #url;
    #timer;
    #release;
    #loading;

    connectedCallback() {
      try {
        this.#url = new URL(this.dataset.photoUrl, this.baseURI);
      } catch {
        this.dataset.photoState = 'error';
        return;
      }
      if (!['http:', 'https:'].includes(this.#url.protocol)) {
        this.dataset.photoState = 'error';
        return;
      }
      this.#url.hash = '';
      if (this.hasAttribute('data-photo-lazy') && !downloads.entries.has(this.#url.href)) {
        viewport.observe(this);
      } else {
        this.loadPhoto();
      }
    }

    disconnectedCallback() {
      viewport.unobserve(this);
      clearTimeout(this.#timer);
      this.#loading = null;
      this.#release?.();
      this.#release = null;
      this.querySelector('img')?.removeAttribute('src');
      delete this.dataset.photoState;
    }

    async loadPhoto() {
      if (this.#loading) return;
      const token = this.#loading = Symbol();
      const current = () => this.#loading === token;
      const image = this.querySelector('img');
      const indicator = this.querySelector('.photo-progress');
      const update = (ratio) => {
        if (ratio === null) {
          indicator.removeAttribute('aria-valuenow');
          return;
        }
        indicator.style.setProperty('--photo-progress', (ratio * 100).toFixed(2));
        indicator.setAttribute('aria-valuenow', String(Math.floor(ratio * 100)));
      };
      update(null);
      try {
        let src = this.#url.href;
        const download = this.#url.origin === location.origin
          ? downloads.subscribe(src, this.hasAttribute('data-photo-lazy') ? 'low' : 'high', update)
          : null;
        this.#timer = setTimeout(() => { this.dataset.photoState = 'loading'; },
          Math.max(0, INDICATOR_DELAY - (download?.elapsed ?? 0)));
        if (download) {
          this.#release = download.release;
          src = await download.ready;
          if (!current()) return;
        }
        // External image URLs may not allow script access. Decode the native
        // image without probing it with a second request or guessing its bytes.
        image.src = src;
        await image.decode();
        if (current()) this.dataset.photoState = 'ready';
      } catch {
        if (!current()) return;
        this.#release?.({discard: true});
        this.#release = null;
        image.removeAttribute('src');
        this.dataset.photoState = 'error';
      } finally {
        if (current()) clearTimeout(this.#timer);
      }
    }
  });
}
