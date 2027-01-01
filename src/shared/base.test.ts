import { assert, test } from 'orca/testing'
import type { NoteSummary } from '../protocol'
import {
  defaultBaseConfig,
  parseBaseYaml,
  queryBaseNotes,
  serializeBaseYaml,
} from './base'

function sampleNotes(): NoteSummary[] {
  return [
    {
      path: 'Home.md',
      name: 'Home',
      title: 'Home',
      folder: '',
      tags: ['moc', 'orca'],
      outgoingLinks: ['Projects/Alpha.md'],
      backlinks: ['Projects/Alpha.md', 'Inbox/Idea.md'],
      updatedAt: 3000,
      size: 120,
    },
    {
      path: 'Projects/Alpha.md',
      name: 'Alpha',
      title: 'Alpha Spec',
      folder: 'Projects',
      tags: ['project', 'orca'],
      outgoingLinks: ['Home.md'],
      backlinks: ['Home.md'],
      updatedAt: 5000,
      size: 420,
    },
    {
      path: 'Inbox/Idea.md',
      name: 'Idea',
      title: 'Quick Idea',
      folder: 'Inbox',
      tags: ['draft'],
      outgoingLinks: ['Home.md'],
      backlinks: [],
      updatedAt: 1000,
      size: 80,
    },
  ]
}

test('serializeBaseYaml and parseBaseYaml round-trip filters, columns, and sort config', () => {
  const cfg = defaultBaseConfig('Project Tracker')
  cfg.filters.folder = 'Projects'
  cfg.filters.tag = 'orca'
  cfg.filters.query = 'spec'
  cfg.view.sortProperty = 'file.name'
  cfg.view.sortDirection = 'ASC'
  cfg.view.columns = ['file.name', 'file.folder', 'file.tags', 'file.backlinks']

  const yaml = serializeBaseYaml(cfg)
  assert.match(yaml, /type: table/)
  assert.match(yaml, /folder: "Projects"/)

  const parsed = parseBaseYaml(yaml)
  assert.equal(parsed.filters.folder, 'Projects')
  assert.equal(parsed.filters.tag, 'orca')
  assert.equal(parsed.filters.query, 'spec')
  assert.equal(parsed.view.name, 'Project Tracker')
  assert.equal(parsed.view.sortProperty, 'file.name')
  assert.equal(parsed.view.sortDirection, 'ASC')
  assert.deepEqual(parsed.view.columns, ['file.name', 'file.folder', 'file.tags', 'file.backlinks'])
})

test('parseBaseYaml gracefully handles empty or minimal YAML with sensible defaults', () => {
  const parsed = parseBaseYaml('')
  assert.equal(parsed.view.type, 'table')
  assert.equal(parsed.view.sortProperty, 'file.mtime')
  assert.equal(parsed.view.sortDirection, 'DESC')
  assert.ok(parsed.view.columns.includes('file.name'))
})

test('queryBaseNotes filters by folder, tag, query and sorts ASC/DESC', () => {
  const notes = sampleNotes()

  const allDesc = queryBaseNotes(notes, defaultBaseConfig())
  assert.deepEqual(
    allDesc.map((n) => n.path),
    ['Projects/Alpha.md', 'Home.md', 'Inbox/Idea.md']
  )

  const byTag = defaultBaseConfig()
  byTag.filters.tag = 'orca'
  byTag.view.sortProperty = 'file.name'
  byTag.view.sortDirection = 'ASC'
  assert.deepEqual(
    queryBaseNotes(notes, byTag).map((n) => n.path),
    ['Projects/Alpha.md', 'Home.md']
  )

  const byFolder = defaultBaseConfig()
  byFolder.filters.folder = 'Inbox'
  assert.deepEqual(
    queryBaseNotes(notes, byFolder).map((n) => n.path),
    ['Inbox/Idea.md']
  )
})
