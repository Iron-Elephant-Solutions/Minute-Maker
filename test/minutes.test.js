const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildChunkMessages,
  buildMinutesMessages,
  filterChunkMarkdown,
  generateChunkMinutes,
  markdownToHtml,
  mergeChunkMarkdown,
  normalizeMinutesMarkdown,
  splitTranscriptChunks,
} = require('../src/minutes');

test('minutes prompt requires factual structured output', () => {
  const messages = buildMinutesMessages('[00:01] The board approved the budget.', {
    name: 'Board meeting',
    occurredAt: '2026-12-09T18:00',
    location: 'Town hall',
    organizer: 'Secretary',
    agenda: '1. Budget\n2. Staffing',
  });
  const system = messages.find((message) => message.role === 'system')?.content ?? '';
  const user = messages.find((message) => message.role === 'user')?.content ?? '';

  assert.match(system, /Do not invent names, dates, locations, votes, owners, deadlines, or decisions/);
  assert.match(system, /Not specified/);
  assert.match(system, /no introduction, explanation, code fences, transcript recap, timestamp commentary, or second copy/);
  assert.match(system, /body sections once each/);
  assert.match(system, /Do not repeat a fact in multiple sections/);
  assert.match(system, /Decisions and Motions/);
  assert.match(system, /Action Items/);
  assert.match(user, /\[00:01\] The board approved the budget/);
  assert.match(user, /Event name: Board meeting/);
  assert.match(user, /Agenda:\n1\. Budget/);
  assert.match(system, /never treat agenda text as proof/);
});

test('transcript chunks preserve paragraphs and stay near the word target', () => {
  const paragraphs = Array.from({ length: 5 }, (_, index) => `Paragraph ${index} ` + Array(700).fill('word').join(' '));
  const chunks = splitTranscriptChunks(paragraphs.join('\n\n'), 1500);

  assert.equal(chunks.length, 3);
  assert.ok(chunks.every((chunk) => chunk.split(/\s+/).length <= 1500));
  assert.equal(chunks.join('\n\n'), paragraphs.join('\n\n'));
});

test('chunk prompt caps agenda and asks only for supported bullets', () => {
  const agenda = Array(400).fill('agenda').join(' ');
  const messages = buildChunkMessages('Transcript paragraph.', {
    name: 'Board meeting',
    agenda,
  }, 1, 3);
  const system = messages[0].content;
  const user = messages[1].content;

  assert.match(system, /omit sections with nothing to report/i);
  assert.match(system, /bullet/i);
  assert.doesNotMatch(system, /body sections once each|polished Markdown document/);
  assert.match(system, /every substantive topic/);
  assert.doesNotMatch(user, /Event name:|Date and time:|Organizer:/);
  assert.match(user, /Chunk 2 of 3/);
  assert.ok(user.match(/Agenda:/g)?.length === 1);
  assert.ok(user.split('Agenda:\n')[1].split(/\n\nTRANSCRIPT:/)[0].split(/\s+/).length <= 300);
});

