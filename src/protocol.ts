// Shared worker <-> panel/editor contract for Vault Studio.

export interface VaultTreeNode {
  name: string
  path: string
  kind: 'folder' | 'note' | 'base'
  children?: VaultTreeNode[]
}

export interface NoteSummary {
  path: string
  name: string
  title: string
  folder: string
  tags: string[]
  outgoingLinks: string[]
  backlinks: string[]
  updatedAt: number
  size: number
}

export interface GraphNode {
  id: string
  label: string
  folder: string
  tags: string[]
  degree: number
  unresolved?: boolean
}

export interface GraphEdge {
  source: string
  target: string
}

export interface VaultSnapshot {
  vaultPath: string
  exists: boolean
  tree: VaultTreeNode[]
  notes: NoteSummary[]
  graph: {
    nodes: GraphNode[]
    edges: GraphEdge[]
  }
  tags: Array<{ tag: string; count: number }>
  updatedAt: number
}

export interface NoteDocument {
  path: string
  name: string
  title: string
  content: string
  frontmatter: Record<string, unknown>
  tags: string[]
  outgoingLinks: string[]
  backlinks: string[]
  updatedAt: number
}

export interface SearchHit {
  path: string
  title: string
  folder: string
  tags: string[]
  snippet: string
  matchType: 'title' | 'tag' | 'content'
}

export interface VaultChangedEvent {
  reason: 'watch' | 'write' | 'create' | 'delete' | 'settings'
  path?: string
  updatedAt: number
}

declare module 'orca' {
  interface PluginRequests {
    'vault.snapshot': { input?: { force?: boolean }; output: VaultSnapshot }
    'note.read': { input: { path: string }; output: NoteDocument }
    'note.write': { input: { path: string; content: string }; output: { ok: true; updatedAt: number } }
    'note.create': { input: { path: string; content?: string }; output: NoteDocument }
    'note.delete': { input: { path: string }; output: { ok: true } }
    'note.rename': {
      input: { oldPath: string; newPath: string; updateLinks?: boolean }
      output: { ok: true; path: string; updatedFiles: number }
    }
    'note.search': { input: { query: string; tag?: string }; output: { hits: SearchHit[] } }
    'folder.create': { input: { path: string }; output: { ok: true; path: string } }
    'folder.rename': { input: { oldPath: string; newPath: string }; output: { ok: true; path: string } }
    'folder.delete': { input: { path: string }; output: { ok: true } }
    'base.read': { input: { path: string }; output: { path: string; name: string; content: string; updatedAt: number } }
    'base.write': { input: { path: string; content: string }; output: { ok: true; updatedAt: number } }
    'base.create': { input: { path: string; content?: string }; output: { path: string; name: string; content: string; updatedAt: number } }
    'base.delete': { input: { path: string }; output: { ok: true } }
    'studio.openTab': { input?: { notePath?: string }; output: { ok: true; openedPath: string; fallback?: boolean } }
  }
  interface PluginPanelEvents {
    'vault.changed': VaultChangedEvent
  }
}
