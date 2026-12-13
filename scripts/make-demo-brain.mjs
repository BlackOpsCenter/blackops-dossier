#!/usr/bin/env node
// Makes a fake brain, and two fake work repos beside it, for trying every Dossier feature.
// Usage: node scripts/make-demo-brain.mjs [folder]     (default: ~/dossier-demo)
// Needs only Node and git. Nothing in it is real: Northwind is a made-up company.
//
//   <folder>/northwind-brain/   the brain: open this folder in VS Code
//   <folder>/northwind-web/     a fake work repo on feature/checkout-redesign
//   <folder>/northwind-api/     a fake work repo on main, with a release/2.4 branch
//
// Dates are relative to today, so overdue tasks, today's daily note and "Recently touched"
// always look right. The brain's git history is back-dated for the same reason.
import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';

const arg = process.argv[2];
if (arg === '-h' || arg === '--help') {
  console.log('Usage: node scripts/make-demo-brain.mjs [folder]   (default: ~/dossier-demo)');
  process.exit(0);
}
const out = resolve(arg ? arg.replace(/^~(?=$|\/)/, homedir()) : join(homedir(), 'dossier-demo'));
if (existsSync(out) && readdirSync(out).length) {
  console.error(`${out} already has files in it. Pick an empty or new folder.`);
  process.exit(1);
}