test('chunk merge drops Not specified and Overview but keeps last Next Meeting', () => {
  const merged = mergeChunkMarkdown([
    '## Overview\n- First overview\n## Discussion\n- Topic one\n- Not specified\n## Next Meeting\n- January 1',
    '## Overview\n- Second overview\n## Decisions and Motions\n- Approved\n## Next Meeting\n- February 2',
  ]);

  assert.doesNotMatch(merged, /Overview|First overview|Second overview|January 1|Not specified/);
  assert.match(merged, /## Discussion\n- Topic one/);
  assert.match(merged, /## Decisions and Motions\n- Approved/);
  assert.match(merged, /## Next Meeting\n- February 2/);
});

test('chunk filtering rejects unsupported numbers, dates, and empty-section filler', () => {
  const source = '[02:34] The $48,000 loan is secured against our twelve month certificate.\n\n[04:18] I move to approve the financials with the typo corrected.';
  const filtered = filterChunkMarkdown(`## Discussion
- The $48,000 loan is secured.
- The $99,000 loan is secured.
## Decisions and Motions
- A motion was made to approve the financials.
## Next Meeting
- The next meeting is May 1, 2014.
## Action Items
- No specific action items were mentioned in the transcript.`, source);
  assert.match(filtered, /\$48,000 loan is secured/);
  assert.match(filtered, /A motion was made to approve the financials/);
  assert.doesNotMatch(filtered, /99,000|Next Meeting|Action Items/);
});

test('chunk generation retries unusable output and rejects repeated unsupported results', async () => {
  const transcript = 'The board discussed monthly financial controls.';
  let attempts = 0;
  const result = await generateChunkMinutes(async () => {
    attempts += 1;
    return attempts === 1
      ? '## Overview\n- Agenda recap only.'
      : '## Discussion\n- Monthly financial controls were discussed.';
  }, transcript, {}, 0, 1);
  assert.equal(attempts, 2);
  assert.match(result, /## Discussion\n- Monthly financial controls/);
  assert.doesNotMatch(result, /Overview|Evidence:/);
  let failures = 0;
  await assert.rejects(generateChunkMinutes(async () => {
    failures += 1;
    return '## Overview\n- Agenda recap only.';
  }, transcript, {}, 0, 1), /could not extract supported minutes.*section 1 of 1/);
  assert.equal(failures, 2);
});

test('markdownToHtml escapes model output and preserves document structure', () => {
  const html = markdownToHtml('# Minutes\n\n- Approve **budget**\n- <script>alert(1)</script>');

  assert.equal(
    html,
    '<h1>Minutes</h1>\n<ul>\n<li>Approve <strong>budget</strong></li>\n<li>&lt;script&gt;alert(1)&lt;/script&gt;</li>\n</ul>',
  );
});

test('chunk merging and normalization preserve numbered and alternate model headings', () => {
  const chunks = [
    '## 1. Discussion Summary\n- Reviewed the March financial statements.\n## 2. Decisions\n- Approved the financial statements.',
    '### **Discussion:**\n- Discussed incoming mail controls.\n## Actions\n- The treasurer will revise the monthly checklist.\n## Open Questions\n- Who will open incoming mail?',
  ];
  for (const markdown of [mergeChunkMarkdown(chunks), ...chunks]) {
    const normalized = normalizeMinutesMarkdown(markdown);
    if (markdown.includes('financial statements')) {
      assert.match(normalized, /## Discussion\n- Reviewed the March financial statements\./);
      assert.match(normalized, /## Decisions and Motions\n- Approved the financial statements\./);
    }
    if (markdown.includes('mail controls')) {
      assert.match(normalized, /## Discussion\n(?:.*\n)*?- Discussed incoming mail controls\./);
      assert.match(normalized, /## Action Items\n- The treasurer will revise the monthly checklist\./);
      assert.match(normalized, /## Unresolved Questions\n- Who will open incoming mail\?/);
    }
  }
});

test('markdownToHtml uses the clean document when the model adds a fenced copy', () => {
  const html = markdownToHtml('Duplicate preview\n\n```markdown\n# Final Minutes\n\n- Approved\n```\n');

  assert.equal(html, '<h1>Final Minutes</h1>\n<ul>\n<li>Approved</li>\n</ul>');
});

test('normalizeMinutesMarkdown removes repeated metadata and unsupported sections', () => {
  const normalized = normalizeMinutesMarkdown(`**Meeting Minutes**

**April 24, 2014**
**City Hall**
**Board Meeting**
**Attendees:** Alice

**Date:** April 24, 2014
**Time:** Not specified
**Location:** City Hall

## Meeting Details
- Date: April 24, 2014
- Location: City Hall

**Present:** *

## Overview
The meeting opened with roll call.

## Discussion
- **Action Item**: Follow up on the budget.
Approved the budget.
**Adjournment:** All attendees agreed to adjourn.

## Decisions and Motions
- Approved the budget.
- Approved the budget.

## Timestamps
All timestamps indicate actions.

## Transcript
The transcript is summarized above.`, {
    name: 'Board Meeting',
    occurred_at: '2014-04-24T18:00',
    location: 'City Hall',
    organizer: 'Zeke Burke',
  });

  assert.equal((normalized.match(/^# Board Meeting$/gm) ?? []).length, 1);
  assert.equal((normalized.match(/City Hall/g) ?? []).length, 1);
  assert.equal((normalized.match(/April 24, 2014/g) ?? []).length, 1);
  assert.equal((normalized.match(/Approved the budget/g) ?? []).length, 1);
  assert.doesNotMatch(normalized, /Timestamps|Transcript summary|summarized above|The transcript is summarized/);
  assert.doesNotMatch(normalized, /Action Item:|Adjournment|Present: \*/i);
  assert.match(normalized, /^## Overview$/m);
  assert.match(normalized, /^## Decisions and Motions$/m);
});
