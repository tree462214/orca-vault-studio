import { assert, test } from 'orca/testing'
import {
  renderObsidianMarkdown,
  splitFrontmatter,
  toggleCheckboxInSource,
} from './markdown'

test('splitFrontmatter parses scalar values, inline arrays, and multi-line lists', () => {
  const md = [
    '---',
    'title: "Vault Studio"',
    'author: Alice',
    'tags: [orca, markdown, "graph-view"]',
    'aliases:',
    '  - Studio',
    '  - Vault View',
    '---',
    '# Hello',
    'Body text',
  ].join('\n')

  const { frontmatter, body } = splitFrontmatter(md)
  assert.equal(frontmatter.title, 'Vault Studio')
  assert.equal(frontmatter.author, 'Alice')
  assert.deepEqual(frontmatter.tags, ['orca', 'markdown', 'graph-view'])
  assert.deepEqual(frontmatter.aliases, ['Studio', 'Vault View'])
  assert.equal(body, '# Hello\nBody text')
})

test('splitFrontmatter returns empty frontmatter when absent or unclosed', () => {
  const plain = '# Just a note\nNo frontmatter here.'
  assert.deepEqual(splitFrontmatter(plain), { frontmatter: {}, body: plain })

  const unclosed = '---\ntitle: Broken\nNo closing fence'
  assert.deepEqual(splitFrontmatter(unclosed), { frontmatter: {}, body: unclosed })
})

