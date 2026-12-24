# Changelog

## Unreleased

- Properties show a value that runs over several lines as its text. A block written as `goal: >-` showed only `>-`, its lines could turn into pills, and a quote or list that went on to the next line was cut off. A value with a structure of its own shows as it's written.
- Titles, aliases and the Projects panel read such values too. Changing or removing a repo, branch, PR or key note there replaces the whole value: it used to leave the other lines of a block behind. Nested values aren't changed from the panel.
- The Live Preview editor can also run in a web page (`npm run build:web`, `src/web/host.ts`). It draws the title and properties above the note, renders embeds, hover cards, callout icons and formatted table cells, and adds Obsidian's shortcuts, an outline, reading and source modes and a phone toolbar. It runs in a sandboxed frame with no network, so an Obsidian theme can only restyle the note. Nothing changes in VS Code: every new behaviour is off there.
- One-way BlackOps drop: **Dossier: Drop to BlackOps** posts a reviewed note or selection to `https://www.blackopscenter.com/api/drop` with a write-only token. There's a pre-send preview, a 20 KB cap, and no read call. Store the token with **Dossier: Set BlackOps Drop Token** (SecretStorage) or in a gitignored `.env` as `BLACKOPS_DROP_TOKEN`. **Drop to BlackOps** in the Projects panel drafts a sanitized note first.

## 0.7.1

- Clicks and the arrow keys land on the right line below a table. The space above and below a drawn table wasn't counted, so each table pushed the caret a little further off, and typed text went into the wrong line. Properties at the top of a note had the same fault, and so did any theme that puts margins on a block. A picture that loads late in a short note no longer shifts the lines under it.
- A click on a callout's title, a horizontal rule, a bullet or a task date puts the caret there. It used to do nothing.
- Link suggestions after `[[`, the find bar and its buttons follow the theme again. In a dark theme they were drawn on CodeMirror's own near-white background, with light text on it.

## 0.7.0

- Copy buttons: every quote, callout and code block in Live Preview has a copy button in its top right corner. A quote copies as plain text, without its `>` markers, bold, highlight or link Markdown; a callout keeps its title and drops `[!type]`; a code block copies its code without the fences or language. The button shows "Copied" for a moment.
- Selecting text inside a quote and copying or cutting it now gives that plain text instead of the Markdown. A selection that runs outside the quote, or a whole note, still copies as Markdown.

## 0.6.0

- Work repos (optional): keep a brain and the repos its work happens in open in one window. **Dossier: Set Up Work Repos** writes `dossier.workspace.json` in the brain from your projects' repos and the clones on this machine, and **Dossier: Open Work Workspace** makes and opens a `.code-workspace` with the brain first and each repo after it. VS Code checks the file as you type, and logins or tokens in a repo URL are refused.
- In that window (`dossier.workspace.enabled`), Dossier indexes only the brain's notes, so repo READMEs, changelogs and pull request templates no longer show up in links, open tasks or the key note picker. `dossier.workspace.indexRepoDocs` brings them back.
- Machine paths stay out of the brain: `dossier.workspace.cloneRoot` and `dossier.workspace.paths` say where clones are on each machine.

## 0.5.1

- Brain Graph: the graph now draws when Dossier is installed from the Marketplace or a .vsix. 0.5.0 left the graph's script out of the package, so the panel stayed on "Building the graph…" with "No notes here yet" under it, whatever the brain held.
- The "No notes here yet" message only shows when a brain really has no notes, not while the graph is loading.
- Where VS Code can't draw 3D (WebGL turned off), the panel says so instead of hanging.

## 0.5.0

- Brain Graph: **Dossier: Open Brain Graph** and a new button on the Projects panel draw a live 3D graph of a brain's notes, their `[[wiki links]]` and shared tags. Click a note to spotlight it and its connections and open it beside the graph; Cinematic hides the controls and slowly rotates for screen recording. It redraws as you edit, keeping the layout. Labels stay readable in a narrow panel. Brains over 2,000 notes show tag clusters.

## 0.4.2

- The key note picker leaves out the section indexes that a large brain keeps in `index/`, the same way it leaves out INDEX.md and daily notes.

## 0.4.1

- End of Day now starts a fresh Copilot Chat for its prompt instead of adding it to the chat that's already open. Any skill button can do the same with `newChat: true` in `dossier.skills.buttons` (set `newChat: false` on End of Day to keep the old way). Where VS Code has no New Chat command, the prompt goes to the open chat as before.

## 0.4.0

- Edit "Where work lives" from the Projects panel: a pencil on Repo, Branch and PR, a + on the group to add a key note, and an x to remove one (with Undo). Changes are written to the frontmatter of the project's overview note, which is made if the project has none.
- Repo picker: clones open in this window, plus folders listed in the new `dossier.projects.repoFolders` setting. Type a name or URL instead if it isn't there; logins and tokens in a pasted URL are never written to the note.
- Branch picker: the clone's branches and, through `git ls-remote` with the git login you already have, the branches on the server. No token and no other extension. This is the only time the panel goes to the network, and it never prompts for a password.
- Key note picker: the brain's notes, this project's first, written as `[[file|Title]]` links.
- GitLab: set `dossier.projects.gitHost` (for example `https://gitlab.example.com`) and short names like `group/subgroup/repo` link there. Merge requests show as `!42`.

## 0.3.0

- Skill buttons on the Projects panel start a brain skill in Copilot Chat (agent mode): Start My Day and End of Day in the title bar, Weekly Rollup, Tidy Brain and Log a Transcript in the `...` menu, Catch Me Up on a project's right-click menu, and Run a Skill… for every button.
- With several brains open, a button asks which one. Without Copilot Chat the prompt is copied instead.
- New settings: `dossier.skills.buttons` to change or add buttons, and `dossier.skills.sendTo`.

## 0.2.0

- Projects panel: a BlackOps Dossier icon (the BlackOps dish) in the activity bar opens a tree of each project's open tasks (oldest first), where its work lives (repo, branch, PR, key notes) and the notes touched in the last 7 days, plus General for everything with no project.
- Reads the open brain format: projects from `brain.json`, tasks from TASKS.md, notes and daily notes, shown once even when copied. A folder without `brain.json` shows as one list.
- Recent changes come from git where the brain is a repo, and from file dates where it isn't. Nothing is fetched from the network.
- New settings: `dossier.projects.recentDays` and `dossier.projects.showArchived`.

## 0.1.1

- BlackOps logo on the extension icon, the title-bar button and the Live Preview tab.
- The BlackOps Dossier palette is now the default look, in light and dark. Set `dossier.colors` to `editor` to follow your VS Code theme instead.

## 0.1.0

- Live Preview editor for Markdown, toggled per note from the editor title bar.
- Task checkboxes with Obsidian Tasks done dates and date chips.
- Wiki links: resolve by title, alias and file name; create missing notes; hover previews; `[[` completion.
- Frontmatter Properties, callouts, tables, highlights, tags, images.
- Optional Obsidian `theme.css` and CSS snippets, loaded from local files only.
- Wiki link support in the plain text editor.
