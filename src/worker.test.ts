import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import {
  extractTags,
  extractWikiLinks,
  parseFrontmatter,
  resolveSafeVaultPath
} from './vault.ts'
import * as workerModule from './worker.ts'

function createTempVault(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vault-studio-test-'))
}

function writeFileSync(root: string, rel: string, content: string): void {
  const full = path.join(root, rel)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, content, 'utf8')
}

test('vault helpers parse frontmatter, tags, wikilinks, and reject traversal', () => {
  const root = createTempVault()
  try {
    const raw = [
      '---',
      'title: "Alpha Spec"',
      'tags: [project/core, "#review"]',
      'aliases:',
      '  - Alpha',
      '  - Spec A',
      '---',
      'Intro with #inline-tag and https://example.com/page#not-a-tag.',
      'Links: [[Beta]], [[Beta|Alias]], [[Projects/Gamma#Overview]], [[MissingNote]].',
      '```ts',
      '// #code-tag and [[IgnoredLink]] should not be parsed',
      'const x = "#fake"',
      '```',
      'Trailing #Inline-Tag duplicate.'
    ].join('\n')

    const { frontmatter, body } = parseFrontmatter(raw)
    assert.equal(frontmatter.title, 'Alpha Spec')
    assert.deepEqual(frontmatter.tags, ['project/core', '#review'])
    assert.deepEqual(frontmatter.aliases, ['Alpha', 'Spec A'])

    const tags = extractTags(frontmatter, body)
    assert.deepEqual(tags, ['project/core', 'review', 'inline-tag'])

    const links = extractWikiLinks(body)
    assert.deepEqual(links, ['Beta', 'Projects/Gamma', 'MissingNote'])

    const safe = resolveSafeVaultPath(root, 'Projects/Gamma.md')
    assert.equal(safe, path.resolve(root, 'Projects/Gamma.md'))

    assert.throws(() => resolveSafeVaultPath(root, '../secret.md'))
    assert.throws(() => resolveSafeVaultPath(root, 'Projects/../../secret.md'))
    assert.throws(() => resolveSafeVaultPath(root, '/etc/passwd'))
    assert.throws(() => resolveSafeVaultPath(root, ''))
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('vault.snapshot builds sorted tree, backlinks, graph nodes/edges, and tag counts', async () => {
  const root = createTempVault()
  try {
    // Hidden folders & node_modules should be ignored
    writeFileSync(root, '.obsidian/config.md', '# Hidden config')
    writeFileSync(root, '.trash/deleted.md', '# Deleted')
    writeFileSync(root, '.git/HEAD.md', '# Git')
    writeFileSync(root, 'node_modules/pkg/readme.md', '# Pkg')

    // Real notes
    writeFileSync(
      root,
      'Index.md',
      [
        '---',
        'title: Home Index',
        'tags:',
        '  - hub',
        '  - overview',
        '---',
        'See [[Projects/Alpha|Alpha Project]], [[beta#Details]], and [[Ghost Note]].',
        'Duplicate link [[Projects/Alpha]] and #hub.'
      ].join('\n')
    )
    writeFileSync(
      root,
      'Projects/Alpha.md',
      [
        '---',
        'tags: [hub, work]',
        '---',
        'Back to [[Index]] and [[Ghost Note]].'
      ].join('\n')
    )
    writeFileSync(root, 'Beta.md', 'Standalone note mentioning #work and [[alpha]].')

    const host = mockHost({ settings: { vaultPath: root } })
    const worker = await mountWorker(workerModule, { host })

    try {
      const snapshot = await worker.request('vault.snapshot')
      assert.equal(snapshot.exists, true)
      assert.equal(snapshot.vaultPath, root)

      // Tree: folders first (Projects), then notes alphabetical (Beta, Index)
      assert.deepEqual(
        snapshot.tree.map((n) => ({ name: n.name, kind: n.kind })),
        [
          { name: 'Projects', kind: 'folder' },
          { name: 'Beta', kind: 'note' },
          { name: 'Index', kind: 'note' }
        ]
      )
      assert.deepEqual(snapshot.tree[0].children, [
        { name: 'Alpha', path: 'Projects/Alpha.md', kind: 'note' }
      ])

      // Notes & backlinks
      const indexNote = snapshot.notes.find((n) => n.path === 'Index.md')
      const alphaNote = snapshot.notes.find((n) => n.path === 'Projects/Alpha.md')
      const betaNote = snapshot.notes.find((n) => n.path === 'Beta.md')

      assert.ok(indexNote && alphaNote && betaNote)
      assert.equal(indexNote.title, 'Home Index')
      assert.deepEqual(indexNote.outgoingLinks, ['Projects/Alpha.md', 'Beta.md', 'Ghost Note'])
      assert.deepEqual(indexNote.backlinks, ['Projects/Alpha.md'])

      // Beta links to [[alpha]] case-insensitively -> Projects/Alpha.md
      assert.deepEqual(alphaNote.backlinks, ['Beta.md', 'Index.md'])
      assert.deepEqual(betaNote.backlinks, ['Index.md'])

      // Graph: 3 real notes + 1 unresolved node ("Ghost Note")
      assert.equal(snapshot.graph.nodes.length, 4)
      const ghostNode = snapshot.graph.nodes.find((n) => n.id === 'Ghost Note')
      assert.ok(ghostNode)
      assert.equal(ghostNode.unresolved, true)
      assert.equal(ghostNode.degree, 2)

      // Deduplicated edges:
      // Index -> Alpha, Index -> Beta, Index -> Ghost Note (3)
      // Alpha -> Index, Alpha -> Ghost Note (2)
      // Beta -> Alpha (1)
      // Total = 6 edges
      assert.equal(snapshot.graph.edges.length, 6)

      const alphaNodeGraph = snapshot.graph.nodes.find((n) => n.id === 'Projects/Alpha.md')
      assert.ok(alphaNodeGraph)
      // Alpha has 2 outgoing + 2 incoming = degree 4
      assert.equal(alphaNodeGraph.degree, 4)

      // Aggregated tags sorted by count desc: hub (2), work (2), overview (1)
      assert.deepEqual(snapshot.tags, [
        { tag: 'hub', count: 2 },
        { tag: 'work', count: 2 },
        { tag: 'overview', count: 1 }
      ])
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('note CRUD, search, and path traversal rejection via worker RPC', async () => {
  const root = createTempVault()
  try {
    const host = mockHost({ settings: { vaultPath: root } })
    const worker = await mountWorker(workerModule, { host })

    try {
      // Create note without .md extension in nested folder
      const created = await worker.request('note.create', {
        path: 'Guides/Getting Started',
        content: '---\ntitle: Getting Started\ntags: [docs]\n---\nWelcome to Vault Studio #guide'
      })
      assert.equal(created.path, 'Guides/Getting Started.md')
      assert.equal(created.title, 'Getting Started')
      assert.deepEqual(created.tags, ['docs', 'guide'])

      // Refuses overwrite if file already exists
      await assert.rejects(
        () => worker.request('note.create', { path: 'Guides/Getting Started', content: 'overwrite' }),
        (err: unknown) => {
          return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'conflict'
        }
      )

      // Read note
      const readBack = await worker.request('note.read', { path: 'Guides/Getting Started.md' })
      assert.equal(readBack.content.includes('Welcome to Vault Studio'), true)

      // Write note
      const writeRes = await worker.request('note.write', {
        path: 'Guides/Getting Started.md',
        content: '---\ntitle: Getting Started\ntags: [docs, updated]\n---\nNow covers Graph View search.'
      })
      assert.equal(writeRes.ok, true)
      assert.equal(typeof writeRes.updatedAt, 'number')

      // Search by content & tag filter
      const contentHits = await worker.request('note.search', { query: 'Graph View' })
      assert.equal(contentHits.hits.length, 1)
      assert.equal(contentHits.hits[0].matchType, 'content')
      assert.equal(contentHits.hits[0].path, 'Guides/Getting Started.md')

      const tagHits = await worker.request('note.search', { query: '', tag: '#updated' })
      assert.equal(tagHits.hits.length, 1)
      assert.equal(tagHits.hits[0].matchType, 'tag')

      const missTagHits = await worker.request('note.search', { query: 'Graph', tag: 'nonexistent' })
      assert.equal(missTagHits.hits.length, 0)

      // Path traversal rejection on RPC handlers
      await assert.rejects(() => worker.request('note.read', { path: '../outside.md' }))
      await assert.rejects(() =>
        worker.request('note.write', { path: '../../evil.md', content: 'nope' })
      )
      await assert.rejects(() => worker.request('note.create', { path: '/tmp/abs-note' }))
      await assert.rejects(() => worker.request('note.delete', { path: '../outside.md' }))

      // Delete note
      const delRes = await worker.request('note.delete', { path: 'Guides/Getting Started.md' })
      assert.deepEqual(delRes, { ok: true })
      await assert.rejects(() => worker.request('note.read', { path: 'Guides/Getting Started.md' }))

      // Verify vault.changed posts emitted for create, write, delete
      const reasons = worker.posts
        .filter((p) => p.event === 'vault.changed')
        .map((p) => (p.payload as { reason: string }).reason)
      assert.equal(reasons.includes('create'), true)
      assert.equal(reasons.includes('write'), true)
      assert.equal(reasons.includes('delete'), true)
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('studio.openTab opens .vault-studio.ovault in local workspace and handles fallback', async () => {
  const vaultDir = createTempVault()
  const wsDir = createTempVault()
  try {
    // Case 1: Focused local workspace available
    const hostWithWs = mockHost({
      settings: { vaultPath: vaultDir },
      results: {
        'workspace.readContext': {
          workspaceId: 'ws-1',
          branch: 'main',
          displayName: 'Local Workspace',
          terminals: []
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-1',
              kind: 'folder',
              name: 'Local Workspace',
              path: wsDir,
              branch: null,
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'editor.open': { opened: true }
      }
    })

    const worker1 = await mountWorker(workerModule, { host: hostWithWs })
    try {
      const res = await worker1.request('studio.openTab', { notePath: 'Index.md' })
      assert.equal(res.ok, true)
      assert.equal(res.fallback, undefined)
      assert.equal(res.openedPath, path.join(wsDir, '.vault-studio.ovault'))
      assert.equal(hostWithWs.data().storage.activeNotePath, 'Index.md')

      const written = JSON.parse(fs.readFileSync(res.openedPath, 'utf8'))
      assert.deepEqual(written, { vaultPath: vaultDir, notePath: 'Index.md' })
      assert.deepEqual(hostWithWs.callsOf('editor.open'), [
        { workspaceId: 'ws-1', path: '.vault-studio.ovault' }
      ])
      assert.deepEqual(worker1.refusals, [])
    } finally {
      await worker1.deactivate()
    }

    // Case 2: No focused workspace -> fallback without crashing
    const hostNoWs = mockHost({
      settings: { vaultPath: vaultDir },
      results: {
        'workspace.readContext': null,
        'workspace.list': { workspaces: [], truncated: false }
      }
    })
    const worker2 = await mountWorker(workerModule, { host: hostNoWs })
    try {
      const cmdRes = (await worker2.command('open-studio-tab', { notePath: 'Daily.md' })) as {
        ok: boolean
        openedPath: string
        fallback?: boolean
      }
      assert.equal(cmdRes.ok, true)
      assert.equal(cmdRes.fallback, true)
      assert.equal(cmdRes.openedPath, path.join(vaultDir, '.vault-studio.ovault'))
      assert.equal(hostNoWs.data().storage.activeNotePath, 'Daily.md')
      assert.deepEqual(worker2.refusals, [])
    } finally {
      await worker2.deactivate()
    }

    // Case 3: editor.open rejects -> returns fallback: true without crashing
    const hostEditorErr = mockHost({
      settings: { vaultPath: vaultDir },
      results: {
        'workspace.readContext': {
          workspaceId: 'ws-2',
          branch: 'main',
          displayName: 'Err Workspace',
          terminals: []
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws-2',
              kind: 'folder',
              name: 'Err Workspace',
              path: wsDir,
              branch: null,
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'editor.open': () => {
          throw hostError('action_failed', 'Window unavailable')
        }
      }
    })
    const worker3 = await mountWorker(workerModule, { host: hostEditorErr })
    try {
      const res = await worker3.request('studio.openTab', { notePath: 'Fallback.md' })
      assert.equal(res.ok, true)
      assert.equal(res.fallback, true)
      assert.equal(res.openedPath, path.join(wsDir, '.vault-studio.ovault'))
      assert.deepEqual(worker3.refusals, [])
    } finally {
      await worker3.deactivate()
    }
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true })
    fs.rmSync(wsDir, { recursive: true, force: true })
  }
})

test('non-existent vault returns exists:false and fs.watch emits debounced vault.changed', async () => {
  const missingRoot = path.join(os.tmpdir(), `vault-studio-missing-${Date.now()}`)
  const missingHost = mockHost({ settings: { vaultPath: missingRoot } })
  const missingWorker = await mountWorker(workerModule, { host: missingHost })
  try {
    const snap = await missingWorker.request('vault.snapshot')
    assert.equal(snap.exists, false)
    assert.deepEqual(snap.notes, [])
    assert.deepEqual(snap.tree, [])
    assert.deepEqual(missingWorker.refusals, [])
  } finally {
    await missingWorker.deactivate()
  }

  const watchedRoot = createTempVault()
  try {
    const host = mockHost({ settings: { vaultPath: watchedRoot } })
    const worker = await mountWorker(workerModule, { host })
    try {
      await new Promise((resolve) => setTimeout(resolve, 60))
      writeFileSync(watchedRoot, 'External.md', '# Updated externally')
      const deadline = Date.now() + 1800
      let watchPosts: typeof worker.posts = []
      while (Date.now() < deadline) {
        watchPosts = worker.posts.filter(
          (p) =>
            p.event === 'vault.changed' &&
            (p.payload as { reason?: string } | undefined)?.reason === 'watch'
        )
        if (watchPosts.length >= 1) break
        await new Promise((resolve) => setTimeout(resolve, 60))
      }
      assert.equal(watchPosts.length >= 1, true)
      assert.deepEqual(worker.refusals, [])
    } finally {
      await worker.deactivate()
    }
  } finally {
    fs.rmSync(watchedRoot, { recursive: true, force: true })
  }
})

test('folder.create, folder.rename, folder.delete and path traversal rejection via worker RPC', async () => {
  const vaultDir = createTempVault()
  const host = mockHost({ settings: { vaultPath: vaultDir } })
  const worker = await mountWorker(workerModule, { host })
  try {
    const created = await worker.request('folder.create', { path: 'Projects/Alpha' })
    assert.equal(created.ok, true)
    assert.equal(created.path, 'Projects/Alpha')

    await worker.request('note.create', { path: 'Projects/Alpha/Spec.md', content: '# Spec' })

    const renamed = await worker.request('folder.rename', {
      oldPath: 'Projects/Alpha',
      newPath: 'Projects/Beta'
    })
    assert.equal(renamed.ok, true)
    assert.equal(renamed.path, 'Projects/Beta')

    const snapAfterRename = await worker.request('vault.snapshot', { force: true })
    assert.ok(snapAfterRename.notes.some((n) => n.path === 'Projects/Beta/Spec.md'))

    const deleted = await worker.request('folder.delete', { path: 'Projects/Beta' })
    assert.equal(deleted.ok, true)

    const snapAfterDelete = await worker.request('vault.snapshot', { force: true })
    assert.equal(snapAfterDelete.notes.length, 0)

    await assert.rejects(
      () => worker.request('folder.create', { path: '../outside' }),
      /outside|invalid|traversal|escape|vault/i
    )
    await assert.rejects(
      () => worker.request('folder.delete', { path: '' }),
      /required|root|invalid|empty/i
    )
  } finally {
    await worker.deactivate()
    fs.rmSync(vaultDir, { recursive: true, force: true })
  }
})

test('base.create, base.read, base.write, base.delete and vault.snapshot tree listing for .base files', async () => {
  const vaultDir = createTempVault()
  const host = mockHost({ settings: { vaultPath: vaultDir } })
  const worker = await mountWorker(workerModule, { host })
  try {
    const created = await worker.request('base.create', {
      path: 'Views/Tasks.base',
      content: 'views:\n  - type: table\n    name: "Tasks"\n'
    })
    assert.equal(created.path, 'Views/Tasks.base')
    assert.equal(created.name, 'Tasks')

    const snap = await worker.request('vault.snapshot', { force: true })
    const viewsFolder = snap.tree.find((n) => n.kind === 'folder' && n.name === 'Views')
    assert.ok(viewsFolder)
    assert.ok(viewsFolder.children?.some((c) => c.kind === 'base' && c.path === 'Views/Tasks.base'))

    await worker.request('base.write', {
      path: 'Views/Tasks.base',
      content: 'views:\n  - type: table\n    name: "Updated Tasks"\n'
    })
    const read = await worker.request('base.read', { path: 'Views/Tasks.base' })
    assert.match(read.content, /Updated Tasks/)

    const deleted = await worker.request('base.delete', { path: 'Views/Tasks.base' })
    assert.equal(deleted.ok, true)
  } finally {
    await worker.deactivate()
    fs.rmSync(vaultDir, { recursive: true, force: true })
  }
})

test('note.rename moves note and automatically updates wikilinks across vault while skipping code blocks', async () => {
  const vaultDir = createTempVault()
  const host = mockHost({ settings: { vaultPath: vaultDir } })
  const worker = await mountWorker(workerModule, { host })
  try {
    await worker.request('note.create', { path: 'Alpha.md', content: '# Alpha\nHello' })
    await worker.request('note.create', {
      path: 'Home.md',
      content: [
        'See [[Alpha]] and [[Alpha|Alias]] and [[Alpha#Details]].',
        '```md',
        '[[Alpha]] inside code must not change',
        '```',
      ].join('\n'),
    })

    const renamed = await worker.request('note.rename', {
      oldPath: 'Alpha.md',
      newPath: 'Projects/Alpha V2.md',
      updateLinks: true,
    })
    assert.equal(renamed.ok, true)
    assert.equal(renamed.path, 'Projects/Alpha V2.md')
    assert.equal(renamed.updatedFiles, 1)

    const home = await worker.request('note.read', { path: 'Home.md' })
    assert.match(home.content, /\[\[Projects\/Alpha V2\]\]/)
    assert.match(home.content, /\[\[Projects\/Alpha V2\|Alias\]\]/)
    assert.match(home.content, /\[\[Projects\/Alpha V2#Details\]\]/)
    assert.match(home.content, /\[\[Alpha\]\] inside code must not change/)

    await assert.rejects(
      () => worker.request('note.rename', { oldPath: 'Home.md', newPath: '../escape.md' }),
      /outside|invalid|traversal|escape|vault/i
    )
  } finally {
    await worker.deactivate()
    fs.rmSync(vaultDir, { recursive: true, force: true })
  }
})
