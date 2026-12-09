function buildMinutesMessages(transcript, event = null) {
  const metadata = event ? [
    `Event name: ${event.name || 'Not specified'}`,
    `Date and time: ${event.occurred_at || event.occurredAt || 'Not specified'}`,
    `Location: ${event.location || 'Not specified'}`,
    `Organizer: ${event.organizer || 'Not specified'}`,
    `Agenda:\n${event.agenda || 'Not provided'}`,
  ].join('\n') : 'Event metadata and agenda were not provided.';

  return [
    {
      role: 'system',
      content: [
        'You produce accurate meeting minutes from a transcript.',
        'Use only facts present in the transcript. Do not invent names, dates, locations, votes, owners, deadlines, or decisions.',
        'When information is missing or unclear, write exactly "Not specified" without adding guesses or parenthetical theories.',
        'Classify roll-call names as Present or Absent only when the transcript clearly supports it. Never list a person in both groups, and omit unclear attendance status rather than guessing.',
        'Distinguish discussion from formal decisions. Exclude filler, repetition, and irrelevant dialogue.',
        'Return only a polished Markdown document with no introduction, explanation, code fences, transcript recap, timestamp commentary, or second copy.',
        'Use exactly these body sections once each: Overview, Discussion, Decisions and Motions, Action Items, Unresolved Questions, Next Meeting.',
        'Do not generate title, date, time, location, organizer, attendance, agenda, or meeting-details headings; the application supplies those fields.',
        'Do not repeat a fact in multiple sections. Put approvals and formal motions only in Decisions and Motions, and put future work only in Action Items.',
        'Keep names consistent with the transcript. If a field is unknown, use Not specified only inside the relevant body section.',
        'Use the supplied agenda to organize discussion and identify planned topics, but never treat agenda text as proof that a topic occurred or was approved.',
        'Preserve timestamps only when they identify a significant decision or action item.',
      ].join(' '),
    },
    {
      role: 'user',
      content: `Create concise meeting minutes from this transcript.\n\nEVENT CONTEXT AND AGENDA:\n${metadata}\n\nTRANSCRIPT:\n${transcript}`,
    },
  ];
}

function splitTranscriptChunks(transcript, targetWords = 1500) {
  const paragraphs = String(transcript).trim().split(/\n\s*\n/).filter(Boolean);
  const chunks = [];
  let current = [];
  let wordCount = 0;

  for (const paragraph of paragraphs) {
    const words = paragraph.split(/\s+/);
    if (wordCount > 0 && wordCount + words.length > targetWords) {
      chunks.push(current.join('\n\n'));
      current = [];
      wordCount = 0;
    }
    if (words.length > targetWords) {
      if (current.length) chunks.push(current.join('\n\n'));
      for (let offset = 0; offset < words.length; offset += targetWords) {
        chunks.push(words.slice(offset, offset + targetWords).join(' '));
      }
      current = [];
      wordCount = 0;
      continue;
    }
    current.push(paragraph);
    wordCount += words.length;
  }
  if (current.length) chunks.push(current.join('\n\n'));
  return chunks;
}

function buildChunkMessages(chunkText, event, index, total) {
  const agenda = String(event?.agenda || 'Not provided').split(/\s+/).slice(0, 300).join(' ');
  return [
    {
      role: 'system',
      content: [
        'Extract factual meeting notes from the transcript excerpt. Cover every substantive topic in this excerpt, not just its ending.',
        'Return Markdown bullets under these headings: ## Discussion, ## Decisions and Motions, ## Action Items, ## Unresolved Questions, ## Next Meeting.',
        'Omit sections with nothing to report. Do not include Overview, meeting details, attendance, an agenda recap, code fences, or Not specified lines.',
        'Summarize discussion, financial figures, policy details, motions, and votes. Distinguish a proposed motion from an approved decision.',
        'Include action owners and deadlines only if explicitly stated. Do not invent names, facts, outcomes, or commitments.',
        'Use the agenda only to identify topics; never treat it as evidence that discussion or a vote occurred.',
        'Do not infer the next meeting date or any action item. Omit claims you cannot support from the transcript.',
      ].join(' '),
    },
    {
      role: 'user',
      content: `Extract factual minutes bullets from Chunk ${index + 1} of ${total}.\n\nAgenda:\n${agenda}\n\nTRANSCRIPT:\n${chunkText}`,
    },
  ];
}                                            

