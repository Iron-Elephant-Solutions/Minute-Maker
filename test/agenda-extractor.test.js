const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');
const {
  buildNativeText,
  buildOcrOptions,
  extractAgendaText,
} = require('../src/agenda-extractor');

function makeTextPdf(text) {
  const escaped = text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
  const stream = `BT /F1 16 Tf 50 740 Td (${escaped}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += 'xref\n0 6\n0000000000 65535 f \n';
  for (let index = 1; index < offsets.length; index += 1) {
    pdf += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf);
}

function makeScannedPdf() {
  const canvas = createCanvas(900, 600);
  const context = canvas.getContext('2d');
  context.fillStyle = 'white';
  context.fillRect(0, 0, 900, 600);
  context.fillStyle = 'black';
  context.font = 'bold 48px sans-serif';
  context.fillText('BOARD MEETING AGENDA', 70, 100);
  context.font = '34px sans-serif';
  context.fillText('1. Call to order', 70, 190);
  context.fillText('2. Approve annual budget', 70, 255);
  context.fillText('3. Public comment', 70, 320);
  const image = canvas.toBuffer('image/jpeg');
  const content = 'q 612 0 0 408 0 192 cm /Im0 Do Q';
  const chunks = [Buffer.from('%PDF-1.4\n')];
  const offsets = [0];
  const pushObject = (body) => {
    offsets.push(chunks.reduce((total, chunk) => total + chunk.length, 0));
    chunks.push(Buffer.from(`${offsets.length - 1} 0 obj\n`), Buffer.isBuffer(body) ? body : Buffer.from(body), Buffer.from('\nendobj\n'));
  };
  pushObject('<< /Type /Catalog /Pages 2 0 R >>');
  pushObject('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  pushObject('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>');
  chunks.push(Buffer.from('4 0 obj\n'));
  offsets.push(chunks.slice(0, -1).reduce((total, chunk) => total + chunk.length, 0));
  chunks.push(Buffer.from('<< /Type /XObject /Subtype /Image /Width 900 /Height 600 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode '), Buffer.from(`/Length ${image.length} >>\nstream\n`), image, Buffer.from('\nendstream\nendobj\n'));
  pushObject(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
  const xrefOffset = chunks.reduce((total, chunk) => total + chunk.length, 0);
  chunks.push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n`));
  for (let index = 1; index <= 5; index += 1) chunks.push(Buffer.from(`${String(offsets[index]).padStart(10, '0')} 00000 n \n`));
  chunks.push(Buffer.from(`trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`));
  return Buffer.concat(chunks);
}

test('native PDF text preserves explicit line endings', () => {
  assert.equal(buildNativeText([
    { str: '1. Call to order', hasEOL: true },
    { str: '2. Approve', hasEOL: false },
    { str: 'budget', hasEOL: true },
    { str: '3. Public comment', hasEOL: true },
  ]), '1. Call to order\n2. Approve budget\n3. Public comment');
});

test('OCR cache options target the supplied writable directory', () => {
  const cachePath = path.join('data', 'ocr-cache');
  const logger = () => {};
  const options = buildOcrOptions(cachePath, logger);

  assert.equal(options.cachePath, cachePath);
  assert.equal(options.cacheMethod, 'write');
  assert.equal(options.logger, logger);
});

test('extractAgendaText reads native PDF text without OCR', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tor-agenda-pdf-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const pdfPath = path.join(directory, 'agenda.pdf');
  await fs.writeFile(pdfPath, makeTextPdf('Board meeting agenda: approve the annual budget and review public safety updates'));

  const extracted = await extractAgendaText(pdfPath);

  assert.equal(extracted.pageCount, 1);
  assert.equal(extracted.usedOcr, false);
  assert.match(extracted.text, /annual budget/);
});

test('extractAgendaText OCRs scanned agenda pages', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tor-agenda-ocr-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const pdfPath = path.join(directory, 'scanned-agenda.pdf');
  await fs.writeFile(pdfPath, makeScannedPdf());

  const extracted = await extractAgendaText(pdfPath);

  assert.equal(extracted.usedOcr, true);
  assert.match(extracted.text, /BOARD MEETING AGENDA/i);
  assert.match(extracted.text, /annual budget/i);
});
