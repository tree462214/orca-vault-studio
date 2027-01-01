import { mountObsidianStudio } from '../shared/app.ts'

const root = document.getElementById('app')

if (root) {
  mountObsidianStudio(root, { mode: 'editor' }).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    root.innerHTML = `<div class="obs-fatal"><strong>Vault Studio failed to start</strong><p>${message.replace(/</g, '&lt;')}</p></div>`
  })
}
