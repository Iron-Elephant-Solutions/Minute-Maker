const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');

function minutesFingerprint(transcript, event) {
  return createHash('sha256').update(JSON.stringify({ generationVersion: 2, transcript, event })).digest('hex');
}

async function readMinutesPartial(partialPath, fingerprint) {
  try {
    const partial = JSON.parse(await fs.readFile(partialPath, 'utf8'));
    if (partial.fingerprint === fingerprint && Array.isArray(partial.completed)) return partial;
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return { fingerprint, completed: [] };
}

async function writeMinutesPartial(partialPath, partial) {
  await fs.writeFile(partialPath, JSON.stringify(partial));
}

module.exports = { minutesFingerprint, readMinutesPartial, writeMinutesPartial };