function filterChunkMarkdown(markdown, transcript) {
  const normalize = (text) => text.replace(/\[\d+:\d+(?::\d+)?\]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const source = normalize(transcript);
  const sections = parseSectionLines(markdown);
  const output = [];
  for (const section of CONTENT_SECTIONS) {
    if (section === 'Overview') continue;
    const supported = [];
    for (const line of sections[section]) {
      if (!/^[-*]\s+/.test(line) || !isUsefulMinutesLine(line) || isMetadataLine(line)) continue;
      const sourceNumbers = new Set(source.match(/\d[\d,]*(?:\.\d+)?/g) || []);
      const numbers = line.match(/\d[\d,]*(?:\.\d+)?/g) || [];
      if (numbers.some((number) => !sourceNumbers.has(number))) continue;
      const months = line.match(/\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\b/gi) || [];
      if (months.some((month) => !new RegExp(`\\b${month}\\b`, 'i').test(source))) continue;
      supported.push(line);
    }
    if (supported.length) output.push(`## ${section}`, ...supported, '');
  }
  return output.join('\n').trim();
}

async function generateChunkMinutes(generate, transcript, event, index, total) {
  const messages = buildChunkMessages(transcript, event, index, total);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const markdown = await generate(messages);
    const filtered = filterChunkMarkdown(markdown, transcript);
    if (filtered) return filtered;
    messages[1].content += '\n\nReturn substantive transcript facts as bullets under ## Discussion or ## Decisions and Motions. Do not return an overview, meeting details, or an agenda recap. Include only numbers and dates explicitly stated in this excerpt.';
  }
  throw new Error(`The local model could not extract supported minutes from transcript section ${index + 1} of ${total}. The existing draft has not been replaced. Please retry generation.`);
}

function buildOverviewMessages(markdown) {
  const extracted = extractMinutesMarkdown(markdown);
  const relevant = extractSectionLines(extracted, ['Discussion', 'Decisions and Motions']).join('\n');
  return [
    {
      role: 'system',
      content: 'Write one concise factual Overview section from the supplied Decisions and Discussion bullets. Use only those facts. Return 1 to 3 bullets under the heading "Overview" and no other sections.',
    },
    {
      role: 'user',
      content: `DECISIONS AND DISCUSSION:\n${relevant || 'No confirmed decisions or discussion were captured.'}`,
    },
  ];
}

function mergeChunkMarkdown(markdowns) {
  const sections = Object.fromEntries(CONTENT_SECTIONS.filter((section) => section !== 'Overview').map((section) => [section, []]));
  const lastNextMeeting = [];

  for (const markdown of markdowns) {
    const parsed = parseSectionLines(markdown);
    for (const [section, lines] of Object.entries(parsed)) {
      if (section === 'Overview' || section === 'Next Meeting') continue;
      sections[section].push(...lines.filter(isUsefulMinutesLine));
    }
    const usefulNextMeeting = parsed['Next Meeting'].filter(isUsefulMinutesLine);
    if (usefulNextMeeting.length) {
      lastNextMeeting.splice(0, lastNextMeeting.length, ...usefulNextMeeting);
    }
  }

  const output = [];
  for (const section of CONTENT_SECTIONS) {
    if (section === 'Overview') continue;
    const lines = section === 'Next Meeting' ? lastNextMeeting : sections[section];
    if (!lines.length) continue;
    output.push(`## ${section}`, ...lines, '');
  }
  return output.join('\n').trim();
}

