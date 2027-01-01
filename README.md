# Vault Studio (for Obsidian-compatible vaults in Orca)

An independent community plugin that brings your local Markdown / Obsidian-compatible vault directly inside **Orca** — with a line-by-line Live Preview editor, drag-and-drop multi-pane splitting, `.base` table views, interactive Global & Local Graph Views, Command Palette, Quick Switcher, Daily Notes, and real-time `fs.watch` sync with AI agents & MCP servers.

> **Trademark Notice:** Vault Studio is an independent open-source community plugin for Orca. It is **not** affiliated with, endorsed by, or sponsored by Obsidian (Dynalist Inc.). "Obsidian" is a trademark of Dynalist Inc.

Zero external runtime dependencies. Offline-safe. 100% compatible with standard local `.md` and `.base` vault files.

---

## When to Use Vault Studio

Vault Studio is built for people who want a **complete, multi-pane Markdown knowledge workspace directly inside an Orca tab** — so you can read, write, connect, and organize your vault alongside your coding agents without switching apps.

It is a great fit when you want:
- **In-place editing & multi-pane flow**: Edit notes with line-by-line Live Preview, drag tabs or sidebar files to split panes in any direction, and keep multiple notes, `.base` tables, and graphs side by side.
- **Knowledge navigation in one place**: Jump quickly with `Cmd/Ctrl + O` (Quick Switcher) and `Cmd/Ctrl + P` (Command Palette), browse Backlinks / Unlinked Mentions / Outline / Local Graph in the right sidebar, and rename or move notes with automatic `[[wikilink]]` updates.
- **Live sync with coding agents**: Automatic `fs.watch` syncing keeps your tree, graphs, and open tabs up to date whenever external editors or MCP agents update your vault, with conflict protection for unsaved edits.

---

## Features

### Workspace & Navigation
- **Drag-and-Drop Multi-Pane Splitting**: Drag any tab header or sidebar file onto any pane's left, right, top, bottom, or center zone to split horizontally/vertically or stack tabs, with draggable split resizers and shared live buffers across panes.
- **New Tab Launcher (`+`)**: Choose between creating a blank Markdown note, opening Graph View, creating a new `.base` table, or jumping to recent notes.
- **Vault Explorer & Folder Management**: Tree view with search, `#tag` filtering, Bookmarks, Daily Notes (`Daily/YYYY-MM-DD.md`), folder create/rename/delete context menus, and drag-and-drop note-to-folder moving with automatic `[[wikilink]]` rewriting.
- **Quick Switcher (`Cmd/Ctrl + O`) & Command Palette (`Cmd/Ctrl + P`)**: Keyboard-first navigation, right-split opening (`Shift+Enter`), and instant command execution.
- **Navigation History**: Back (`Cmd/Ctrl + [`) and Forward (`Cmd/Ctrl + ]`) across notes.

### Editing & Knowledge Graph
- **Line-by-Line Live Preview**: Renders YAML frontmatter cards, headings, callouts (`> [!NOTE]`, `[!TIP]`, `[!WARNING]`, etc.), interactive checkboxes, GFM tables, code blocks, `#tags`, and `[[wikilinks]]` while keeping inline formatting visible on the active line.
- **Inline Autocomplete**: Type `[[` for vault note suggestions or `#` for tag suggestions.
- **Formatting Hotkeys**: `Cmd/Ctrl + B` (bold), `Cmd/Ctrl + I` (italic), `Cmd/Ctrl + E` (code), `Cmd/Ctrl + Shift + H` (highlight), `Cmd/Ctrl + Shift + X` (strikethrough), `Cmd/Ctrl + L` (toggle checkbox), `Cmd/Ctrl + F` (find & replace), `Cmd/Ctrl + S` (save).
- **Bases (`.base`) Table View**: Standard YAML `.base` files rendered as interactive sortable tables with folder/tag/keyword filters and auto-save.
- **Right Sidebar (`Links` · `Outline` · `Local Graph`)**: Linked mentions (backlinks), outgoing links, 1-click **Unlinked mentions** linking, heading outline navigation, and a 1-hop Local Graph.
- **Interactive Global Graph View**: Canvas force-directed graph with zoom, pan, node dragging, hover neighborhood highlighting, and search/tag filtering.
- **Real-Time MCP / External Sync**: Background `fs.watch` worker detects external edits and updates trees, graphs, and open notes automatically (with inline conflict protection if a note has unsaved changes).

---

## Configuration

Open **Orca Settings → Plugins → Vault Studio → Vault Path** and set the path to your local vault folder (default: `~/Documents/Obsidian Vault`, supports `~/` expansion).

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Cmd/Ctrl + O` | Quick Switcher (open note/base, `Shift+Enter` for right split) |
| `Cmd/Ctrl + P` | Command Palette |
| `Cmd/Ctrl + F` | Find & Replace in current note |
| `Cmd/Ctrl + K` | Focus sidebar vault search |
| `Cmd/Ctrl + S` | Save immediately (600ms auto-save is also enabled) |
| `Cmd/Ctrl + [` / `]` | Navigate Back / Forward |
| `Cmd/Ctrl + B` / `I` / `E` | Bold / Italic / Inline code |
| `Cmd/Ctrl + Shift + H` / `X` | Highlight / Strikethrough |
| `Cmd/Ctrl + L` | Toggle task checkbox on current line |

---

## Security & Permissions

- **`trusted-worker`**: Reads, writes, and watches files strictly inside your configured vault folder (with path-traversal protection).
- **`settings:own` / `storage:own`**: Stores your vault path, active note, and bookmarks.
- **`workspace:read` / `workspace:write`**: Opens `.vault-studio.ovault` in your active Orca workspace tab when clicking **Open in Tab**.
- **No network access**: Zero external CDN calls; all rendering is XSS-escaped and runs locally.

---

## License

MIT — see [LICENSE](./LICENSE).
