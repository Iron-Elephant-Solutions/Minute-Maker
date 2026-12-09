function parseSilenceLog(stderr) {
  const silences = [];
  let pending;
  for (const line of String(stderr).split('\n')) {
    const start = line.match(/silence_start:\s*(-?\d+(?:\.\d+)?)/);
    if (start) pending = Number(start[1]);
    const end = line.match(/silence_end:\s*(-?\d+(?:\.\d+)?).*?silence_duration:\s*(\d+(?:\.\d+)?)/);
    if (end && pending !== undefined) {
      silences.push({ start: pending, end: Number(end[1]), duration: Number(end[2]) });
      pending = undefined;
    }
  }
  return silences;
}

function buildAudioBlocks(durationSeconds, silences, targetSeconds = 300) {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return [];
  const longSilences = silences.filter((silence) => silence.end - silence.start > 10);
  const candidates = silences.filter((silence) => silence.end - silence.start <= 10);
  const blocks = [];
  let cursor = 0;

  while (cursor < durationSeconds - 0.001) {
    let end = Math.min(cursor + targetSeconds, durationSeconds);
    if (end < durationSeconds) {
      const nearby = candidates
        .map((silence) => ({ ...silence, middle: (silence.start + silence.end) / 2 }))
        .filter((silence) => Math.abs(silence.middle - end) <= 30 && silence.middle > cursor)
        .sort((left, right) => Math.abs(left.middle - end) - Math.abs(right.middle - end))[0];
      if (nearby) end = Math.min(nearby.middle, durationSeconds);
    }

    const longSilence = longSilences.find((silence) => silence.start >= cursor && silence.start < end);
    if (longSilence) end = Math.min(end, longSilence.start + 0.5);
    if (end > cursor) blocks.push({ start: roundSeconds(cursor), end: roundSeconds(end) });

    if (longSilence && longSilence.end <= end + 0.5) {
      cursor = Math.min(longSilence.end - 0.5, durationSeconds);
    } else if (longSilence && end <= longSilence.start + 0.5) {
      cursor = Math.min(longSilence.end - 0.5, durationSeconds);
    } else {
      cursor = end;
    }
  }

  return blocks.filter((block) => block.end > block.start);
}

function resumeCompletedBlocks(blocks, partial, source) {
  if (!partial || !sameSource(partial.source, source) || !Array.isArray(partial.blocks)) return [];
  const planned = new Map(blocks.map((block) => [blockKey(block), block]));
  return partial.blocks.filter((block) => planned.has(blockKey(block)) && typeof block.transcript === 'string');
}

function sameSource(left, right) {
  return Boolean(left && right)
    && left.path === right.path
    && left.size === right.size
    && left.modifiedMs === right.modifiedMs;
}

function formatTranscriptTimestamp(seconds, totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor(safe % 3600 / 60).toString().padStart(2, '0');
  const secondsPart = (safe % 60).toString().padStart(2, '0');
  return totalSeconds >= 3600
    ? `[${hours}:${minutes}:${secondsPart}]`
    : `[${minutes}:${secondsPart}]`;
}

function blockKey(block) {
  return `${roundSeconds(block.start)}:${roundSeconds(block.end)}`;
}

function roundSeconds(value) {
  return Math.round(value * 1000) / 1000;
}

module.exports = {
  buildAudioBlocks,
  formatTranscriptTimestamp,
  parseSilenceLog,
  resumeCompletedBlocks,
};