function parseSectionLines(markdown) {
  const sections = Object.fromEntries(CONTENT_SECTIONS.map((section) => [section, []]));
  let current = null;
  for (const rawLine of extractMinutesMarkdown(markdown).split('\n')) {
    const line = rawLine.trim();
    const section = sectionName(line);
    if (section && CONTENT_SECTIONS.includes(section)) {
      current = section;
      continue;
    }
    if (current && line) sections[current].push(line);
  }
  return sections;
}

function extractSectionLines(markdown, names) {
  const parsed = parseSectionLines(markdown);
  return names.flatMap((name) => parsed[name]?.length
    ? [`## ${name}`, ...parsed[name]]
    : []);
}

function isUsefulMinutesLine(line) {
  return Boolean(line) && !/^[-*]?\s*(?:not specified\.?|none(?: reported| noted| specified)?\.?|no (?:specific |confirmed )?(?:action items?|unresolved questions?|information|next meeting|decisions?|motions?)\b.*)$/i.test(line);
}

function extractMinutesMarkdown(markdown) {
  const text = String(markdown);
  const fencedDocument = text.match(/```(?:markdown)?\s*([\s\S]*?)```/i)?.[1];
  return (fencedDocument ?? text)
    .replace(/\[(?:insert|enter|add)[^\]]*\]/gi, 'Not specified')
    .trim();
}

const CONTENT_SECTIONS = [
  'Overview',
  'Discussion',
  'Decisions and Motions',
  'Action Items',
  'Unresolved Questions',
  'Next Meeting',
];

function normalizeMinutesMarkdown(markdown, event = null) {
  const lines = extractMinutesMarkdown(markdown).split('\n');
  const sections = Object.fromEntries(CONTENT_SECTIONS.map((section) => [section, []]));
  const attendance = [];
  let currentSection = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const section = sectionName(line);
    const metadataLine = line.match(/^(?:\*\*)?(Attendees?|Present|Absent):?\*?\*?\s*(.+)$/i);

    if (section) {
      currentSection = CONTENT_SECTIONS.includes(section) ? section : null;
      continue;
    }
    if (metadataLine) {
      const label = metadataLine[1].toLowerCase().startsWith('absent') ? 'Absent' : 'Present';
      const names = metadataLine[2].replace(/^not specified$/i, '').trim();
      if (/[a-z0-9]/i.test(names) && !attendance.some((item) => item.toLowerCase() === `${label}: ${names}`.toLowerCase())) {
        attendance.push(`${label}: ${names}`);
      }
      continue;
    }
    if (!currentSection || isMetadataLine(line)) continue;
    const cleaned = line.replace(/^#+\s*/, '').trim();
    if (!cleaned || cleaned === '---' || isForbiddenContent(cleaned)) continue;
    sections[currentSection].push(cleaned);
  }

  const occurredAt = event?.occurred_at || event?.occurredAt;
  const { date, time } = formatEventDateTime(occurredAt);
  const output = [
    `# ${event?.name?.trim() || 'Meeting Minutes'}`,
    '',
    '## Meeting Details',
    `- Date: ${date}`,
    `- Time: ${time}`,
    `- Location: ${event?.location?.trim() || 'Not specified'}`,
    `- Organizer: ${event?.organizer?.trim() || 'Not specified'}`,
  ];

  if (attendance.length) output.push('', '## Attendance', ...attendance.map((item) => `- ${item}`));
  const normalizedSections = deduplicateSections(sections);
  for (const section of CONTENT_SECTIONS) {
    output.push('', `## ${section}`);
    const uniqueLines = normalizedSections[section];
    output.push(...(uniqueLines.length ? uniqueLines : ['Not specified.']));
  }
  return output.join('\n');
}

