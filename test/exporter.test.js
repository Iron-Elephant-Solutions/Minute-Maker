const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const zlib = require('node:zlib');
const path = require('node:path');
const { blocksToText, exportMinutes, parseBlocks } = require('../src/exporter');

function readZipEntry(zip, entryName) {
  let offset = 0;
  while (offset + 30 <= zip.length) {
    if (zip.readUInt32LE(offset) !== 0x04034b50) break;
    const method = zip.readUInt16LE(offset + 8);
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);
    const name = zip.subarray(offset + 30, offset + 30 + nameLength).toString();
    const dataStart = offset + 30 + nameLength + extraLength;
    const data = zip.subarray(dataStart, dataStart + compressedSize);
    if (name === entryName) return (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
    offset = dataStart + compressedSize;
  }
  throw new Error(`ZIP entry ${entryName} not found`);
}

const html = `
  <h1>Board Meeting</h1>
  <h2>Meeting Details</h2>
  <p><strong>Date:</strong> April 24, 2014</p>
  <h2>Decisions and Motions</h2>
  <ul><li>Approved the <strong>annual budget</strong>.</li></ul>
`;

test('parseBlocks preserves headings, paragraphs, emphasis, and lists', () => {
  const blocks = parseBlocks(html);

  assert.equal(blocks[0].type, 'heading');
  assert.equal(blocks[0].level, 1);
  assert.equal(blocks[2].runs[0].bold, true);
  assert.equal(blocks.at(-1).type, 'list');
  assert.match(blocksToText(blocks), /# Board Meeting/);
  assert.match(blocksToText(blocks), /- Approved the annual budget/);
});

test('parseBlocks preserves nested list depth and restarts ordered list ids', () => {
  const blocks = parseBlocks(`
    <ul><li>Parent <strong>item</strong><ol><li>Nested one</li><li>Nested two</li></ol></li><li>After</li></ul>
    <ol><li>First separate list</li></ol>
  `);

  const listBlocks = blocks.filter((block) => block.type === 'list');
  assert.deepEqual(listBlocks.map((block) => [block.text, block.depth, block.index]), [
    ['Parent item', 1, 1],
    ['Nested one', 2, 1],
    ['Nested two', 2, 2],
    ['After', 1, 2],
    ['First separate list', 1, 1],
  ]);
  assert.notEqual(listBlocks[1].listId, listBlocks[4].listId);
});

test('exportMinutes writes Word and plain text files with event-specific content', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-export-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const docxPath = path.join(directory, 'minutes.docx');
  const textPath = path.join(directory, 'minutes.txt');

  const wordHtml = `${html}<ol><li>First list<ol><li>Nested</li></ol></li></ol><ol><li>Second list</li></ol>`;
  await exportMinutes(docxPath, wordHtml, { title: 'Board Meeting' });
  await exportMinutes(textPath, html, { title: 'Board Meeting' });

  const [docx, text] = await Promise.all([
    fs.readFile(docxPath),
    fs.readFile(textPath, 'utf8'),
  ]);
  assert.equal(docx.subarray(0, 2).toString('ascii'), 'PK');
  const documentXml = readZipEntry(docx, 'word/document.xml');
  const numberingXml = readZipEntry(docx, 'word/numbering.xml');
  const footerXml = readZipEntry(docx, 'word/footer1.xml');
  const coreXml = readZipEntry(docx, 'docProps/core.xml');
  assert.match(documentXml, /Board Meeting/);
  assert.match(coreXml, /Board Meeting/);
  assert.match(numberingXml, /<w:lvl w:ilvl="2"/);
  assert.ok((numberingXml.match(/<w:num w:numId=/g) ?? []).length >= 3);
  assert.match(footerXml, /PAGE/);
  assert.match(footerXml, /NUMPAGES/);
  assert.match(text, /## Decisions and Motions/);
  assert.match(text, /- Approved the annual budget\./);
});

test('exportMinutes rejects PDF outside the Electron print path', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-export-pdf-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));

  await assert.rejects(
    () => exportMinutes(path.join(directory, 'minutes.pdf'), html),
    /Electron print service/,
  );
});


test('exportMinutes writes legacy fixture files', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-export-legacy-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const docxPath = path.join(directory, 'minutes.docx');
  const textPath = path.join(directory, 'minutes.txt');

  await exportMinutes(docxPath, html);
  await exportMinutes(textPath, html);

  const [docx, text] = await Promise.all([
    fs.readFile(docxPath),
    fs.readFile(textPath, 'utf8'),
  ]);
  assert.equal(docx.subarray(0, 2).toString('ascii'), 'PK');
  assert.match(text, /## Decisions and Motions/);
  assert.match(text, /- Approved the annual budget\./);
});

test('exportMinutes strips executable markup before conversion', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-export-safe-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'minutes.txt');

  await exportMinutes(filePath, '<h1>Minutes</h1><script>alert(1)</script><p onclick="bad()">Safe text</p>');
  const text = await fs.readFile(filePath, 'utf8');

  assert.doesNotMatch(text, /script|alert|onclick/i);
  assert.match(text, /Safe text/);
});
