function parseWorkerMessage(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

module.exports = { parseWorkerMessage };