function sectionName(line) {
  const plain = line
    .replace(/^#+\s*/, '')
    .replace(/^\d+[.)]\s+/, '')
    .replace(/^\*\*(.+?)\*\*:?$/, '$1')
    .replace(/^__(.+?)__:?$/, '$1')
    .replace(/:$/, '')
    .trim();
  const aliases = {
    'discussion summary': 'Discussion',
    'key discussion points': 'Discussion',
    'decisions': 'Decisions and Motions',
    'motions': 'Decisions and Motions',
    'decisions & motions': 'Decisions and Motions',
    'actions': 'Action Items',
    'open questions': 'Unresolved Questions',
  };
  const canonical = [
    ...CONTENT_SECTIONS,
    'Meeting Details',
    'Title',
    'Attendance',
    'Timestamps',
    'Transcript',
    'Meeting Minutes',
    'Adjournment',
    'End of Meeting',
  ];
  return canonical.find((name) => plain.toLowerCase() === name.toLowerCase()) ?? aliases[plain.toLowerCase()] ?? null;
}

function isMetadataLine(line) {
  const plain = line.replace(/^[-*]\s+/, '').replace(/\*\*/g, '').toLowerCase();
  return /^(date|time|location|organizer|agenda|attendees?|present|absent|title):/.test(plain);
}

function isForbiddenContent(line) {
  const plain = line.replace(/^[-*\d.)]+\s*/, '').replace(/\*\*/g, '').trim();
  return /^(action item|next meeting|timestamps|transcript|adjournment|end of meeting):?/i.test(plain);
}

function deduplicateSections(sections) {
  const seen = new Set();
  const output = Object.fromEntries(CONTENT_SECTIONS.map((section) => [section, []]));
  const priority = [
    'Decisions and Motions',
    'Action Items',
    'Unresolved Questions',
    'Next Meeting',
    'Discussion',
    'Overview',
  ];
  for (const section of priority) {
    output[section] = sections[section].filter((line) => {
      const key = line.replace(/^[-*\d.)]+\s*/, '').replace(/\*\*/g, '').trim().toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  return output;
}

function formatEventDateTime(value) {
  if (!value) return { date: 'Not specified', time: 'Not specified' };
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return { date: value, time: 'Not specified' };
  return {
    date: new Intl.DateTimeFormat('en-US', { dateStyle: 'long' }).format(parsed),
    time: new Intl.DateTimeFormat('en-US', { timeStyle: 'short' }).format(parsed),
  };
}

function markdownToHtml(markdown) {
  const escapedLines = extractMinutesMarkdown(markdown).replace(/\r/g, '').split('\n').map((line) => {
    const indentation = line.match(/^\s*/)?.[0].length ?? 0;
    return { text: escapeHtml(line.trim()), indentation };
  });
  const output = [];
  let listType = null;

  const closeList = () => {
    if (listType) {
      output.push(`</${listType}>`);
      listType = null;
    }
  };

  for (const { text, indentation } of escapedLines) {
    const heading = text.match(/^(#{1,6})\s+(.+)$/);
    const bullet = text.match(/^[-*]\s+(.+)$/);
    const numbered = text.match(/^\d+[.)]\s+(.+)$/);
    if (!text) {
      closeList();
      continue;
    }
    if (heading) {
      closeList();
      const level = heading[1].length;
      output.push(`<h${level}>${formatInline(heading[2])}</h${level}>`);
    } else if (bullet || numbered) {
      const nextListType = bullet ? 'ul' : 'ol';
      if (listType !== nextListType) {
        closeList();
        listType = nextListType;
        output.push(`<${listType}>`);
      }
      output.push(`<li>${formatInline((bullet ?? numbered)[1])}</li>`);
    } else if (indentation > 1) {
      closeList();
      output.push(`<blockquote>${formatInline(text)}</blockquote>`);
    } else {
      closeList();
      output.push(`<p>${formatInline(text)}</p>`);
    }
  }
  closeList();
  return output.join('\n');
}

function formatInline(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`(.+?)`/g, '<code>$1</code>');
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

module.exports = {
  buildChunkMessages,
  buildMinutesMessages,
  buildOverviewMessages,
  extractMinutesMarkdown,
  filterChunkMarkdown,
  generateChunkMinutes,
  markdownToHtml,
  mergeChunkMarkdown,
  normalizeMinutesMarkdown,
  splitTranscriptChunks,
};
