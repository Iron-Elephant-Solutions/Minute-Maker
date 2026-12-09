const path = require('node:path');
const fs = require('node:fs/promises');
const sanitizeHtml = require('sanitize-html');

function resolveOutputDirectory(transcriptionRoot, outputDirectory) {
  const root = path.resolve(transcriptionRoot);
  const directory = typeof outputDirectory === 'string' ? path.resolve(outputDirectory) : '';
  const relativeDirectory = path.relative(root, directory);
  if (!relativeDirectory || relativeDirectory.startsWith('..') || path.isAbsolute(relativeDirectory)) {
    throw new Error('That transcript output directory is not valid.');
  }
  return directory;
}

function resolveOutputFile(transcriptionRoot, outputDirectory, fileName) {
  return path.join(resolveOutputDirectory(transcriptionRoot, outputDirectory), fileName);
}

async function saveTranscript(transcriptionRoot, outputDirectory, transcript) {
  const transcriptPath = resolveOutputFile(transcriptionRoot, outputDirectory, 'transcript.txt');
  if (typeof transcript !== 'string') throw new Error('The transcript must be text.');
  await fs.writeFile(transcriptPath, transcript, 'utf8');
  return { transcriptPath };
}

async function saveMinutes(transcriptionRoot, outputDirectory, html) {
  const minutesPath = resolveOutputFile(transcriptionRoot, outputDirectory, 'minutes.html');
  const cleanHtml = sanitizeHtml(typeof html === 'string' ? html : '', {
    allowedTags: ['h1', 'h2', 'h3', 'p', 'div', 'br', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'u', 'blockquote'],
    allowedAttributes: {},
  });
  await fs.writeFile(minutesPath, cleanHtml, 'utf8');
  return { minutesPath, html: cleanHtml };
}

module.exports = { resolveOutputDirectory, saveTranscript, saveMinutes };