// --- dates ------------------------------------------------------------------
const day = (n) => {
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + n);
  return d;
};
const ymd = (n) => {
  const d = day(n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const TODAY = ymd(0);

// --- helpers ----------------------------------------------------------------
const write = (root, rel, text) => {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text.replace(/^\n/, ''));
};
const git = (cwd, args, when) => {
  const env = { ...process.env };
  if (when !== undefined) env.GIT_AUTHOR_DATE = env.GIT_COMMITTER_DATE = day(when).toISOString();
  return execFileSync('git', ['-c', 'user.name=Dossier Demo', '-c', 'user.email=demo@example.com', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).toString();
};
const initRepo = (dir, branch) => {
  mkdirSync(dir, { recursive: true });
  try {
    git(dir, ['init', '-q', '-b', branch]);
  } catch {
    // git older than 2.28 has no -b.
    git(dir, ['init', '-q']);
    git(dir, ['checkout', '-q', '-b', branch]);
  }
};
const commit = (dir, paths, message, when) => {
  git(dir, ['add', '--', ...paths]);
  git(dir, ['commit', '-q', '-m', message], when);
};
const fm = (fields) =>
  '---\n' +
  Object.entries(fields)
    .map(([k, v]) => (Array.isArray(v) ? `${k}:\n${v.map((x) => `  - ${JSON.stringify(x)}`).join('\n')}` : `${k}: ${v}`))
    .join('\n') +
  '\n---\n';

const brain = join(out, 'northwind-brain');
const web = join(out, 'northwind-web');
const api = join(out, 'northwind-api');
const WEB_URL = 'https://github.com/example/northwind-web';
const API_URL = 'https://github.com/example/northwind-api';

// --- the fake work repos ----------------------------------------------------
initRepo(web, 'main');
write(web, 'README.md', `
# Northwind Web

The storefront for a made-up company, used by the Dossier demo. Nothing here runs.
`);
write(web, 'docs/architecture.md', `
# Architecture

This file lives in a work repo, not the brain. In work repo mode Dossier leaves it out of
the brain's index, so typing \`[[Arch\` in a brain note won't suggest it.
`);
write(web, 'src/checkout.ts', `export const steps = ['cart', 'details', 'pay', 'done'];\n`);
commit(web, ['.'], 'Start the storefront', -20);
git(web, ['checkout', '-q', '-b', 'feature/checkout-redesign']);
write(web, 'src/checkout.ts', `export const steps = ['cart', 'pay', 'done'];\n`);
commit(web, ['.'], 'Cut checkout to three steps', -2);
git(web, ['remote', 'add', 'origin', `${WEB_URL}.git`]);

initRepo(api, 'main');
write(api, 'README.md', `
# Northwind API

The API for a made-up company, used by the Dossier demo. Nothing here runs.
`);
write(api, 'docs/endpoints.md', `
# Endpoints

- \`GET /orders\`
- \`POST /orders\`
`);
commit(api, ['.'], 'Start the API', -18);
git(api, ['branch', 'release/2.4']);
git(api, ['remote', 'add', 'origin', `${API_URL}.git`]);

// --- the brain --------------------------------------------------------------
initRepo(brain, 'main');

write(brain, 'brain.json', JSON.stringify({
  name: 'Northwind',
  purpose: 'A made-up work brain for trying Dossier: two live projects, one archived, and the people and reference they share.',
  sections: ['inbox', 'people', 'reference', 'checkout-redesign', 'orders-api', 'legacy-billing'],
  projects: [
    { section: 'checkout-redesign', name: 'Checkout Redesign', status: 'active' },
    { section: 'orders-api', name: 'Orders API', status: 'active' },
    { section: 'legacy-billing', name: 'Legacy Billing', status: 'archived' },
  ],
  owner: { names: ['Alex Rivera', 'Alex'] },
  skills: ['daily-note', 'tasks', 'weekly-rollup', 'summarize-section', 'tidy-brain', 'log-a-transcript'],
  agent: 'all',
  schema_version: 1,
}, null, 2) + '\n');

// Lets Set Up Work Repos find the fake repos beside the brain.
write(brain, '.vscode/settings.json', JSON.stringify({ 'dossier.projects.repoFolders': ['..'] }, null, 2) + '\n');

// Skills the skill buttons ask for. Short on purpose: they show the buttons work.
const skill = (name, description, body) =>
  write(brain, `.claude/skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`);
skill('daily-note', 'Start or close the day in this brain\'s daily note.', `Open or make daily/daily-note-<today>.md. Start of day: copy open tasks from TASKS.md under each project's heading and write a short Focus line. End of day: add a Log line per project saying what moved.`);
skill('tasks', 'Add, tick or move tasks in TASKS.md.', 'Tasks use the Obsidian Tasks format: `- [ ] What 📅 due ➕ added`.');
skill('weekly-rollup', 'Write a rollup of the last 7 days.', 'Read the last 7 daily notes and write sections/inbox/weekly-rollup-<today>.md with one paragraph per project.');
skill('summarize-section', 'Catch the owner up on one project.', 'Read every note in sections/<project>/ and the project\'s open tasks, then answer in five lines: where it stands, what is next, what is stuck.');
skill('tidy-brain', 'Find broken links and notes with no section.', 'List missing [[links]] and notes outside sections/, and offer fixes. Change nothing without asking.');
skill('log-a-transcript', 'File a meeting transcript.', 'Save the transcript under the project\'s meetings/transcripts/ folder and write a short meeting note that links to it.');

write(brain, 'TASKS.md', `
# Tasks

Open tasks for this brain, in the Obsidian Tasks format: \`- [ ] What to do 📅 due ➕ added\`.

## Open

### General

- [ ] Book the team offsite room 📅 ${ymd(10)} ➕ ${ymd(-6)}
- [ ] Renew the design tool licence 📅 ${ymd(-1)} ➕ ${ymd(-12)}

### Checkout Redesign

- [ ] Review the payment step copy with [[Priya Shah]] 📅 ${ymd(2)} ➕ ${ymd(-3)}
- [ ] Write the tech doc for the one-page checkout ➕ ${ymd(-1)}
- [ ] Ship the A/B test flag 📅 ${ymd(-2)} ➕ ${ymd(-9)}

### Orders API

- [ ] Draft the release 2.4 notes 📅 ${ymd(5)} ➕ ${ymd(-4)}
- [ ] Ask [[Marco Bell]] about rate limits ➕ ${ymd(-8)}

### Legacy Billing

- [ ] Archive the old invoice exports ➕ ${ymd(-30)}

## Done

- [x] Pick the hosting for the API ✅ ${ymd(-9)}
`);

// People
write(brain, 'sections/people/priya-shah.md', fm({ title: 'Priya Shah', section: 'people', aliases: '[Priya]', tags: '[person, design]', created: ymd(-12), updated: ymd(-3) }) + `
Lead designer on [[Checkout Redesign overview|Checkout Redesign]].

- Prefers short decks and a working prototype over specs.
- Out on Fridays.
`);
write(brain, 'sections/people/marco-bell.md', fm({ title: 'Marco Bell', section: 'people', aliases: '[Marco]', tags: '[person, engineering]', created: ymd(-12), updated: ymd(-9) }) + `
Backend lead for the [[Orders API overview|Orders API]]. Made the [[Hosting decision]].
`);

// Reference: shows callouts, tables, highlights, code, tags, an image embed and a missing link.
write(brain, 'sections/reference/style-guide.md', fm({ title: 'Style guide', section: 'reference', aliases: '[Writing style]', tags: '[reference]', created: ymd(-14), updated: ymd(-12) }) + `
# Style guide

> [!tip] The one rule
> Say what changed for the customer first. #writing

| Do | Don't |
| --- | --- |
| "Pay in one step" | "Streamlined payment experience" |
| ==Short sentences== | Long ones |

\`\`\`ts
// Code blocks keep their highlighting in Live Preview.
const greeting = 'Hello, Northwind';
\`\`\`

![[northwind-flow.svg]]

See also [[Brand colours]], which doesn't exist yet: the link is dimmed, and clicking it offers to make the note.
`);
write(brain, 'sections/reference/northwind-flow.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="90" viewBox="0 0 480 90" font-family="sans-serif" font-size="14">
  <g fill="none" stroke="#7c5cff" stroke-width="2">
    <rect x="10" y="25" width="110" height="40" rx="8"/><rect x="185" y="25" width="110" height="40" rx="8"/><rect x="360" y="25" width="110" height="40" rx="8"/>
    <path d="M120 45h65M295 45h65"/>
  </g>
  <g fill="#7c5cff" text-anchor="middle"><text x="65" y="50">Cart</text><text x="240" y="50">Pay</text><text x="415" y="50">Done</text></g>
</svg>
`);
write(brain, 'sections/reference/glossary.md', fm({ title: 'Glossary', section: 'reference', tags: '[reference]', created: ymd(-14), updated: ymd(-14) }) + `
- **OPC:** one-page checkout. See [[Checkout Redesign overview#Goal]].
- **Release train:** the API ships every two weeks. See [[Orders API overview]].
`);

// Checkout Redesign: repo, branch, PR and key notes set.
write(brain, 'sections/checkout-redesign/checkout-redesign-overview.md', fm({
  title: 'Checkout Redesign overview', section: 'checkout-redesign', tags: '[project, overview]', created: ymd(-10), updated: ymd(-3),
  summary: 'Cut checkout from four steps to three by the end of next month.',
  repo: WEB_URL, branch: 'feature/checkout-redesign', pr: `${WEB_URL}/pull/12`,
  key_notes: ['[[Payment step decision]]', '[[Checkout kickoff]]'],
}) + `
## Goal

Cut checkout from four steps to three. Owner: Alex. Design: [[Priya]].

## Status

- [x] Kickoff held: [[Checkout kickoff]] ✅ ${ymd(-10)}
- [ ] Payment step copy signed off 📅 ${ymd(2)}

Decisions so far: [[Payment step decision]].
`);
write(brain, 'sections/checkout-redesign/decisions/payment-step-decision.md', fm({ title: 'Payment step decision', section: 'checkout-redesign', tags: '[decision]', created: ymd(-3), updated: ymd(-3) }) + `
Merge the details and payment steps. [[Priya Shah]] showed the prototype, and the [[Style guide]] wording was kept.

> [!warning] Open question
> Saved cards still need a home on the new step.
`);
write(brain, 'sections/checkout-redesign/meetings/checkout-kickoff.md', fm({ title: 'Checkout kickoff', section: 'checkout-redesign', tags: '[meeting]', created: ymd(-10), updated: ymd(-10) }) + `
With [[Priya Shah]] and [[Marco]]. Agreed the three-step goal in [[Checkout Redesign overview]].

Transcript: [[Checkout kickoff transcript]].
`);
write(brain, 'sections/checkout-redesign/meetings/transcripts/checkout-kickoff-transcript.md', fm({ title: 'Checkout kickoff transcript', section: 'checkout-redesign', tags: '[transcript]', created: ymd(-10), updated: ymd(-10) }) + `
**Alex:** Four steps is too many.
**Priya:** Agreed. I can have a prototype next week.
`);

// Orders API: repo and branch set, no PR, so "not set" shows.
write(brain, 'sections/orders-api/orders-api-overview.md', fm({
  title: 'Orders API overview', section: 'orders-api', tags: '[project, overview]', created: ymd(-12), updated: ymd(-9),
  summary: 'Release 2.4 adds order search.', repo: API_URL, branch: 'release/2.4', key_notes: ['[[Hosting decision]]'],
}) + `
## Goal

Ship release 2.4 with order search. Backend: [[Marco Bell]].
`);
write(brain, 'sections/orders-api/decisions/hosting-decision.md', fm({ title: 'Hosting decision', section: 'orders-api', tags: '[decision]', created: ymd(-9), updated: ymd(-9) }) + `
Stay on the current cluster until 2.4 ships. Made by [[Marco Bell]]; see [[Orders API overview]].
`);

// Legacy Billing: archived, but its open task keeps it in the Projects panel.
write(brain, 'sections/legacy-billing/legacy-billing-overview.md', fm({ title: 'Legacy Billing overview', section: 'legacy-billing', tags: '[project, overview]', created: ymd(-40), updated: ymd(-30), summary: 'Retired. One clean-up task left.' }) + `
Retired last month. Only the export clean-up in TASKS.md is left.
`);

// Inbox: a note in no project, so it lands under General.
write(brain, 'sections/inbox/ideas.md', fm({ title: 'Ideas', section: 'inbox', tags: '[inbox]', created: ymd(-5), updated: ymd(-5) }) + `
- Pin the [[Style guide]] somewhere handy.
- Show order search in the checkout? Ask [[Marco]].
`);

// Daily notes: yesterday and today. Tasks copied from TASKS.md show once in the panel.
const daily = (n, focus, checkoutLog) =>
  write(brain, `daily/daily-note-${ymd(n)}.md`, fm({ title: `Daily note ${ymd(n)}`, section: 'daily', tags: '[daily]', created: ymd(n), updated: ymd(n) }) + `
## Focus

- ${focus}

## General

### To-dos

- [ ] Renew the design tool licence 📅 ${ymd(-1)} ➕ ${ymd(-12)}

## Checkout Redesign

### Meetings

### To-dos

- [ ] Write the tech doc for the one-page checkout ➕ ${ymd(-1)}
- [ ] Review the payment step copy with [[Priya Shah]] 📅 ${ymd(2)} ➕ ${ymd(-3)}

### Log

- ${checkoutLog}

## Orders API

### To-dos

- [ ] Draft the release 2.4 notes 📅 ${ymd(5)} ➕ ${ymd(-4)}
`);
daily(-1, 'Get the payment step decided.', 'Decided: [[Payment step decision]].');
daily(0, 'Write the one-page checkout tech doc.', 'Started the tech doc.');

// The checklist, as a note: tick each item in Live Preview as you try it.
write(brain, 'START-HERE.md', fm({ title: 'Start here', section: 'inbox', tags: '[demo]', created: TODAY, updated: TODAY }) + `
# Try every Dossier feature

This brain is made up. Tick each line as you try it; ticking adds a done date.

## Editor

- [ ] Press Cmd+Alt+E (Ctrl+Alt+E) to switch this note between Live Preview and Markdown source
- [ ] Put your cursor on a line with **bold** or a [[Style guide]] link and see the Markdown show
- [ ] Open [[Style guide]]: callout, table, ==highlight==, code block, #writing tag and an embedded image
- [ ] Hover [[Priya]] (an alias) to see the start of her note
- [ ] Click [[Brand colours]] (missing, dimmed) and let Dossier make it
- [ ] Follow [[Glossary]] to a heading link: [[Checkout Redesign overview#Goal]]
- [ ] Type \`[[Pay\` on a new line below and pick [[Payment step decision]] from the list
- [ ] Look at the Properties panel at the top of [[Checkout Redesign overview]]

## Projects panel

- [ ] Click the BlackOps Dossier icon in the activity bar
- [ ] Checkout Redesign shows four open tasks, with "Ship the A/B test flag" in red because it is overdue
- [ ] The two tasks copied into today's daily note show once, not twice
- [ ] Legacy Billing is archived but still shows, because it has an open task
- [ ] Where work lives: Orders API has no PR, so it says "not set". Click it and paste any PR link
- [ ] Hover Branch on Orders API and pick another branch from the pencil
- [ ] Recently touched: notes changed in the last 7 days, with this note on top (it isn't committed)
- [ ] Right-click Checkout Redesign > Catch Me Up (sends the summarize-section skill to Copilot Chat)
- [ ] Start My Day in the panel's title bar

## Brain Graph

- [ ] Run "Dossier: Open Brain Graph" and find the people, decisions and both projects linked up

## Work repos

- [ ] Run "Dossier: Set Up Work Repos", pick both Northwind repos, and see dossier.workspace.json
- [ ] Run "Dossier: Open Work Workspace" and open it here: the brain and both repos sit side by side
- [ ] In the work workspace, type \`[[Arch\` in a brain note: northwind-web's docs/architecture.md isn't offered
- [ ] Ask Copilot, from this brain, to "write the tech doc for the one-page checkout in northwind-web"
`);

// Back-dated history, so Recently touched has something old and something new.
commit(brain, ['brain.json', '.vscode', '.claude', 'sections/reference', 'sections/people', 'sections/legacy-billing'], 'Start the Northwind brain', -14);
commit(brain, ['sections/orders-api'], 'Add the Orders API project', -9);
commit(brain, ['sections/checkout-redesign/meetings'], 'Log the checkout kickoff', -10);
commit(brain, ['sections/checkout-redesign/checkout-redesign-overview.md', 'sections/checkout-redesign/decisions'], 'Decide the payment step', -3);
commit(brain, ['sections/inbox/ideas.md', 'TASKS.md', `daily/daily-note-${ymd(-1)}.md`], 'Yesterday\'s notes', -1);
// Today's daily note and START-HERE.md are left uncommitted on purpose: Dossier counts them as today.

console.log(`Made the Northwind demo in ${out}

  northwind-brain/   open this folder in VS Code, then open START-HERE.md
  northwind-web/     fake work repo on feature/checkout-redesign
  northwind-api/     fake work repo on main, with a release/2.4 branch

  code "${brain}"`);
