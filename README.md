<p align="center"><img src="media/icon.png" width="96" alt="BlackOps Dossier"></p>

# BlackOps Dossier

**Live Preview for Markdown vaults in VS Code.** Click the BlackOps dish icon at the top of a Markdown file and the note turns into an Obsidian-style live preview: headings, links and checkboxes render in place, and you keep typing. Every change goes straight into the `.md` file.

Built for notes kept in Git (an Obsidian vault, a BlackOps brain, a docs folder) when you'd rather stay in VS Code.

## What it does

- **One button per note.** `Dossier: Open in Live Preview` (BlackOps dish icon) switches the current note; `Open Source` (code icon) switches back. `Ctrl+Alt+E` / `Cmd+Alt+E` toggles. Each note remembers which way you left it.
- **Edit in place.** Markdown syntax hides until your cursor is on that line, the way Obsidian's Live Preview does. Changes are written to the file as you type and saved automatically (you can turn auto-save off).
- **Tasks.** Click a checkbox to tick it. Ticking adds a ` ✅ YYYY-MM-DD` done date in the [Obsidian Tasks](https://publish.obsidian.md/tasks/) format, unticking removes it. Due 📅, scheduled ⏳, start 🛫, created ➕ and done ✅ dates show as small chips, and overdue due dates turn red.
- **Wiki links.** `[[Note]]`, `[[Note#Heading]]`, `[[Note|label]]` and `![[image.png]]`. Links resolve by frontmatter `title`, then `aliases`, then file name, ignoring case; when two notes share a name the nearer one wins. Missing links are dimmed, and clicking one offers to create the note. Hover a link to see the start of the note. Typing `[[` suggests notes.
- **The rest of Obsidian's look.** Frontmatter as a Properties panel, callouts (`> [!tip]`), tables, highlights (`==text==`), `#tags`, code blocks, images.
- **Copy the text, not the Markdown.** Each quote, callout and code block has a copy button in its top right corner: quotes copy as plain text without `>` markers or formatting, code copies without its fences. Selecting text inside a quote and copying it gives the plain text too.
- **Works in the plain text editor too.** Wiki links are clickable, hoverable and auto-completed there, so nothing breaks when Live Preview is off.
- **Undo is VS Code's.** `Ctrl/Cmd+Z` undoes on the file itself, so it lines up with the text editor and Git.

## Projects panel

Click the BlackOps Dossier icon (the BlackOps dish) in the activity bar for a **Projects** panel. For each project in a brain made with the [open brain format](https://github.com/BlackOpsCenter/blackops-brain-format) it shows:

- **Open tasks:** every unticked `- [ ]` task, oldest first, from TASKS.md (by its `### Project` heading), the project's notes, and daily notes (by their `## Project` heading). A task copied into several files shows once, and is gone as soon as any copy is ticked. Overdue tasks are red. Click one to open its note at that line.
- **Where work lives:** `repo`, `branch`, `pr` and `key_notes` from the frontmatter of the project's overview note, "not set" where missing. Repos and PRs open in the browser; key notes open in Dossier. Edit them right in the panel (see below).
- **Recently touched:** notes changed in the last 7 days, newest first. Dossier asks git for the last commit of each note (and counts uncommitted changes as today), so a fresh `git pull` doesn't make everything look new. Outside a git repo it uses the note's `updated` date and the file's date. Daily notes and transcripts are left out.

Tasks and notes that belong to no project (shared sections such as people, and TASKS.md's `### General`) go under **General**. Archived projects stay hidden unless they still have open tasks. A workspace with several `brain.json` files shows one entry per brain; a folder with none shows all its notes as one list.

The panel reads local files only. It works with no BlackOps connection. The branch picker, below, goes to the network when you open it. A one-way drop (see below) posts only after you confirm.

### Editing where work lives

Hover a row under **Where work lives**:

- **Pencil** on Repo, Branch, PR or a key note changes it. Click a row that says "not set" to set it.
- **+** on the group adds a key note. Right-click a repo, branch or PR for **Add Another**.
- **x** removes a value, with an Undo button.

Each change is saved to the frontmatter of the project's overview note (`sections/<project>/<project>-overview.md` is made if the project has none). Every other line of the note is left as it was.

- **Repo** lists the clones open in this window and in the folders you list in `dossier.projects.repoFolders` (for example `~/code`), with their GitLab or GitHub remote. Or type a name (`group/subgroup/repo`) or URL. A login or token in a pasted URL is taken out before it's saved.
- **Branch** lists the branches of the repo's clone and, by `git ls-remote`, the branches on the server. It uses the git login your machine already has, needs no token or other extension, and never prompts. Type a branch if it isn't listed.
- **Key note** lists the brain's notes, this project's first, and saves a `[[file|Title]]` link.
- **PR** takes a pull request or merge request URL.

For GitLab, set `dossier.projects.gitHost` to your server (for example `https://gitlab.example.com`). Short repo names then link there, and merge requests show as `!42`.

### Skill buttons

Buttons on the panel start one of the brain's skills in Copilot Chat, in agent mode:

- **Start My Day** and **End of Day** in the panel's title bar run the `daily-note` skill.
- **Weekly Rollup**, **Tidy Brain** and **Log a Transcript** are in the panel's `...` menu. Log a Transcript only fills the chat box, so you can name the file before sending.
- Right-click a project for **Catch Me Up**, which runs `summarize-section` on that project.
- **Drop to BlackOps** in the `...` menu drafts a sanitized note in chat. It does not send anything. You review the draft, then run **Dossier: Drop to BlackOps**.
- **Run a Skill…** in the `...` menu (and the Command Palette) lists every button, your own included.

With more than one brain in the workspace, a button asks which brain and names it in the prompt. Where there's no Copilot Chat, or `dossier.skills.sendTo` is `clipboard`, the prompt is copied for you to paste into any agent, such as Claude Code.

Change, add or remove buttons in `dossier.skills.buttons`. Each has a `label`, a `prompt` (which may use `{project}`, `{section}` and `{brain}`), `send` (false fills the chat box without sending), `newChat` (true starts a fresh chat for the prompt; End of Day and Drop to BlackOps do this by default) and a `place`: `title` or `menu` for the panel, `project` for a project's right-click menu. Keep a built-in `id` to keep its spot; your own buttons show under Run a Skill…. Dossier only starts the chat: the skill itself comes from the brain.

## One-way BlackOps drop

Dossier can post a sanitized note to your personal BlackOps brain with one HTTPS POST. There's no MCP, no sign-in, and no read call. The endpoint is `https://www.blackopscenter.com/api/drop`, baked into the extension. A drop token can write. It can't read your brain.

A free BlackOps drop token is enough to send local Git Markdown into a hosted, searchable personal brain.
The laptop still never reads that brain back.

### Set up a write-only token

1. In BlackOps, create a drop token. Copy it once. Treat it like a password.
2. In VS Code, run **Dossier: Set BlackOps Drop Token** and paste it. Dossier keeps it in SecretStorage. It never writes the token to `settings.json`, `brain.json`, or any tracked file.
3. Or put `BLACKOPS_DROP_TOKEN=...` in a `.env` at the brain root, and add `.env` to `.gitignore`. Dossier uses `.env` only when SecretStorage has no token. If `.env` is tracked by git, or isn't ignored, Dossier warns you before it uses the token.
4. **Dossier: Clear BlackOps Drop Token** removes the SecretStorage copy.

### Drop from Dossier

Open a note, or select the bit you want. Run **Dossier: Drop to BlackOps** from the Command Palette, the editor right-click menu, or the Projects panel `...` menu. If you have a selection, that's what gets dropped. Otherwise it's the whole note.

Dossier always shows a review first: optional title, comma-separated tags, character and byte count, and a preview snippet. Nothing leaves the laptop until you confirm. The body is capped at about 20 KB. Error messages never include the token.

A typical end-of-day loop:

1. Run **Drop to BlackOps** from the Projects panel `...` menu. The local agent drafts a sanitized summary and stops.
2. Strip anything that still names a company, a client, an internal URL, a ticket, or proprietary code.
3. Paste or keep the draft in a note, run **Dossier: Drop to BlackOps**, read the preview, and confirm.

Fake EOD note you'd drop:

```markdown
---
title: EOD 2026-12-21
tags: [work-log]
---

Shipped the search ranking fix. Still blocked on the staging cert renew.
Tomorrow: write the rollback note and pair on the flaky checkout test.
```

The request Dossier sends looks like this (fake token, fake idempotency key):

```bash
curl -sS -X POST "https://www.blackopscenter.com/api/drop" \
  -H "Authorization: Bearer drop_live_example_not_a_real_token" \
  -H "Content-Type: application/json" \
  -d '{"text":"Shipped the search ranking fix. Still blocked on the staging cert renew.","title":"EOD 2026-12-21","tags":["work-log"],"source":"dossier","idempotency_key":"7c9e6679-7425-40de-944b-e07fc1f90ae7"}'
```

Success is `{"ok":true}`. The reply doesn't echo the note, the brain name, or any id.

### Same drop from other tools

These aren't part of the extension. They're the same write-only POST, for when VS Code isn't open. Keep the token in the environment or the shortcut, never in a gist.

**Raycast Script Command** (fake, Script Command saved as `drop-to-blackops.sh`):

```bash
#!/bin/bash
# @raycast.schemaVersion 1
# @raycast.title Drop to BlackOps
# @raycast.mode silent
# @raycast.argument1 { "type": "text", "placeholder": "Note" }
set -euo pipefail
export TEXT="$1"
curl -sS -X POST "https://www.blackopscenter.com/api/drop" \
  -H "Authorization: Bearer ${BLACKOPS_DROP_TOKEN}" \
  -H "Content-Type: application/json" \
  -d "$(python3 -c 'import json,os,uuid; print(json.dumps({"text":os.environ["TEXT"],"title":"Raycast drop","tags":["inbox"],"source":"raycast","idempotency_key":str(uuid.uuid4())}))')"
```

**iOS Shortcut**

1. Ask for Text, prompt `What should I drop?`
2. Get Contents of URL: `https://www.blackopscenter.com/api/drop`, method POST.
3. Headers: `Authorization` = `Bearer drop_live_example_not_a_real_token`, `Content-Type` = `application/json`.
4. Request Body JSON: `text` = Provided Input, `title` = `iOS drop`, `tags` = `inbox`, `source` = `ios-shortcut`, `idempotency_key` = Current Date formatted as a unique stamp.
5. Show the result. A good drop comes back as `{"ok":true}`.

**GitHub Actions / cron** (fake nightly summary, token in repo secrets as `BLACKOPS_DROP_TOKEN`):

```yaml
name: Nightly drop
on:
  schedule:
    - cron: "0 6 * * *"
jobs:
  drop:
    runs-on: ubuntu-latest
    steps:
      - name: Post a sanitized deploy summary
        env:
          BLACKOPS_DROP_TOKEN: ${{ secrets.BLACKOPS_DROP_TOKEN }}
        run: |
          curl -sS -X POST "https://www.blackopscenter.com/api/drop" \
            -H "Authorization: Bearer ${BLACKOPS_DROP_TOKEN}" \
            -H "Content-Type: application/json" \
            -d '{"text":"Nightly deploy finished. Two jobs retried, both green on the second run.","title":"Nightly deploy","tags":["ci"],"source":"github-actions","idempotency_key":"nightly-2026-12-21"}'
```

## Work repos (optional)

For developers who keep a brain and the repos its work happens in open in one VS Code window. It's off unless you set it up, and nothing changes for a brain on its own.

1. Run **Dossier: Set Up Work Repos**. It offers each project's repo (from "Where work lives") and the clones open in this window or in `dossier.projects.repoFolders`, and writes the ones you pick to `dossier.workspace.json` in the brain.
2. Set each repo's `branch` in that file. VS Code checks the file as you type.
3. Run **Dossier: Open Work Workspace**. It writes `<brain-folder>.code-workspace` next to the brain, with the brain first and then each repo, and opens it here or in a new window. That window has work repo mode on, so the brain's notes are indexed and the repos' READMEs, changelogs and pull request templates stay out of links, open tasks and pickers. Live Preview still opens any Markdown file.

```json
{
  "version": 1,
  "cloneRoot": "~/work",
  "repos": [
    { "id": "web-app", "url": "git@git.example.com:team/web-app.git", "branch": "develop", "baseBranch": "develop", "protected": ["main", "release/*"], "project": "project-alpha", "docsFolder": "docs/tech" },
    { "id": "api", "url": "git@git.example.com:team/api.git", "branch": "main" }
  ]
}
```

- Each repo's clone is `cloneRoot/<path or id>`. `cloneRoot` defaults to the brain's parent folder.
- The file travels with the brain, so it holds no machine paths. On a machine where clones live elsewhere, set `dossier.workspace.cloneRoot`, or `dossier.workspace.paths` for one repo. Set Up Work Repos puts a clone that sits outside the clone root there for you.
- Never put a login or token in a `url`; Dossier refuses one. Git uses the login your machine already has.
- Edit the file while the work workspace is open and its folders follow.
- `baseBranch`, `protected`, `prTemplate`, `docsFolder` and `sync` are read now and used by the morning sync and agent work that come next.

## Brain Graph

**Dossier: Open Brain Graph** (or the graph button on the Projects panel) draws a live 3D graph of a brain: each note is a node, each `[[wiki link]]` a line, and each tag that two or more notes share a hub. With several brains open it asks which one.

- Click a note to light up it and its connections. The side panel shows its excerpt and connections, and **Open note** opens it beside the graph.
- **Cinematic** hides every control and slowly rotates the graph for a screen recording. Esc, or a click then **Exit**, leaves it.
- It updates as you write: a new link or tag shows up without losing the layout.
- Daily notes, TASKS.md, INDEX.md and `index/` are left out. A brain with `brain.json` graphs its `sections/`. Past 2,000 notes it shows one node per tag instead.
- Drawn locally with three.js, with no network.

## Look

Out of the box the preview uses the BlackOps Dossier palette, light or dark to match VS Code, with a purple accent. Set `dossier.colors` to `editor` to use your VS Code theme's colors instead, or load an Obsidian theme as below.

## Obsidian themes

The preview uses Obsidian's own CSS class names (`markdown-source-view mod-cm6 is-live-preview`, `HyperMD-header-1`, `task-list-item-checkbox`, `cm-hmd-internal-link`, `callout`, `theme-dark` / `theme-light` and so on), so an Obsidian theme or CSS snippet can restyle it.

1. Copy a theme's `theme.css` somewhere on disk, for example `.obsidian/themes/Minimal/theme.css` in a vault.
2. Set `dossier.themeFile` to that path (absolute, `~/…`, or relative to the workspace).
3. Add any snippets to `dossier.cssSnippets`.
4. Run `Dossier: Reload Theme`.

Themes only style the Live Preview of Markdown files, never the rest of VS Code. Dossier doesn't read your Obsidian settings and never fetches anything: remote `@import`s in a theme are dropped, and the preview's content security policy blocks all network access. Most themes work well; some lean on Obsidian's app chrome or plugins and will only partly apply.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `dossier.autoSave` | `true` | Save the file shortly after each edit in Live Preview. |
| `dossier.autoSaveDelay` | `400` | Milliseconds to wait before saving. |
| `dossier.tasks.addDoneDate` | `true` | Add or remove a `✅ YYYY-MM-DD` date when ticking tasks. |
| `dossier.previewFolders` | `[]` | Globs of notes that open in Live Preview by default, e.g. `["**/daily/**"]`. |
| `dossier.themeFile` | `""` | Path to an Obsidian `theme.css`. |
| `dossier.cssSnippets` | `[]` | Paths to extra CSS snippets. |
| `dossier.readableLineLength` | `true` | Keep lines to a readable width, like Obsidian. |
| `dossier.colors` | `dossier` | `dossier` uses the built-in BlackOps Dossier palette in light and dark; `editor` follows your VS Code theme. High-contrast themes always use the editor colors. |
| `dossier.newNoteFolder` | `sameAsCurrent` | Where a note made from a missing link goes (`sameAsCurrent` or `workspaceRoot`). |
| `dossier.projects.recentDays` | `7` | How many days back the Projects panel's Recently touched list goes. |
| `dossier.projects.showArchived` | `false` | Show archived projects even when they have no open tasks. |
| `dossier.skills.buttons` | seven built-in buttons | The skill buttons on the Projects panel, as above. |
| `dossier.skills.sendTo` | `chat` | `chat` opens Copilot Chat with the prompt; `clipboard` copies it for another agent. |
| `dossier.workspace.enabled` | `false` | Work repo mode: index only the brain's notes, not the repos open beside it. The work workspace turns it on for its window. |
| `dossier.workspace.cloneRoot` | `""` | Where your work clones are on this machine. Overrides `cloneRoot` in `dossier.workspace.json`. |
| `dossier.workspace.paths` | `{}` | A repo's `id` to its folder, for clones that live somewhere else on this machine. |
| `dossier.workspace.indexRepoDocs` | `false` | In work repo mode, also index the repos' Markdown, to link to it from the brain. |

New notes made from links are named in lowercase with hyphens (`hosting-choice.md`) and get the link text as their `title`.

## Known limits (v0.3)

- Copilot inline suggestions and other editor extensions don't run inside Live Preview; switch to source for those.
- Undo steps follow VS Code's grouping of edits, which can differ slightly from the text editor's.
- No block references (`[[Note#^id]]` opens the note at the block, but `![[Note]]` note embeds don't render the other note's text yet).
- No graph view, backlinks pane or Dataview queries.
- The Projects panel shows a PR as a link, not its status. Ticking a task from the panel isn't supported yet: click it to open the note.
- A BlackOps drop is write-only. Dossier can't list, search, or open the note after it lands.

## Try it with a demo brain

```bash
npm run demo:brain             # or: node scripts/make-demo-brain.mjs ~/somewhere
code ~/dossier-demo/northwind-brain
```

This makes a made-up brain called Northwind in `~/dossier-demo`, with two fake work repos beside it (`northwind-web` on a feature branch, `northwind-api` with a release branch). It has projects with tasks, due dates and an overdue task, an archived project, people, decisions, a meeting with a transcript, daily notes, callouts, a table, an embedded image, a missing link, skills for the skill buttons, and a back-dated git history so **Recently touched** has something to show. Open `START-HERE.md` in it: a checklist of every feature, which you tick as you try them. It needs only Node and git, and won't write into a folder that already has files.

## Develop

```bash
npm install
npm run build      # bundles dist/extension.js and dist/webview.js
npm test           # parsing, link resolution, the editor in jsdom, file syncing against a mocked VS Code, and the one-way drop
npm run package    # makes blackops-dossier-<version>.vsix
npm run demo       # demo.html: the real editor in a plain page, with a stand-in for VS Code
```

Press `F5` in VS Code to run it in an Extension Development Host. To install a build, run `Extensions: Install from VSIX…`.

The editor is [CodeMirror 6](https://codemirror.net/) inside a VS Code custom text editor. It edits the real `TextDocument`, so Git, the text editor, search and other extensions all see the same file.

## Publishing

`.github/workflows/publish.yml` publishes the version in `package.json` to the VS Code Marketplace under the `blackopscenter` publisher. Run it from the Actions tab, or push a tag such as `v0.1.1`. It needs a repository secret named `VSCE_PAT`: an Azure DevOps personal access token with the Marketplace (Manage) scope. Bump `version` and add a `CHANGELOG.md` entry before each release. Without that token, build the `.vsix` with `npm run package` and upload it on the publisher's page in the Marketplace management portal: every release so far has gone up that way.

## License

MIT. Dossier is a [BlackOps Center](https://blackopscenter.com) open source project. It isn't affiliated with Obsidian; it's compatible with Obsidian-style notes and themes.
