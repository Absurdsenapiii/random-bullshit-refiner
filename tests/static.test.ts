// Static privacy checks on the source tree and the built interface:
// no external assets, no third-party requests, no secrets in browser storage,
// no HTML injection sinks, no credentials committed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function files(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p, exts));
    else if (exts.includes(extname(e.name))) out.push(p);
  }
  return out;
}

const clientSrc = files(join(root, 'client', 'src'), ['.ts', '.tsx', '.css']);

test('the client only ever calls its own server', () => {
  for (const f of clientSrc) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/fetch\(\s*([^,)]+)/g)) {
      // The one exception: the hosted demo's backend asks the optional payment worker (never with résumé data).
      const paymentCall = f.endsWith(join('browser', 'backend.ts')) && m[1].trim() === '`${payUrl}${path}`';
      if (!paymentCall) assert.match(m[1].trim(), /^['"`]\/api\/|^path$/, `${f}: fetch target must be a same-origin /api path, got ${m[1]}`);
    }
    assert.ok(!/XMLHttpRequest|navigator\.sendBeacon|new WebSocket|EventSource/.test(src), `${f}: unexpected network API`);
  }
});

test('the client stores nothing sensitive in the browser', () => {
  for (const f of clientSrc) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/(localStorage|sessionStorage)\.(setItem|getItem)\(\s*([^,)]+)/g)) {
      const key = m[3].trim();
      // Allowed: the language preference, and (tab-scoped) the Stripe session id of a payment made in this tab.
      const ok = key === "'rbr.professional'" || (m[1] === 'sessionStorage' && key === "'rbr.paid'");
      assert.ok(ok, `${f}: only the language preference (and a payment reference in sessionStorage) may be stored, found ${m[1]}.${m[2]}(${key})`);
    }
    assert.ok(!/indexedDB|document\.cookie/.test(src), `${f}: no other browser storage`);
    assert.ok(!/dangerouslySetInnerHTML|innerHTML\s*=|outerHTML|insertAdjacentHTML|eval\(|new Function\(/.test(src), `${f}: no HTML/script injection sinks`);
  }
});

test('the interface references no external fonts, scripts, styles or images', () => {
  const css = clientSrc.filter((f) => f.endsWith('.css')).map((f) => readFileSync(f, 'utf8')).join('\n');
  assert.ok(!/@import|url\(\s*['"]?https?:/i.test(css), 'no remote CSS imports or url() assets');
  const html = readFileSync(join(root, 'client', 'index.html'), 'utf8');
  assert.ok(!/(src|href)\s*=\s*["']https?:/i.test(html), 'no remote resources in index.html');
  const built = join(root, 'dist', 'client', 'index.html');
  if (existsSync(built)) {
    const b = readFileSync(built, 'utf8');
    assert.ok(!/(src|href)\s*=\s*["']https?:/i.test(b), 'no remote resources in the built page');
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>\s*\S/i.test(b), 'no inline scripts (CSP script-src self)');
  }
});

test('no real secrets or personal data are committed', () => {
  const example = readFileSync(join(root, '.env.example'), 'utf8');
  for (const line of example.split('\n')) {
    const m = /^\s*([A-Z_]*(KEY|TOKEN|SECRET)[A-Z_]*)\s*=\s*(\S+)/.exec(line);
    if (m) assert.fail(`.env.example must not contain a value for ${m[1]}`);
  }
  const ignore = readFileSync(join(root, '.gitignore'), 'utf8');
  for (const p of ['.env', 'node_modules', 'dist', '*.sqlite', 'secrets/']) assert.ok(ignore.includes(p), `.gitignore covers ${p}`);
  const tracked = [...files(join(root, 'server'), ['.ts']), ...files(join(root, 'client', 'src'), ['.ts', '.tsx']), ...files(join(root, 'examples'), ['.txt', '.md'])];
  for (const f of tracked) {
    const src = readFileSync(f, 'utf8');
    assert.ok(!/sk-ant-api\d\d-[A-Za-z0-9_-]{20,}|sk-proj-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{35}/.test(src), `${f}: looks like a real API key`);
  }
  assert.ok(statSync(join(root, 'LICENSE')).size > 500);
});
