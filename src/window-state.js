const fs = require('node:fs/promises');

function clampWindowState(state = {}) {
  return {
    x: Math.max(0, Math.round(Number(state.x) || 0)),
    y: Math.max(0, Math.round(Number(state.y) || 0)),
    width: Math.max(760, Math.round(Number(state.width) || 1120)),
    height: Math.max(620, Math.round(Number(state.height) || 780)),
  };
}

async function loadWindowState(filePath) {
  try {
    return clampWindowState(JSON.parse(await fs.readFile(filePath, 'utf8')));
  } catch {
    return clampWindowState();
  }
}

async function saveWindowState(filePath, bounds) {
  await fs.writeFile(filePath, JSON.stringify(clampWindowState(bounds)));
}

module.exports = { clampWindowState, loadWindowState, saveWindowState };
