# Vaultline

**Live Preview for Markdown vaults in VS Code.** Click the book icon at the top of a Markdown file and the note turns into an Obsidian-style live preview: headings, links and checkboxes render in place, and you keep typing. Every change goes straight into the `.md` file.

Built for notes kept in Git (an Obsidian vault, a BlackOps brain, a docs folder) when you'd rather stay in VS Code.

## What it does

- **One button per note.** `Vaultline: Open Live Preview` (book icon) switches the current note; `Open Source` (code icon) switches back. `Ctrl+Alt+E` / `Cmd+Alt+E` toggles. Each note remembers which way you left it.
- **Edit in place.** Markdown syntax hides until your cursor is on that line, the way Obsidian's Live Preview does. Changes are written to the file as you type and saved automatically (you can turn auto-save off).
- **Tasks.** Click a checkbox to tick it. Ticking adds a ` ✅ YYYY-MM-DD` done date in the [Obsidian Tasks](https://publish.obsidian.md/tasks/) format, unticking removes it. Due 📅, scheduled ⏳, start 🛫, created ➕ and done ✅ dates show as small chips, and overdue due dates turn red.
- **Wiki links.** `[[Note]]`, `[[Note#Heading]]`, `[[Note|label]]` and `![[image.png]]`. Links resolve by frontmatter `title`, then `aliases`, then file name, ignoring case; when two notes share a name the nearer one wins. Missing links are dimmed, and clicking one offers to create the note. Hover a link to see the start of the note. Typing `[[` suggests notes.
- **The rest of Obsidian's look.** Frontmatter as a Properties panel, callouts (`> [!tip]`), tables, highlights (`==text==`), `#tags`, code blocks, images.
- **Works in the plain text editor too.** Wiki links are clickable, hoverable and auto-completed there, so nothing breaks when Live Preview is off.
- **Undo is VS Code's.** `Ctrl/Cmd+Z` undoes on the file itself, so it lines up with the text editor and Git.

## Obsidian themes

The preview uses Obsidian's own CSS class names (`markdown-source-view mod-cm6 is-live-preview`, `HyperMD-header-1`, `task-list-item-checkbox`, `cm-hmd-internal-link`, `callout`, `theme-dark` / `theme-light` and so on), so an Obsidian theme or CSS snippet can restyle it.

1. Copy a theme's `theme.css` somewhere on disk, for example `.obsidian/themes/Minimal/theme.css` in a vault.
2. Set `vaultline.themeFile` to that path (absolute, `~/…`, or relative to the workspace).
3. Add any snippets to `vaultline.cssSnippets`.
4. Run `Vaultline: Reload Theme`.

Themes only style the Live Preview of Markdown files, never the rest of VS Code. Vaultline doesn't read your Obsidian settings and never fetches anything: remote `@import`s in a theme are dropped, and the preview's content security policy blocks all network access. Most themes work well; some lean on Obsidian's app chrome or plugins and will only partly apply.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `vaultline.autoSave` | `true` | Save the file shortly after each edit in Live Preview. |
| `vaultline.autoSaveDelay` | `400` | Milliseconds to wait before saving. |
| `vaultline.tasks.addDoneDate` | `true` | Add or remove a `✅ YYYY-MM-DD` date when ticking tasks. |
| `vaultline.previewFolders` | `[]` | Globs of notes that open in Live Preview by default, e.g. `["**/daily/**"]`. |
| `vaultline.themeFile` | `""` | Path to an Obsidian `theme.css`. |
| `vaultline.cssSnippets` | `[]` | Paths to extra CSS snippets. |
| `vaultline.readableLineLength` | `true` | Keep lines to a readable width, like Obsidian. |
| `vaultline.newNoteFolder` | `sameAsCurrent` | Where a note made from a missing link goes (`sameAsCurrent` or `workspaceRoot`). |

New notes made from links are named in lowercase with hyphens (`hosting-choice.md`) and get the link text as their `title`.

## Known limits (v0.1)

- Copilot inline suggestions and other editor extensions don't run inside Live Preview; switch to source for those.
- Undo steps follow VS Code's grouping of edits, which can differ slightly from the text editor's.
- No block references (`[[Note#^id]]` opens the note at the block, but `![[Note]]` note embeds don't render the other note's text yet).
- No graph view, backlinks pane or Dataview queries.

## Develop

```bash
npm install
npm run build      # bundles dist/extension.js and dist/webview.js
npm test           # 35 tests: parsing, link resolution, the editor in jsdom, and file syncing against a mocked VS Code
npm run package    # makes vaultline-<version>.vsix
npm run demo       # demo.html: the real editor in a plain page, with a stand-in for VS Code
```

Press `F5` in VS Code to run it in an Extension Development Host. To install a build, run `Extensions: Install from VSIX…`.

The editor is [CodeMirror 6](https://codemirror.net/) inside a VS Code custom text editor. It edits the real `TextDocument`, so Git, the text editor, search and other extensions all see the same file.

## License

MIT. Vaultline is a [BlackOps Center](https://blackopscenter.com) open source project. It isn't affiliated with Obsidian; it's compatible with Obsidian-style notes and themes.
