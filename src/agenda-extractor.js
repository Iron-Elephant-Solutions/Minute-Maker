const fs = require('node:fs/promises');
const { createCanvas } = require('@napi-rs/canvas');
const { createWorker } = require('tesseract.js');
const englishOcr = require('@tesseract.js-data/eng');

function buildNativeText(items) {
  return items
    .filter((item) => typeof item.str === 'string' && item.str.length > 0)
    .map((item) => `${item.str}${item.hasEOL ? '\n' : ' '}`)
    .join('')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

function buildOcrOptions(cachePath, logger) {
  return {
    langPath: englishOcr.langPath,
    cachePath,
    cacheMethod: cachePath ? 'write' : 'none',
    logger,
  };
}

async function extractAgendaText(pdfPath, onProgress = () => {}, options = {}) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(await fs.readFile(pdfPath));
  const loadingTask = pdfjs.getDocument({ data, disableWorker: true, useSystemFonts: true });
  const document = await loadingTask.promise;
  const pages = [];
  let usedOcr = false;
  let ocrWorker;
  let activeOcrPage = 0;

  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      onProgress({ stage: 'pdf', percent: (pageNumber - 1) / document.numPages * 100, message: `Reading PDF page ${pageNumber} of ${document.numPages}...` });
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent();
      const nativeText = buildNativeText(content.items);

      if (nativeText.length >= 30) {
        pages.push(nativeText);
        continue;
      }

      usedOcr = true;
      activeOcrPage = pageNumber;
      onProgress({ stage: 'ocr', percent: (pageNumber - 1) / document.numPages * 100, message: `Scanning page ${pageNumber} for agenda text...` });
      const viewport = page.getViewport({ scale: 2 });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const context = canvas.getContext('2d');
      await page.render({ canvasContext: context, canvas, viewport }).promise;

      if (!ocrWorker) {
        if (options.cachePath) await fs.mkdir(options.cachePath, { recursive: true });
        ocrWorker = await createWorker('eng', 1, buildOcrOptions(options.cachePath, (message) => {
          if (message.status === 'recognizing text') {
            onProgress({ stage: 'ocr', percent: Math.round(message.progress * 100), message: `Scanning page ${activeOcrPage} of ${document.numPages}...` });
          }
        }));
      }

      const recognized = await ocrWorker.recognize(canvas.toBuffer('image/png'));
      pages.push(recognized.data.text.trim());
    }

    onProgress({ stage: 'agenda', percent: 100, message: 'Agenda text is ready for review.' });
    const text = pages.filter(Boolean).join('\n\n').trim();
    if (!text) throw new Error('No readable agenda text was found in this PDF.');
    return { text, pageCount: document.numPages, usedOcr };
  } finally {
    await Promise.allSettled([
      ocrWorker?.terminate(),
      document.cleanup(),
    ]);
    await loadingTask.destroy();
  }
}

module.exports = { buildNativeText, buildOcrOptions, extractAgendaText };
