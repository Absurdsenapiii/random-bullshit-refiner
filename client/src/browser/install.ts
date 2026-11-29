// Static demo site only: route the app's /api requests to the in-browser
// backend instead of the network. Every other request is left untouched.

import { Buffer as BufferPolyfill } from 'buffer';

export async function installBrowserBackend(): Promise<void> {
  // The upload checks use Node's Buffer API; the polyfill provides it in the browser.
  (globalThis as { Buffer?: unknown }).Buffer ??= BufferPolyfill;
  const { handleApi, restorePaidState } = await import('./backend.ts');
  const realFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : null;
    const url = new URL(req ? req.url : input instanceof URL ? input.href : String(input), location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return realFetch(input, init);
    const method = (init?.method ?? req?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers ?? req?.headers);
    const body = init?.body ?? null;
    let raw = new Uint8Array(0);
    if (body instanceof Blob) raw = new Uint8Array(await body.arrayBuffer());
    else if (typeof body === 'string') raw = new TextEncoder().encode(body);
    else if (body instanceof ArrayBuffer) raw = new Uint8Array(body);
    else if (ArrayBuffer.isView(body)) raw = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    return handleApi(method, url.pathname, headers, raw);
  };
  // A payment made earlier in this tab survives a reload; don't hold up the page for it.
  void restorePaidState();
}
