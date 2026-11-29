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

// The scan-to-pay QR (the merchant's own Grab/PayNow SGQR, in client/pay/) ships only when switched on.
function copyPayQr(outDir: string): Plugin {
  return {
    name: 'rbr-copy-pay-qr',
    apply: 'build',
    closeBundle() {
      mkdirSync(join(outDir, 'pay'), { recursive: true });
      for (const f of ['grab-paynow-qr.svg', 'grab-paynow-card.jpg']) copyFileSync(here(`./client/pay/${f}`), join(outDir, 'pay', f));
    },
  };
}

// GitHub Pages cannot send security headers, so the demo carries its policy in a meta tag.
// 'wasm-unsafe-eval' lets the OCR engine compile WebAssembly. The only other origin the page
// may contact is the optional payment worker (VITE_RBR_PAY_URL), which never receives résumé data.
function pagesCsp(payUrl: string): Plugin {
  const payOrigin = payUrl ? new URL(payUrl).origin : '';
  const csp = `default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; connect-src 'self' blob: data:${payOrigin ? ` ${payOrigin}` : ''}; img-src 'self' data: blob:; style-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'`;
  return {
    name: 'rbr-pages-csp',
    transformIndexHtml: (html) => html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`),
  };
}

export default defineConfig(({ mode }) => {
  const pages = mode === 'pages';
  const outDir = here(pages ? './dist/pages' : './dist/client');
  // Payment worker URL (hosted demo only). Unset = no watermark and no payments.
  const payUrl = pages ? (process.env.VITE_RBR_PAY_URL ?? '').trim() : '';
  if (payUrl && !/^https:\/\//.test(payUrl) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(payUrl)) throw new Error('VITE_RBR_PAY_URL must be an https:// URL');
  // Scan-to-pay QR (hosted demo only): "on" shows the watermark with a GrabPay/PayNow QR to remove it.
  const payQr = pages && (process.env.VITE_RBR_PAY_QR ?? '').trim().toLowerCase() === 'on' ? 'on' : '';
  return {
    root: here('./client'),
    base: pages ? '/random-bullshit-refiner/' : '/',
    plugins: [react(), ...(pages ? [copyOcrAssets(outDir), pagesCsp(payUrl), ...(payQr ? [copyPayQr(outDir)] : [])] : [])],
    define: {
      // "1" only in the static demo build; the normal build drops the in-browser backend entirely.
      'import.meta.env.VITE_RBR_BROWSER': JSON.stringify(pages ? '1' : ''),
      'import.meta.env.VITE_RBR_PAY_URL': JSON.stringify(payUrl),
      'import.meta.env.VITE_RBR_PAY_QR': JSON.stringify(payQr),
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
