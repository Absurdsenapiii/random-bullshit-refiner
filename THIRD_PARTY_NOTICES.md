# Third-party notices

Random Bullshit Refiner is MIT-licensed. It depends on the open-source packages
below (production dependency tree of version 1.0.0, from `package-lock.json`).
The source repository does not redistribute them: `npm ci` downloads them.
**The Docker image does redistribute them** inside `node_modules`, where each
package keeps its own `LICENSE`/`NOTICE` file, which satisfies the attribution
requirements below.

## Licences that require attribution or notice retention

| Package | Version | Licence | Used for |
| --- | --- | --- | --- |
| pdfjs-dist (Mozilla pdf.js) | 6.5.438 | Apache-2.0 | Reading text from uploaded PDFs |
| tesseract.js | 7.0.0 | Apache-2.0 | Local OCR of images |
| tesseract.js-core | 7.0.0 | Apache-2.0 | Tesseract OCR engine compiled to WebAssembly |
| @tesseract.js-data/eng | 1.0.0 | MIT (package); the bundled `eng.traineddata` comes from the Tesseract project, Apache-2.0 | English OCR model |
| wasm-feature-detect | 1.10.1 | Apache-2.0 | Used by tesseract.js |
| idb-keyval | 6.3.0 | Apache-2.0 | Transitive (tesseract.js browser cache; not used by RBR in Node) |
| @swc/helpers | 0.5.24 | Apache-2.0 | Transitive |
| fast-uri, light-my-request, secure-json-parse | various | BSD-3-Clause | Fastify internals |
| webidl-conversions | 3.0.1 | BSD-2-Clause | Transitive |
| glob, minimatch, minipass, lru-cache, path-scurry, @isaacs/nonrecursive-glob-match | various | BlueOak-1.0.0 | Transitive (static file serving) |

Apache-2.0 requires that redistributions include the licence text and any
`NOTICE` file. BSD licences require keeping the copyright notice. BlueOak-1.0.0
requires passing on the licence text. All of these are inside each package's
folder in `node_modules`.

## The in-browser demo site

The static demo (`npm run build:pages`, published to GitHub Pages) bundles
pdf.js, tesseract.js, tesseract.js-core, the English Tesseract model, PDFKit,
docx, fflate, zod, React, React DOM and the `buffer` polyfill (MIT) into the
site. The build copies their licence texts to `licenses/` on the site, linked
from the demo's footer.

## Main MIT-licensed dependencies

fastify, @fastify/static, @fastify/cookie, zod, docx, pdfkit (with fontkit,
linebreak, png-js, brotli, restructure, unicode-properties, unicode-trie,
tiny-inflate, dfa, pako), fflate, pino and its helpers, @napi-rs/canvas (an
optional pdf.js dependency; RBR only uses it in development checks), and other
small transitive utilities.

## Build-time only (not part of the running application)

React, React DOM, Vite, @vitejs/plugin-react, TypeScript and type
definitions. React and React DOM are MIT-licensed and are compiled into
`dist/client`.

## Fonts

RBR ships no font files. PDF export uses fonts already installed on the
machine (Arial or Georgia on Windows and macOS, DejaVu or Liberation on Linux;
the Docker image installs `fonts-dejavu-core`, which uses a permissive
Bitstream Vera-derived licence), or the PDF standard fonts built into PDF
readers.

## Regenerating this list

```sh
npm ls --omit=dev --all --parseable
```

then read each package's `license` field. Re-check this file when updating
dependencies.