test('renderObsidianMarkdown renders frontmatter card with tag pills and headings with anchors', () => {
  const md = [
    '---',
    'title: Architecture Notes',
    'tags:',
    '  - #obsidian',
    '  - plugin/orca',
    '---',
    '# Overview',
    '## Deep Dive',
    '## Deep Dive',
  ].join('\n')

  const { frontmatterHtml, bodyHtml } = renderObsidianMarkdown(md)
  assert.match(frontmatterHtml, /<div class="os-frontmatter">/)
  assert.match(frontmatterHtml, /Architecture Notes/)
  assert.match(frontmatterHtml, /<span class="os-tag" data-tag="obsidian">#obsidian<\/span>/)
  assert.match(frontmatterHtml, /<span class="os-tag" data-tag="plugin\/orca">#plugin\/orca<\/span>/)

  assert.match(bodyHtml, /<h1 id="overview" class="os-heading">/)
  assert.match(bodyHtml, /<h2 id="deep-dive" class="os-heading">/)
  assert.match(bodyHtml, /<h2 id="deep-dive-2" class="os-heading">/)
})

test('renderObsidianMarkdown renders all 8 Obsidian callout types, custom titles, multi-line bodies, and blockquotes', () => {
  const md = [
    '> [!NOTE]',
    '> Basic note body.',
    '',
    '> [!TIP]',
    '> Use **shortcuts**.',
    '',
    '> [!INFO]',
    '> Info line.',
    '',
    '> [!WARNING] Watch Out',
    '> First warning line.',
    '>',
    '> - Item inside callout',
    '',
    '> [!IMPORTANT]',
    '> Crucial detail.',
    '',
    '> [!CAUTION]',
    '> Danger zone.',
    '',
    '> [!TODO]',
    '> Next step.',
    '',
    '> [!EXAMPLE] Demo',
    '> Example content.',
    '',
    '> Standard blockquote line.',
  ].join('\n')

  const { bodyHtml } = renderObsidianMarkdown(md)
  for (const type of ['note', 'tip', 'info', 'warning', 'important', 'caution', 'todo', 'example']) {
    assert.match(bodyHtml, new RegExp(`<div class="os-callout os-callout-${type}" data-callout="${type}">`))
  }
  assert.match(bodyHtml, /<div class="os-callout-title">Note<\/div>/)
  assert.match(bodyHtml, /<div class="os-callout-title">Watch Out<\/div>/)
  assert.match(bodyHtml, /<div class="os-callout-title">Demo<\/div>/)
  assert.match(bodyHtml, /<li>Item inside callout<\/li>/)
  assert.match(bodyHtml, /<strong>shortcuts<\/strong>/)
  assert.match(bodyHtml, /<blockquote class="os-blockquote">/)
})

test('renderObsidianMarkdown renders bullet lists, ordered lists, nested lists, and horizontal rules', () => {
  const md = [
    '- First bullet',
    '  - Nested bullet',
    '- Second bullet',
    '',
    '---',
    '',
    '1. Step one',
    '2. Step two',
  ].join('\n')

  const { bodyHtml } = renderObsidianMarkdown(md)
  assert.match(bodyHtml, /<ul class="os-list"><li>First bullet<ul class="os-list"><li>Nested bullet<\/li><\/ul><\/li><li>Second bullet<\/li><\/ul>/)
  assert.match(bodyHtml, /<hr class="os-hr" \/>/)
  assert.match(bodyHtml, /<ol class="os-list os-ordered-list"><li>Step one<\/li><li>Step two<\/li><\/ol>/)
})

test('renderObsidianMarkdown renders wikilinks with aliases, headings, and unresolved status', () => {
  const md =
    'See [[Roadmap]], [[Projects/Roadmap|Q4 Plan]], [[Roadmap#Milestones]], and [[Missing Note]].'
  const existing = new Set(['Projects/Roadmap.md', 'Index.md'])

  const { bodyHtml } = renderObsidianMarkdown(md, { existingPaths: existing })
  assert.match(
    bodyHtml,
    /<a class="os-wikilink" data-wikilink="Roadmap" href="#">Roadmap<\/a>/
  )
  assert.match(
    bodyHtml,
    /<a class="os-wikilink" data-wikilink="Projects\/Roadmap" href="#">Q4 Plan<\/a>/
  )
  assert.match(
    bodyHtml,
    /<a class="os-wikilink" data-wikilink="Roadmap" data-wikilink-heading="Milestones" href="#">Roadmap#Milestones<\/a>/
  )
  assert.match(
    bodyHtml,
    /<a class="os-wikilink is-unresolved" data-wikilink="Missing Note" href="#">Missing Note<\/a>/
  )
})

test('renderObsidianMarkdown renders tags, inline formatting, links, code blocks, and GFM tables', () => {
  const md = [
    'Text with **bold**, *italic*, ~~strike~~, ==highlight==, `inline #notatag`, and #dev/orca #한글태그.',
    'Links: [Docs](https://example.com/docs) and [Mail](mailto:test@example.com).',
    '',
    '```ts',
    'const x = "#notatag" < 10',
    '```',
    '',
    '| Name | Score | Notes |',
    '| :--- | :---: | ---: |',
    '| **Alpha** | 95 | `ok` |',
    '| Beta | 88 | [[Alpha]] |',
  ].join('\n')

  const { bodyHtml } = renderObsidianMarkdown(md)
  assert.match(bodyHtml, /<strong>bold<\/strong>/)
  assert.match(bodyHtml, /<em>italic<\/em>/)
  assert.match(bodyHtml, /<del>strike<\/del>/)
  assert.match(bodyHtml, /<mark class="os-highlight">highlight<\/mark>/)
  assert.match(bodyHtml, /<code class="os-inline-code">inline #notatag<\/code>/)
  assert.match(bodyHtml, /<span class="os-tag" data-tag="dev\/orca">#dev\/orca<\/span>/)
  assert.match(bodyHtml, /<span class="os-tag" data-tag="한글태그">#한글태그<\/span>/)
  assert.ok(!bodyHtml.includes('data-tag="notatag"'))

  assert.match(bodyHtml, /<a class="os-link" href="https:\/\/example\.com\/docs"/)
  assert.match(bodyHtml, /<a class="os-link" href="mailto:test@example\.com"/)

  assert.match(bodyHtml, /<span class="os-codeblock-lang">ts<\/span>/)
  assert.match(bodyHtml, /const x = &quot;#notatag&quot; &lt; 10/)

  assert.match(bodyHtml, /<table class="os-table">/)
  assert.match(bodyHtml, /<th style="text-align:center">Score<\/th>/)
  assert.match(bodyHtml, /<td style="text-align:left"><strong>Alpha<\/strong><\/td>/)
  assert.match(bodyHtml, /<td style="text-align:right"><a class="os-wikilink" data-wikilink="Alpha"/)
})

test('renderObsidianMarkdown escapes HTML/XSS payloads across frontmatter, body, links, and wikilinks', () => {
  const md = [
    '---',
    'title: <script>alert("fm")</script>',
    'tags: [<img src=x onerror=alert(1)>]',
    '---',
    '<script>alert(1)</script>',
    '<img src="x" onerror="alert(2)">',
    'Bad link: [click](javascript:alert(3)) and [data](data:text/html,<script>alert(4)</script>)',
    'Quote test: it\'s fine and [[bad" onclick="alert(5)]]',
  ].join('\n')

  const { frontmatterHtml, bodyHtml } = renderObsidianMarkdown(md)
  assert.ok(!frontmatterHtml.includes('<script>'))
  assert.ok(!frontmatterHtml.includes('<img'))
  assert.ok(!bodyHtml.includes('<script>'))
  assert.ok(!bodyHtml.includes('<img'))
  assert.ok(!bodyHtml.includes('href="javascript:'))
  assert.ok(!bodyHtml.includes('href="data:'))
  assert.ok(!bodyHtml.includes('onclick="alert(5)"'))
  assert.match(bodyHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.ok(!bodyHtml.includes('data-tag="39"'))
})

test('renderObsidianMarkdown assigns checkbox indices and toggleCheckboxInSource toggles cleanly', () => {
  const md = [
    '---',
    'title: Checklist',
    '---',
    '- [ ] First task',
    '```md',
    '- [ ] Ignored inside code block',
    '```',
    '- [x] Second task',
    '> [!TODO]',
    '> - [ ] Third task in callout',
  ].join('\n')

  const { bodyHtml } = renderObsidianMarkdown(md)
  assert.match(bodyHtml, /data-checkbox-index="0"/)
  assert.match(bodyHtml, /data-checkbox-index="1" checked/)
  assert.match(bodyHtml, /data-checkbox-index="2"/)
  assert.ok(!bodyHtml.includes('data-checkbox-index="3"'))

  const toggled0 = toggleCheckboxInSource(md, 0)
  assert.match(toggled0, /- \[x\] First task/)
  assert.match(toggled0, /- \[ \] Ignored inside code block/)
  assert.match(toggled0, /- \[x\] Second task/)

  const toggled1 = toggleCheckboxInSource(md, 1)
  assert.match(toggled1, /- \[ \] First task/)
  assert.match(toggled1, /- \[ \] Second task/)

  const toggled2 = toggleCheckboxInSource(md, 2)
  assert.match(toggled2, /> - \[x\] Third task in callout/)

  // Out-of-range index leaves source untouched
  assert.equal(toggleCheckboxInSource(md, 99), md)
  assert.equal(toggleCheckboxInSource(md, -1), md)
})
