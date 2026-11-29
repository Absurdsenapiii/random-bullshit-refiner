// Local OCR with tesseract.js (WebAssembly). Language data is loaded from the
// local node_modules folder; RBR never lets tesseract.js download anything
// and never writes a cache file.

import { createWorker } from 'tesseract.js';

export class OcrError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

let queue: Promise<unknown> = Promise.resolve();

/** OCR one image. Calls are serialised so a burst of uploads cannot exhaust the CPU or memory. */
export function ocrImage(bytes: Buffer, langPath: string, timeoutMs = 120_000): Promise<string> {
  const run = queue.then(() => doOcr(bytes, langPath, timeoutMs));
  queue = run.catch(() => undefined);
  return run;
}

async function doOcr(bytes: Buffer, langPath: string, timeoutMs: number): Promise<string> {
  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
  let timer: NodeJS.Timeout | undefined;
  let abandoned = false;
  try {
    const work = (async () => {
      const w = await createWorker('eng', 1, {
        langPath,
        cacheMethod: 'none',
        gzip: true,
        logger: () => undefined,
        errorHandler: () => undefined,
      });
      if (abandoned) {
        await w.terminate().catch(() => undefined);
        throw new OcrError('ocr_timeout', 'Local OCR took too long.');
      }
      worker = w;
      const { data } = await w.recognize(bytes);
      return data.text ?? '';
    })();
    work.catch(() => undefined);
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new OcrError('ocr_timeout', 'Local OCR took too long. Try a smaller or clearer image, or paste the text.')), timeoutMs);
    });
    const text = await Promise.race([work, timeout]);
    return text
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch (e) {
    if (e instanceof OcrError) throw e;
    throw new OcrError('ocr_failed', 'Local OCR could not read that image.');
  } finally {
    abandoned = true;
    if (timer) clearTimeout(timer);
    const w = worker as Awaited<ReturnType<typeof createWorker>> | null;
    if (w) await w.terminate().catch(() => undefined);
  }
}
