import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import type { Disposable, OrcaWorkerApi } from 'orca/worker'
import './protocol.ts'
import {
  createBase,
  createFolder,
  createNote,
  deleteBase,
  deleteFolder,
  deleteNote,
  readBase,
  readNote,
  renameFolder,
  renameNote,
  scanVault,
  searchNotes,
  writeBase,
  writeNote
} from './vault.ts'

const DEFAULT_VAULT_PATH = path.join(os.homedir(), 'Documents', 'Obsidian Vault')
const OVAULT_FILENAME = '.vault-studio.ovault'
const WATCH_DEBOUNCE_MS = 250

let activeWatcher: fs.FSWatcher | null = null
let debounceTimer: ReturnType<typeof setTimeout> | null = null
let disposables: Disposable[] = []
let workerEpoch = 0

function expandHomePath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (trimmed === '~') return os.homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2))
  }
  return trimmed
}

async function getVaultPath(orca: OrcaWorkerApi): Promise<string> {
  const configured = await orca.settings.get('vaultPath')
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return expandHomePath(configured)
  }
  return DEFAULT_VAULT_PATH
}

function isIgnoredWatchPath(filename: string | null): boolean {
  if (!filename) return false
  const normalized = filename.replace(/\\/g, '/')
  const parts = normalized.split('/')
  return parts.some((part) => part.startsWith('.') || part === 'node_modules')
}

function stopWatcher(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (activeWatcher !== null) {
    try {
      activeWatcher.close()
    } catch {
      // Ignore watcher close errors during shutdown.
    }
    activeWatcher = null
  }
}

function startWatcher(orca: OrcaWorkerApi, vaultPath: string, epoch: number): void {
  stopWatcher()
  if (epoch !== workerEpoch) return

  let pendingPath: string | undefined

  try {
    const watcher = fs.watch(vaultPath, { recursive: true }, (_eventType, filename) => {
      if (epoch !== workerEpoch) return
      const nameStr =
        typeof filename === 'string'
          ? filename
          : filename && typeof filename === 'object' && 'toString' in filename
            ? String(filename)
            : null

      if (isIgnoredWatchPath(nameStr)) return
      if (nameStr) {
        pendingPath = nameStr.replace(/\\/g, '/')
      }

      if (debounceTimer !== null) {
        clearTimeout(debounceTimer)
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null
        if (epoch !== workerEpoch) return
        const changedPath = pendingPath
        pendingPath = undefined
        orca.panels.post('vault.changed', {
          reason: 'watch',
          ...(changedPath ? { path: changedPath } : {}),
          updatedAt: Date.now()
        })
      }, WATCH_DEBOUNCE_MS)
    })

    watcher.on('error', (err) => {
      orca.log(`Vault watcher error: ${err instanceof Error ? err.message : String(err)}`)
    })

    activeWatcher = watcher
  } catch (err) {
    orca.log(
      `Vault watcher not started for ${vaultPath}: ${err instanceof Error ? err.message : String(err)}`
    )
  }
}

