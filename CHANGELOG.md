# Changelog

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
