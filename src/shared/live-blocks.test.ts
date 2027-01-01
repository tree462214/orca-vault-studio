import { assert, test } from 'orca/testing'
import {
  countCheckboxesInBlock,
  highlightLiveMarkdown,
  joinLiveBlocks,
  parseLiveBlocks,
  updateBlockRaw,
} from './live-blocks'

test('parseLiveBlocks splits frontmatter, headings, paragraphs, code, callouts, tables, lists, and hr', () => {
  const md = [
    '---',
    'title: Live Preview',
    'tags: [orca]',
    '---',
    '',
    '# Heading 1',
    '',
    'First paragraph line 1',
    'First paragraph line 2',
    '',
    '> [!NOTE] Tip',
    '> Callout body',
    '',
    '```ts',
    'const x = 1',
    '```',
    '',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
    '',
    '- [ ] Task 1',
    '- [x] Task 2',
    '',
    '---',
  ].join('\n')

  const doc = parseLiveBlocks(md)
  const nonBlank = doc.blocks.filter((b) => b.kind !== 'blank')
  // Line-by-line Live Preview: each paragraph line and list item is its own live block,
  // while frontmatter, callout, code, and table stay grouped as multi-line atomic blocks.
  assert.deepEqual(
    nonBlank.map((b) => b.kind),
    ['frontmatter', 'heading', 'paragraph', 'paragraph', 'callout', 'code', 'table', 'list', 'list', 'hr']
  )
  assert.equal(joinLiveBlocks(doc.blocks, doc.lineEnding), md)
})

test('parseLiveBlocks and joinLiveBlocks round-trip losslessly for empty, trailing newlines, blank runs, and CRLF', () => {
  const samples = [
    '',
    '\n',
    '\n\n\n',
    '# Title\n\n\nParagraph\n\n',
    '---\r\ntitle: Win\r\n---\r\n\r\n# Hello\r\n\r\nBody line 1\r\nBody line 2\r\n',
    'No trailing newline',
  ]

  for (const sample of samples) {
    const doc = parseLiveBlocks(sample)
    assert.equal(joinLiveBlocks(doc.blocks, doc.lineEnding), sample)
  }
})

test('parseLiveBlocks tracks checkboxOffset accurately while ignoring frontmatter and fenced code', () => {
  const md = [
    '---',
    'note: "- [ ] not a checkbox"',
    '---',
    '',
    '- [ ] First',
    '- [x] Second',
    '',
    '```md',
    '- [ ] Inside code block',
    '```',
    '',
    '> - [ ] Inside callout/quote',
    '',
    '- [ ] Fourth overall',
  ].join('\n')

  const doc = parseLiveBlocks(md)
  const listBlocks = doc.blocks.filter((b) => b.kind === 'list')
  const quoteBlocks = doc.blocks.filter((b) => b.kind === 'blockquote')
  const codeBlocks = doc.blocks.filter((b) => b.kind === 'code')

  assert.equal(listBlocks.length, 3)
  assert.equal(listBlocks[0].checkboxOffset, 0)
  assert.equal(countCheckboxesInBlock(listBlocks[0].raw, 'list'), 1)
  assert.equal(listBlocks[1].checkboxOffset, 1)
  assert.equal(countCheckboxesInBlock(listBlocks[1].raw, 'list'), 1)

  assert.equal(codeBlocks.length, 1)
  assert.equal(countCheckboxesInBlock(codeBlocks[0].raw, 'code'), 0)

  assert.equal(quoteBlocks.length, 1)
  assert.equal(quoteBlocks[0].checkboxOffset, 2)
  assert.equal(countCheckboxesInBlock(quoteBlocks[0].raw, 'blockquote'), 1)

  assert.equal(listBlocks[2].checkboxOffset, 3)
})

test('updateBlockRaw replaces a single block while preserving surrounding blocks and CRLF endings', () => {
  const md = '# Old Title\r\n\r\nBody text\r\n'
  const doc = parseLiveBlocks(md)
  const headingBlock = doc.blocks.find((b) => b.kind === 'heading')!

  const updated = updateBlockRaw(doc, headingBlock.index, '# New Title')
  assert.equal(updated, '# New Title\r\n\r\nBody text\r\n')
})

test('highlightLiveMarkdown preserves exact text characters while styling inline markdown and escaping HTML', () => {
  const input = '## Hello **bold** *em* `code` ==hi== ~~del~~ [[Note|Alias]] #tag <script>'
  const html = highlightLiveMarkdown(input)

  assert.match(html, /class="obs-hl-syntax"/)
  assert.match(html, /class="obs-hl-bold"/)
  assert.match(html, /class="obs-hl-italic"/)
  assert.match(html, /class="obs-hl-code"/)
  assert.match(html, /class="obs-hl-mark"/)
  assert.match(html, /class="obs-hl-strike"/)
  assert.match(html, /class="obs-hl-wikilink"/)
  assert.match(html, /class="obs-hl-tag"/)
  assert.ok(!html.includes('<script>'))

  // Stripping HTML tags and unescaping entities must match input 1:1 (for zero cursor drift)
  const stripped = html
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
  assert.equal(stripped, input)
})
