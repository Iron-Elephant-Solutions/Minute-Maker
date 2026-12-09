const fs = require('node:fs/promises');
const path = require('node:path');
const sanitizeHtml = require('sanitize-html');
const { parseDocument } = require('htmlparser2');
const {
  AlignmentType,
  Document,
  Footer,
  HeadingLevel,
  Packer,
  PageNumber,
  Paragraph,
  TextRun,
} = require('docx');

const SANITIZE_OPTIONS = {
  allowedTags: ['h1', 'h2', 'h3', 'p', 'div', 'br', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'u', 'blockquote'],
  allowedAttributes: {},
};

async function exportMinutes(filePath, html, options = {}) {
  const cleanHtml = sanitizeHtml(typeof html === 'string' ? html : '', SANITIZE_OPTIONS);
  const blocks = parseBlocks(cleanHtml);
  const extension = path.extname(filePath).toLowerCase();
  if (extension === '.docx') return exportWord(filePath, blocks, options.title);
  if (extension === '.pdf') throw new Error('PDF export must use the Electron print service.');
  if (extension === '.txt') return fs.writeFile(filePath, blocksToText(blocks), 'utf8');
  throw new Error('Choose a Word, PDF, or text file.');
}

function parseBlocks(html) {
  const document = parseDocument(html);
  const blocks = [];
  let listDepth = 0;
  let listCounter = 0;

  function visit(node, styles = {}, list = null) {
    if (node.type === 'text') return;
    if (node.type !== 'tag') {
      node.children?.forEach((child) => visit(child, styles, list));
      return;
    }

    const tag = node.name?.toLowerCase();
    if (/^h[1-3]$/.test(tag)) {
      blocks.push({ type: 'heading', level: Number(tag[1]), text: textWithStyles(node).text.trim(), runs: textWithStyles(node).runs });
      return;
    }
    if (tag === 'p' || tag === 'blockquote' || tag === 'div') {
      const content = textWithStyles(node, styles);
      if (content.text.trim()) blocks.push({ type: tag === 'blockquote' ? 'quote' : 'paragraph', ...content });
      return;
    }
    if (tag === 'ul' || tag === 'ol') {
      listDepth += 1;
      const currentList = { type: tag, depth: listDepth, id: (listCounter += 1) };
      node.children?.forEach((child) => visit(child, styles, currentList));
      listDepth -= 1;
      return;
    }
    if (tag === 'li') {
      const siblings = node.parent?.children?.filter((child) => child.type === 'tag' && child.name === 'li') ?? [];
      const contentNode = {
        ...node,
        children: node.children?.filter((child) => child.name?.toLowerCase() !== 'ul' && child.name?.toLowerCase() !== 'ol') ?? [],
      };
      const content = textWithStyles(contentNode, styles);
      blocks.push({
        type: 'list',
        ordered: list?.type === 'ol',
        depth: list?.depth ?? 1,
        index: Math.max(1, siblings.indexOf(node) + 1),
        listId: list?.id,
        ...content,
      });
      node.children
        ?.filter((child) => child.name?.toLowerCase() === 'ul' || child.name?.toLowerCase() === 'ol')
        .forEach((child) => visit(child, styles, list));
      return;
    }
    if (tag === 'br') {
      blocks.push({ type: 'paragraph', text: '', runs: [] });
      return;
    }
    node.children?.forEach((child) => visit(child, styles, list));
  }

  document.children.forEach((node) => visit(node));
  return blocks;
}

function textWithStyles(node, inherited = {}) {
  const runs = [];
  function collect(current, styles) {
    if (current.type === 'text') {
      const text = current.data.replace(/\s+/g, ' ');
      if (text) runs.push({ text, ...styles });
      return;
    }
    if (current.type !== 'tag') return;
    const tag = current.name?.toLowerCase();
    const next = {
      ...styles,
      bold: styles.bold || tag === 'strong' || tag === 'b',
      italic: styles.italic || tag === 'em' || tag === 'i',
      underline: styles.underline || tag === 'u',
    };
    if (tag === 'br') runs.push({ text: '\n', ...next });
    current.children?.forEach((child) => collect(child, next));
  }
  node.children?.forEach((child) => collect(child, inherited));
  const mergedRuns = runs.reduce((merged, run) => {
    const previous = merged.at(-1);
    if (previous && previous.bold === run.bold && previous.italic === run.italic && previous.underline === run.underline) {
      previous.text += run.text;
    } else {
      merged.push({ ...run });
    }
    return merged;
  }, []);
  return { runs: mergedRuns, text: mergedRuns.map((run) => run.text).join('').trim() };
}

