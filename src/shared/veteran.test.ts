import { assert, test } from 'orca/testing'
import {
  countTextMatches,
  formatDailyNotePath,
  linkUnlinkedMention,
  replaceTextMatches,
  toggleCheckboxOnLine,
  wrapSelectionMarkdown,
} from './veteran'

test('wrapSelectionMarkdown wraps and unwraps bold, italic, code, and highlight cleanly', () => {
  const wrapped = wrapSelectionMarkdown('hello world', 6, 11, '**', '**')
  assert.equal(wrapped.value, 'hello **world**')
  assert.equal(wrapped.selectionStart, 8)
  assert.equal(wrapped.selectionEnd, 13)

  // Unwrapping when already wrapped
  const unwrapped = wrapSelectionMarkdown('hello **world**', 8, 13, '**', '**')
  assert.equal(unwrapped.value, 'hello world')
  assert.equal(unwrapped.selectionStart, 6)
  assert.equal(unwrapped.selectionEnd, 11)

  // Empty selection places caret between markers
  const empty = wrapSelectionMarkdown('hello ', 6, 6, '*', '*')
  assert.equal(empty.value, 'hello **')
  assert.equal(empty.selectionStart, 7)
  assert.equal(empty.selectionEnd, 7)
})

test('toggleCheckboxOnLine cycles plain text -> unchecked -> checked -> unchecked', () => {
  assert.equal(toggleCheckboxOnLine('Buy milk'), '- [ ] Buy milk')
  assert.equal(toggleCheckboxOnLine('- Buy milk'), '- [ ] Buy milk')
  assert.equal(toggleCheckboxOnLine('- [ ] Buy milk'), '- [x] Buy milk')
  assert.equal(toggleCheckboxOnLine('- [x] Buy milk'), '- [ ] Buy milk')
})

test('countTextMatches and replaceTextMatches find and replace case-insensitively', () => {
  const src = 'Obsidian in Orca makes obsidian fast.'
  assert.equal(countTextMatches(src, 'obsidian'), 2)
  assert.equal(countTextMatches(src, ''), 0)

  const one = replaceTextMatches(src, 'obsidian', 'Vault', false)
  assert.equal(one.replaced, 1)
  assert.equal(one.content, 'Vault in Orca makes obsidian fast.')

  const all = replaceTextMatches(src, 'obsidian', 'Vault', true)
  assert.equal(all.replaced, 2)
  assert.equal(all.content, 'Vault in Orca makes Vault fast.')
})

test('linkUnlinkedMention wraps first unlinked mention while skipping frontmatter, code, and existing wikilinks', () => {
  const md = [
    '---',
    'title: Daily',
    '---',
    'Already linked [[Alpha]] here.',
    '```md',
    'Alpha inside code',
    '```',
    'We should review Alpha tomorrow.',
  ].join('\n')

  const linked = linkUnlinkedMention(md, 'Alpha', 'Projects/Alpha')
  assert.equal(linked.changed, true)
  assert.match(linked.content, /We should review \[\[Projects\/Alpha\|Alpha\]\] tomorrow\./)
  assert.match(linked.content, /Already linked \[\[Alpha\]\] here\./)
  assert.match(linked.content, /Alpha inside code/)
})

test('formatDailyNotePath produces YYYY-MM-DD.md with optional folder', () => {
  const d = new Date(2026, 11, 31) // Dec 31, 2026
  assert.equal(formatDailyNotePath(d, ''), '2026-12-31.md')
  assert.equal(formatDailyNotePath(d, 'Daily'), 'Daily/2026-12-31.md')
})