async function openStudioTab(
  orca: OrcaWorkerApi,
  notePath?: string
): Promise<{ ok: true; openedPath: string; fallback?: boolean }> {
  const currentVaultPath = await getVaultPath(orca)

  if (typeof notePath === 'string' && notePath.trim().length > 0) {
    await orca.storage.set('activeNotePath', notePath)
  }

  let focusedWorkspaceId: string | undefined
  let focusedDisplayName: string | undefined

  try {
    const ctx = await orca.host.call('workspace.readContext')
    if (ctx) {
      focusedWorkspaceId = ctx.workspaceId
      focusedDisplayName = ctx.displayName
    }
  } catch (err) {
    orca.log(`workspace.readContext failed: ${err instanceof Error ? err.message : String(err)}`)
  }

  let targetWorkspace:
    | { id: string; path: string; hostId: string | null; name: string }
    | undefined

  try {
    const listed = await orca.host.call('workspace.list')
    const workspaces = listed?.workspaces ?? []
    if (focusedWorkspaceId) {
      targetWorkspace = workspaces.find((ws) => ws.id === focusedWorkspaceId)
    }
    if (!targetWorkspace && focusedDisplayName) {
      targetWorkspace = workspaces.find((ws) => ws.name === focusedDisplayName)
    }
  } catch (err) {
    orca.log(`workspace.list failed: ${err instanceof Error ? err.message : String(err)}`)
  }

  const isLocalWorkspace =
    targetWorkspace !== undefined &&
    (targetWorkspace.hostId === null || targetWorkspace.hostId === 'local') &&
    typeof targetWorkspace.path === 'string' &&
    targetWorkspace.path.trim().length > 0

  const targetDir = isLocalWorkspace ? targetWorkspace!.path : currentVaultPath
  const openedPath = path.join(targetDir, OVAULT_FILENAME)
  const ovaultPayload = JSON.stringify(
    {
      vaultPath: currentVaultPath,
      notePath: notePath ?? null
    },
    null,
    2
  )

  try {
    await fsp.mkdir(targetDir, { recursive: true })
    await fsp.writeFile(openedPath, `${ovaultPayload}\n`, 'utf8')
  } catch (err) {
    orca.log(`Failed writing ${openedPath}: ${err instanceof Error ? err.message : String(err)}`)
  }

  const workspaceId = targetWorkspace?.id ?? focusedWorkspaceId
  if (!workspaceId || !isLocalWorkspace) {
    return { ok: true, openedPath, fallback: true }
  }

  try {
    await orca.host.call('editor.open', {
      workspaceId,
      path: OVAULT_FILENAME
    })
    return { ok: true, openedPath }
  } catch (err) {
    orca.log(`editor.open failed: ${err instanceof Error ? err.message : String(err)}`)
    return { ok: true, openedPath, fallback: true }
  }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  // Clean up any previous state if reactivated in tests.
  deactivate()
  const epoch = ++workerEpoch

  disposables.push(
    orca.panels.handle('vault.snapshot', async () => {
      const vaultPath = await getVaultPath(orca)
      return scanVault(vaultPath)
    }),

    orca.panels.handle('note.read', async (input) => {
      const vaultPath = await getVaultPath(orca)
      return readNote(vaultPath, input.path)
    }),

    orca.panels.handle('note.write', async (input) => {
      const vaultPath = await getVaultPath(orca)
      const result = await writeNote(vaultPath, input.path, input.content)
      orca.panels.post('vault.changed', {
        reason: 'write',
        path: input.path,
        updatedAt: result.updatedAt
      })
      return result
    }),

    orca.panels.handle('note.create', async (input) => {
      const vaultPath = await getVaultPath(orca)
      const doc = await createNote(vaultPath, input.path, input.content)
      orca.panels.post('vault.changed', {
        reason: 'create',
        path: doc.path,
        updatedAt: doc.updatedAt
      })
      return doc
    }),

    orca.panels.handle('note.delete', async (input) => {
      const vaultPath = await getVaultPath(orca)
      const result = await deleteNote(vaultPath, input.path)
      orca.panels.post('vault.changed', {
        reason: 'delete',
        path: input.path,
        updatedAt: Date.now()
      })
      return result
    }),

    orca.panels.handle('note.rename', async (input) => {
      const vaultPath = await getVaultPath(orca)
      const result = await renameNote(
        vaultPath,
        input.oldPath,
        input.newPath,
        input.updateLinks !== false
      )
      orca.panels.post('vault.changed', {
        reason: 'write',
        path: result.path,
        updatedAt: Date.now()
      })
      return result
    }),

    orca.panels.handle('note.search', async (input) => {
      const vaultPath = await getVaultPath(orca)
      const hits = await searchNotes(vaultPath, input.query, input.tag)
      return { hits }
    }),

    orca.panels.handle('folder.create', async (input) => {
      const vaultPath = await getVaultPath(orca)
      const result = await createFolder(vaultPath, input.path)
      orca.panels.post('vault.changed', {
        reason: 'create',
        path: result.path,
        updatedAt: Date.now()
      })
      return result
    }),

    orca.panels.handle('folder.rename', async (input) => {
      const vaultPath = await getVaultPath(orca)
      const result = await renameFolder(vaultPath, input.oldPath, input.newPath)
      orca.panels.post('vault.changed', {
        reason: 'write',
        path: result.path,
        updatedAt: Date.now()
      })
      return result
    }),

    orca.panels.handle('folder.delete', async (input) => {
      const vaultPath = await getVaultPath(orca)
      const result = await deleteFolder(vaultPath, input.path)
      orca.panels.post('vault.changed', {
        reason: 'delete',
        path: input.path,
        updatedAt: Date.now()
      })
      return result
    }),

    orca.panels.handle('base.read', async (input) => {
      const vaultPath = await getVaultPath(orca)
      return readBase(vaultPath, input.path)
    }),

    orca.panels.handle('base.write', async (input) => {
      const vaultPath = await getVaultPath(orca)
      const result = await writeBase(vaultPath, input.path, input.content)
      orca.panels.post('vault.changed', {
        reason: 'write',
        path: input.path,
        updatedAt: result.updatedAt
      })
      return result
    }),

    orca.panels.handle('base.create', async (input) => {
      const vaultPath = await getVaultPath(orca)
      const created = await createBase(vaultPath, input.path, input.content)
      orca.panels.post('vault.changed', {
        reason: 'create',
        path: created.path,
        updatedAt: created.updatedAt
      })
      return created
    }),

    orca.panels.handle('base.delete', async (input) => {
      const vaultPath = await getVaultPath(orca)
      const result = await deleteBase(vaultPath, input.path)
      orca.panels.post('vault.changed', {
        reason: 'delete',
        path: input.path,
        updatedAt: Date.now()
      })
      return result
    }),

    orca.panels.handle('studio.openTab', async (input) => {
      return openStudioTab(orca, input?.notePath)
    }),

    orca.commands.register('open-studio-tab', async (args) => {
      let notePath: string | undefined
      if (typeof args === 'string') {
        notePath = args
      } else if (
        args &&
        typeof args === 'object' &&
        'notePath' in args &&
        typeof (args as { notePath?: unknown }).notePath === 'string'
      ) {
        notePath = (args as { notePath: string }).notePath
      }
      return openStudioTab(orca, notePath)
    }),

    orca.settings.onDidChange((change) => {
      if (change.key !== 'vaultPath' || epoch !== workerEpoch) return
      void getVaultPath(orca).then((nextPath) => {
        if (epoch !== workerEpoch) return
        startWatcher(orca, nextPath, epoch)
        orca.panels.post('vault.changed', {
          reason: 'settings',
          updatedAt: Date.now()
        })
      })
    })
  )

  const initialVaultPath = await getVaultPath(orca)
  if (epoch === workerEpoch) {
    startWatcher(orca, initialVaultPath, epoch)
  }
}

export function deactivate(): void {
  workerEpoch += 1
  stopWatcher()
  for (const d of disposables) {
    try {
      d.dispose()
    } catch {
      // Ignore disposal errors.
    }
  }
  disposables = []
}