async function exportWord(filePath, blocks, title = 'Meeting Minutes') {
  const paragraphs = blocks.map((block) => {
    const children = block.runs.length
      ? block.runs.map((run) => new TextRun({ text: run.text, bold: run.bold, italics: run.italic, underline: run.underline ? {} : undefined }))
      : [new TextRun(block.text || ' ')];
    if (block.type === 'heading') {
      return new Paragraph({ children, heading: block.level === 1 ? HeadingLevel.HEADING_1 : block.level === 2 ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3 });
    }
    if (block.type === 'list') return new Paragraph({ children, bullet: block.ordered ? undefined : { level: Math.min(2, block.depth - 1) }, numbering: block.ordered ? { reference: 'ordered-minutes', instance: block.listId, level: Math.min(2, block.depth - 1) } : undefined, spacing: { after: 80 } });
    if (block.type === 'quote') return new Paragraph({ children, indent: { left: 540 }, border: { left: { color: '176B55', size: 12, space: 8 } }, spacing: { after: 120 } });
    return new Paragraph({ children, spacing: { after: 120 } });
  });
  const document = new Document({
    creator: 'Minute Maker',
    title,
    styles: {
      default: {
        document: { run: { font: 'Aptos', size: 22 }, paragraph: { spacing: { after: 120, line: 276 } } },
      },
      paragraphStyles: [
        { id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', run: { font: 'Aptos Display', size: 34, bold: true, color: '17211E' } },
        { id: 'Heading2', name: 'Heading 2', basedOn: 'Normal', next: 'Normal', run: { font: 'Aptos Display', size: 28, bold: true, color: '176B55' } },
        { id: 'Heading3', name: 'Heading 3', basedOn: 'Normal', next: 'Normal', run: { font: 'Aptos Display', size: 24, bold: true, color: '176B55' } },
      ],
    },
    numbering: { config: [{
      reference: 'ordered-minutes',
      levels: [0, 1, 2].map((level) => ({ level, format: 'decimal', text: `${Array.from({ length: level + 1 }, (_, index) => `%${index + 1}`).join('.')}.`, alignment: AlignmentType.START })),
    }] },
    sections: [{
      children: paragraphs,
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun('Page '), new TextRun({ children: [PageNumber.CURRENT] }), new TextRun(' of '), new TextRun({ children: [PageNumber.TOTAL_PAGES] })] })] }) },
    }],
  });
  await fs.writeFile(filePath, await Packer.toBuffer(document));
}

function sanitizeExportHtml(html) {
  return sanitizeHtml(typeof html === 'string' ? html : '', SANITIZE_OPTIONS);
}

function printDocumentHtml(html, title = 'Meeting Minutes') {
  const cleanHtml = sanitizeExportHtml(html);
  const safeTitle = String(title).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${safeTitle}</title><style>
    @page { size: Letter; margin: 0.65in 0.7in 0.75in; }
    body { color: #17211e; font-family: Aptos, Calibri, sans-serif; font-size: 11pt; line-height: 1.45; }
    h1, h2, h3 { color: #17211e; font-family: Georgia, serif; page-break-after: avoid; }
    h1 { margin: 0 0 18pt; color: #176b55; font-size: 24pt; }
    h2 { margin: 20pt 0 7pt; font-size: 16pt; }
    h3 { margin: 15pt 0 5pt; font-size: 13pt; }
    p { margin: 0 0 8pt; }
    ul, ol { margin: 4pt 0 10pt 22pt; padding: 0; }
    li { margin: 3pt 0; }
    li ul, li ol { margin-top: 3pt; }
    blockquote { margin: 10pt 0; padding-left: 10pt; border-left: 3pt solid #176b55; color: #4d6258; }
  </style></head><body>${cleanHtml}</body></html>`;
}

function blocksToText(blocks) {
  return blocks.map((block) => {
    if (block.type === 'heading') return `${'#'.repeat(block.level)} ${block.text}`;
    if (block.type === 'list') return `${'  '.repeat(block.depth - 1)}${block.ordered ? `${block.index}.` : '-'} ${block.text}`;
    if (block.type === 'quote') return block.text.split('\n').map((line) => `> ${line}`).join('\n');
    return block.text;
  }).join('\n\n');
}

module.exports = { exportMinutes, parseBlocks, blocksToText, printDocumentHtml, sanitizeExportHtml };
