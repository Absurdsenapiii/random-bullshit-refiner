import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// The static demo site (GitHub Pages) runs everything in the browser, so it
// self-hosts the OCR engine and language data instead of using any CDN.
function copyOcrAssets(outDir: string): Plugin {
  return {
    name: 'rbr-copy-ocr-assets',
    apply: 'build',
    closeBundle() {
      const nm = here('./node_modules/');
      const dest = (...p: string[]) => join(outDir, 'tesseract', ...p);
      mkdirSync(dest('core'), { recursive: true });
      mkdirSync(dest('lang'), { recursive: true });
      copyFileSync(join(nm, 'tesseract.js', 'dist', 'worker.min.js'), dest('worker.min.js'));
      for (const f of ['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js']) {
        copyFileSync(join(nm, 'tesseract.js-core', f), dest('core', f));
      }
      copyFileSync(join(nm, '@tesseract.js-data', 'eng', '4.0.0_best_int', 'eng.traineddata.gz'), dest('lang', 'eng.traineddata.gz'));

      // The demo redistributes third-party code, so it ships their licence texts.
      const lic = (...p: string[]) => join(outDir, 'licenses', ...p);
      mkdirSync(lic(), { recursive: true });
      const files: [string, string][] = [
        ['pdfjs-dist/LICENSE', 'pdfjs-dist (Apache-2.0)'],
        ['tesseract.js/LICENSE.md', 'tesseract.js (Apache-2.0)'],
        ['tesseract.js-core/LICENSE', 'tesseract.js-core and Tesseract OCR, including eng.traineddata (Apache-2.0)'],
        ['pdfkit/LICENSE', 'pdfkit (MIT)'],
        ['docx/LICENSE', 'docx (MIT)'],
        ['buffer/LICENSE', 'buffer (MIT)'],
        ['fflate/LICENSE', 'fflate (MIT)'],
        ['zod/LICENSE', 'zod (MIT)'],
        ['react/LICENSE', 'react (MIT)'],
        ['react-dom/LICENSE', 'react-dom (MIT)'],
      ];
      const index = ['Random Bullshit Refiner demo site: licences of bundled third-party software.', 'RBR itself is MIT-licensed (RBR-LICENSE.txt). Full list: THIRD_PARTY_NOTICES.md.', ''];
      for (const [src, label] of files) {
        const name = `${src.split('/')[0]}-LICENSE.txt`;
        copyFileSync(join(nm, ...src.split('/')), lic(name));
        index.push(`${name}: ${label}`);
      }
      index.push('', 'eng.traineddata comes from the Tesseract OCR project (Apache-2.0), packaged by @tesseract.js-data/eng (MIT).');
      copyFileSync(here('./LICENSE'), lic('RBR-LICENSE.txt'));
      copyFileSync(here('./THIRD_PARTY_NOTICES.md'), lic('THIRD_PARTY_NOTICES.md'));
      writeFileSync(lic('README.txt'), index.join('\n') + '\n');
    },
  };
}

// GitHub Pages cannot send security headers, so the demo carries its policy in a meta tag.
// 'wasm-unsafe-eval' lets the OCR engine compile WebAssembly; nothing may load from other origins.
const PAGES_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; connect-src 'self' blob: data:; img-src 'self' data: blob:; style-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'";

function pagesCsp(): Plugin {
  return {
    name: 'rbr-pages-csp',
    transformIndexHtml: (html) => html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${PAGES_CSP}" />`),
  };
}

export default defineConfig(({ mode }) => {
  const pages = mode === 'pages';
  const outDir = here(pages ? './dist/pages' : './dist/client');
  return {
    root: here('./client'),
    base: pages ? '/random-bullshit-refiner/' : '/',
    plugins: [react(), ...(pages ? [copyOcrAssets(outDir), pagesCsp()] : [])],
    define: {
      // "1" only in the static demo build; the normal build drops the in-browser backend entirely.
      'import.meta.env.VITE_RBR_BROWSER': JSON.stringify(pages ? '1' : ''),
    },
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
      assetsInlineLimit: 0,
      chunkSizeWarningLimit: 4000,
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      proxy: {
        // changeOrigin rewrites Host to the API server; scripts/dev.mjs adds the
        // dev server's origin to RBR_ALLOWED_HOSTS so the origin check passes.
        '/api': { target: 'http://127.0.0.1:8484', changeOrigin: true },
      },
    },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  };
});
