import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import {
  DEAD_DROP_PAGE,
  DEFAULT_INBOX,
  DeadDropClient,
  DeadDropError,
  fileStem,
  fileText,
  holdsItem,
  inboxPath,
  linkCode,
  linkUrl,
  newKey,
  outgoingNote,
  waitingWords,
  whyNot,
  type Brain,
  type FetchLike,
  type Item,
  type OutgoingNote,
} from './core/deadDrop';
import { basename } from './core/resolve';
import { isoDate } from './core/tasks';
import { isMarkdown, type VaultIndex } from './vaultIndex';
import type { ProjectsModel } from './projectsView';

export const DEAD_DROP_VIEW = 'dossier.deadDrop';
const KEY = 'dossier.deadDrop.key';
const LAST_CHECK = 'dossier.deadDrop.lastCheck';
/** Items saved here whose confirmation didn't get through. They come again, and are skipped. */
const UNCONFIRMED = 'dossier.deadDrop.unconfirmed';
const INBOX_ROOT = 'dossier.deadDrop.inboxRoot';

const LINK_POLL_MS = 3_000;
const LINK_FOR_MS = 10 * 60_000;
/** How often an open window looks at the date. It asks BlackOps once a day. */
const LOOK_EVERY_MS = 30 * 60_000;
/** Notes named in the confirmation before "and N more". */
const NAMED = 15;
const PAUSED = 'This computer is paused in BlackOps, so nothing can be pulled or sent. Resume it on the Dead Drop page.';

export interface DeadDropHost {
  secrets: vscode.SecretStorage;
  state: vscode.Memento;
  vault: Pick<VaultIndex, 'whenReady' | 'facts' | 'uriOf' | 'pathOf' | 'index'>;
  projects: Pick<ProjectsModel, 'whenReady' | 'getViews' | 'folderOf'>;
  /** The note open in Live Preview, if one is. */
  openNote?: () => vscode.Uri | undefined;
  fetchFn?: FetchLike;
  today?: () => string;
  pause?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The Dead Drop panel and its commands: sign in, check, pull, send, sign out. */
export class DeadDrop {
  /** What to say to a second press while a job runs. */
  private job: string | null = null;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  /** From the last check; null before one, and when signed out. */
  waiting: number | null = null;
  signedIn = false;

  constructor(private readonly host: DeadDropHost) {}

  /** Whether this computer holds a key, at the start and when another window signs in or out. Asks BlackOps nothing. */
  async restore(): Promise<void> {
    const signedIn = (await this.host.secrets.get(KEY)) !== undefined;
    if (signedIn !== this.signedIn) this.show(signedIn);
  }

  private show(signedIn: boolean, waiting: number | null = null): void {
    this.signedIn = signedIn;
    this.waiting = waiting;
    void vscode.commands.executeCommand('setContext', 'dossier.deadDrop.signedIn', signedIn);
    this.changed.fire();
  }

  private client(key: string): DeadDropClient {
    return new DeadDropClient(key, this.host.fetchFn);
  }

  /** One job at a time, since two could write the same item or keep the wrong key. */
  private async alone(job: string, run: () => Promise<void>, quiet = false): Promise<void> {
    if (this.job) {
      if (!quiet) void vscode.window.showInformationMessage(this.job);
      return;
    }
    this.job = job;
    try {
      await run();
    } finally {
      this.job = null;
    }
  }

  /**
   * Runs a job with this computer's key, and says what went wrong. `seen` shows
   * what BlackOps said is waiting, unless the key was changed or removed since.
   */
  private async withClient(run: (client: DeadDropClient, seen: (waiting: number | null) => Promise<void>) => Promise<void>, quiet = false): Promise<void> {
    let after: (() => Promise<unknown>) | undefined;
    await this.alone(
      'Dead Drop is still busy with the last thing you asked. Finish or cancel that first.',
      async () => {
        const key = await this.host.secrets.get(KEY);
        const current = async () => (await this.host.secrets.get(KEY)) === key;
        if (!key) {
          if (!quiet) after = async () => (await vscode.window.showInformationMessage('Sign in to BlackOps to use Dead Drop.', 'Sign in')) && this.signIn();
          return;
        }
        try {
          await run(this.client(key), async (waiting) => {
            if (await current()) this.show(true, waiting);
          });
        } catch (error) {
          if (error instanceof DeadDropError && error.signedOut) {
            // Another window may have signed in again since: that key stays.
            if (!(await current())) return;
            await this.host.secrets.delete(KEY);
            this.show(false);
            after = async () => (await vscode.window.showWarningMessage('This computer was signed out of BlackOps, so Dead Drop is off.', 'Sign in again')) && this.signIn();
          } else if (!quiet) {
            void vscode.window.showErrorMessage(error instanceof Error ? error.message : 'Dead Drop did not work. Try again.');
          }
        }
      },
      quiet,
    );
    await after?.();
  }

  // -------------------------------------------------------------------------

  async signIn(): Promise<void> {
    let done = false;
    await this.alone('Dead Drop is waiting for you to approve this computer in BlackOps. Approve or cancel that first.', async () => {
      if ((await this.host.secrets.get(KEY)) && (await vscode.window.showWarningMessage('This computer is signed in already. Sign in again?', { modal: true }, 'Sign in again')) !== 'Sign in again') return;
      const key = newKey();
      if (!(await vscode.env.openExternal(vscode.Uri.parse(linkUrl(key))))) {
        const copy = await vscode.window.showWarningMessage('The browser did not open. Copy the link and open it yourself?', { modal: true }, 'Copy link');
        if (copy !== 'Copy link') return;
        await vscode.env.clipboard.writeText(linkUrl(key));
      }
      const name = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Check that BlackOps shows ${linkCode(key)}, then approve it there.`, cancellable: true },
        (_progress, cancelled) => this.approved(key, cancelled),
      );
      if (!name) return;
      await this.host.secrets.store(KEY, key);
      this.show(true);
      done = true;
      void vscode.window.showInformationMessage(`Dead Drop is on. BlackOps calls this computer "${name}".`);
    });
    if (done) await this.check();
  }

  /** Waits for the approval in the browser. Gives the computer's name, or nothing when it was called off. */
  private async approved(key: string, cancelled: vscode.CancellationToken): Promise<string | undefined> {
    const client = this.client(key);
    const pause = this.host.pause ?? wait;
    for (let waited = 0; waited < LINK_FOR_MS && !cancelled.isCancellationRequested; waited += LINK_POLL_MS) {
      await pause(LINK_POLL_MS);
      try {
        const { name } = await client.status();
        // Approved, but called off here: end the key, since nothing keeps it.
        if (!cancelled.isCancellationRequested) return name;
        await client.signOut();
      } catch (error) {
        // Not approved yet, or the network is away for a moment.
        if (!(error instanceof DeadDropError)) throw error;
      }
    }
    if (!cancelled.isCancellationRequested) void vscode.window.showWarningMessage('Nobody approved this computer in BlackOps, so it is not signed in.');
    return undefined;
  }

  async signOut(): Promise<void> {
    const key = await this.host.secrets.get(KEY);
    if (!key) return;
    await this.host.secrets.delete(KEY);
    this.show(false);
    try {
      await this.client(key).signOut();
      void vscode.window.showInformationMessage('Signed out of Dead Drop. What waits for this computer stays in BlackOps.');
    } catch (error) {
      if (error instanceof DeadDropError && error.signedOut) return;
      const open = await vscode.window.showWarningMessage('Signed out here, but BlackOps could not be told. Sign this computer out on the Dead Drop page too.', 'Open Dead Drop page');
      if (open) await this.openPage();
    }
  }

  async openPage(): Promise<void> {
    await vscode.env.openExternal(vscode.Uri.parse(DEAD_DROP_PAGE));
  }

  // -------------------------------------------------------------------------

  /** The daily check. Asks how much is waiting, once a day, and says so when there is something. Pulls nothing. */
  async dailyCheck(): Promise<void> {
    const today = (this.host.today ?? (() => isoDate(new Date())))();
    if (!this.signedIn || this.host.state.get<string>(LAST_CHECK) === today) return;
    await this.check(async () => {
      // Only a check that got an answer counts for the day.
      await this.host.state.update(LAST_CHECK, today);
    });
  }

  /** Asks now. Without `done` it was pressed, or follows a sign-in. */
  async check(done?: () => Promise<void>): Promise<void> {
    let waiting = 0;
    await this.withClient(async (client, seen) => {
      const status = await client.status();
      waiting = status.waiting;
      await seen(status.paused ? null : waiting);
      if (status.paused && !done) void vscode.window.showWarningMessage(PAUSED);
      await done?.();
    }, done !== undefined);
    if (waiting > 0 && (await vscode.window.showInformationMessage(`${waitingWords(waiting)} in Dead Drop for this computer.`, 'Pull')) === 'Pull') await this.pull();
  }

  // -------------------------------------------------------------------------

  /** Brings in everything that waits, as new files in the inbox folder. */
  async pull(): Promise<void> {
    await this.withClient(async (client, seen) => {
      const inbox = await this.inbox();
      if (!inbox) return;
      const saved: vscode.Uri[] = [];
      await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Pulling from Dead Drop' }, async () => {
        // What was saved last time without BlackOps hearing of it.
        await this.confirm(client, []);
        for (let after = 0, more = true; more; ) {
          const page = await client.items(after);
          const ids: string[] = [];
          for (const item of page.items) {
            const uri = await this.save(inbox.folder, item);
            if (uri) saved.push(uri);
            ids.push(item.id);
            await this.host.state.update(UNCONFIRMED, [...this.unconfirmed(), item.id]);
          }
          await this.confirm(client, ids);
          after = page.items.at(-1)?.seq ?? after;
          more = page.more && page.items.length > 0;
        }
      });
      if (saved.length === 0) {
        const { paused } = await client.status();
        await seen(paused ? null : 0);
        void (paused ? vscode.window.showWarningMessage(PAUSED) : vscode.window.showInformationMessage('Nothing is waiting for this computer.'));
        return;
      }
      await seen(0);
      // Not awaited: the message can stay up while other work goes on.
      void vscode.window.showInformationMessage(`Pulled ${plural(saved.length, 'item')} into ${inbox.label}.`, 'Open').then(async (open) => {
        if (open) await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(saved[saved.length - 1]), { preview: false });
      });
    });
  }

  private unconfirmed(): string[] {
    return this.host.state.get<string[]>(UNCONFIRMED) ?? [];
  }

  private async confirm(client: DeadDropClient, ids: string[]): Promise<void> {
    const all = [...new Set([...this.unconfirmed(), ...ids])];
    for (let i = 0; i < all.length; i += 200) await client.confirm(all.slice(i, i + 200));
    if (all.length > 0) await this.host.state.update(UNCONFIRMED, []);
  }

  /** Writes a new file and never over one that is there. Nothing when this item is there already. */
  private async save(folder: vscode.Uri, item: Item): Promise<vscode.Uri | undefined> {
    if (this.unconfirmed().includes(item.id)) return undefined;
    const from = this.host.vault.pathOf(folder);
    const content = fileText(item, (target) => this.host.vault.index.resolve(target, from) !== null);
    const stem = fileStem(item);
    for (let n = 1; ; n++) {
      const uri = vscode.Uri.joinPath(folder, `${stem}${n === 1 ? '' : `-${n}`}.md`);
      const there = await read(uri);
      if (there === undefined) {
        await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(content));
        return uri;
      }
      if (holdsItem(there, item.id)) return undefined;
    }
  }

  /** The inbox folder: in the brain, or in the workspace folder when there is no brain. Asks once when there are several. */
  private async inbox(): Promise<{ folder: vscode.Uri; label: string } | undefined> {
    const setting = vscode.workspace.getConfiguration('dossier.deadDrop').get<string>('inbox', DEFAULT_INBOX);
    const path = inboxPath(setting);
    if (!path) {
      void vscode.window.showErrorMessage(`dossier.deadDrop.inbox has to be a folder inside your workspace, such as ${DEFAULT_INBOX}. It is set to "${setting}".`);
      return undefined;
    }
    await this.host.projects.whenReady();
    const brains = this.host.projects.getViews().flatMap(({ brain }) => {
      const root = brain.hasConfig ? this.host.projects.folderOf(brain) : undefined;
      return root ? [{ label: brain.name, root }] : [];
    });
    const places = brains.length > 0 ? brains : (vscode.workspace.workspaceFolders ?? []).map((f) => ({ label: f.name, root: f.uri }));
    if (places.length === 0) {
      void vscode.window.showErrorMessage('Open the folder your notes are in first, so Dossier has somewhere to put them.');
      return undefined;
    }
    let place = places.length === 1 ? places[0] : places.find((p) => p.root.toString() === this.host.state.get<string>(INBOX_ROOT));
    if (!place) {
      place = await vscode.window.showQuickPick(places.map((p) => ({ ...p, description: p.root.fsPath })), { title: 'Where should Dead Drop put what it pulls?', ignoreFocusOut: true });
      if (!place) return undefined;
      await this.host.state.update(INBOX_ROOT, place.root.toString());
    }
    return { folder: vscode.Uri.joinPath(place.root, path), label: path };
  }

  // -------------------------------------------------------------------------

  /** Sends the notes given, or the ones picked from a list, to one brain, after a yes to exactly that. */
  async send(given?: vscode.Uri[]): Promise<void> {
    await this.withClient(async (client) => {
      const uris = given?.length ? given.filter(isMarkdown) : await this.pickNotes();
      if (!uris) return;
      if (uris.length === 0) return void vscode.window.showErrorMessage('Dead Drop sends Markdown notes. Pick one or more.');

      const notes: Array<{ note: OutgoingNote; path: string; sendKey: string }> = [];
      for (const uri of uris) {
        // The text as it is on screen, saved or not.
        const note = outgoingNote((await vscode.workspace.openTextDocument(uri)).getText(), basename(uri.path));
        const why = whyNot(note);
        if (why) return void vscode.window.showErrorMessage(`"${note.title}" can't be sent: ${why}. Nothing was sent.`);
        notes.push({ note, path: this.host.vault.pathOf(uri), sendKey: randomUUID() });
      }

      const { brains, paused } = await client.status();
      if (paused) return void vscode.window.showWarningMessage(PAUSED);
      const brain = await this.pickBrain(brains);
      if (!brain) return;

      const names = notes.slice(0, NAMED).map(({ note, path }) => `• ${note.title} (${path})`);
      if (notes.length > NAMED) names.push(`and ${notes.length - NAMED} more`);
      const detail = [...names, '', `The full text of ${notes.length === 1 ? 'this note' : 'these notes'} leaves this computer and goes to BlackOps, where it waits in the brain's Triage lane. Pictures and attached files stay here.`].join('\n');
      const yes = `Send ${notes.length === 1 ? 'it' : plural(notes.length, 'note')}`;
      if ((await vscode.window.showWarningMessage(`Send ${plural(notes.length, 'note')} to "${brain.name}"?`, { modal: true, detail }, yes)) !== yes) return;

      let sent = 0;
      try {
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Sending to ${brain.name}` }, async () => {
          for (const { note, sendKey } of notes) {
            await client.send(brain.id, note, sendKey);
            sent++;
          }
        });
      } catch (error) {
        if (!(error instanceof DeadDropError) || error.signedOut) throw error;
        throw new DeadDropError(`${sent > 0 ? `Sent ${sent} of ${notes.length}. ` : ''}"${notes[sent].note.title}" was not sent. ${error.message}`);
      }
      void vscode.window.showInformationMessage(`Sent ${plural(sent, 'note')} to ${brain.name}. ${sent === 1 ? 'It waits' : 'They wait'} in Triage in BlackOps.`);
    });
  }

  private async pickNotes(): Promise<vscode.Uri[] | undefined> {
    await this.host.vault.whenReady();
    const open = (this.host.openNote?.() ?? vscode.window.activeTextEditor?.document.uri)?.toString();
    const notes = [...this.host.vault.facts.keys()].flatMap((path) => {
      const uri = this.host.vault.uriOf(path);
      return uri ? [{ label: basename(path), description: path, uri, picked: uri.toString() === open }] : [];
    });
    if (notes.length === 0) return [];
    // The open note first, and ticked.
    notes.sort((a, b) => Number(b.picked) - Number(a.picked) || a.description.localeCompare(b.description));
    const picked = await vscode.window.showQuickPick(notes, { canPickMany: true, matchOnDescription: true, title: 'Send to BlackOps', placeHolder: 'Pick the notes to send' });
    return picked?.map((p) => p.uri);
  }

  private async pickBrain(brains: Brain[]): Promise<Brain | undefined> {
    if (brains.length === 0) {
      const open = await vscode.window.showInformationMessage('This computer may only pull. To send, tick a brain for it on the Dead Drop page in BlackOps.', 'Open Dead Drop page');
      if (open) await this.openPage();
      return undefined;
    }
    if (brains.length === 1) return brains[0];
    const picked = await vscode.window.showQuickPick(brains.map((brain) => ({ label: brain.name, description: brain.site, brain })), { title: 'Send to BlackOps', placeHolder: 'Pick a brain' });
    return picked?.brain;
  }
}

async function read(uri: vscode.Uri): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
  } catch (error) {
    if (error instanceof vscode.FileSystemError && error.code === 'FileNotFound') return undefined;
    throw error;
  }
}

/** An empty list: the panel's buttons are its welcome text, in package.json. */
const NO_ROWS: vscode.TreeDataProvider<never> = { getChildren: () => [], getTreeItem: (row) => row };

export function registerDeadDrop(context: vscode.ExtensionContext, host: Pick<DeadDropHost, 'vault' | 'projects' | 'openNote'>): void {
  const drop = new DeadDrop({ secrets: context.secrets, state: context.globalState, ...host });
  const view = vscode.window.createTreeView(DEAD_DROP_VIEW, { treeDataProvider: NO_ROWS });
  const draw = () => {
    const n = drop.waiting;
    view.description = n === null ? undefined : n === 0 ? 'nothing waiting' : `${n} waiting`;
    view.badge = n ? { value: n, tooltip: `${waitingWords(n)} in Dead Drop` } : undefined;
  };
  const command = (id: string, run: (...args: never[]) => unknown) => vscode.commands.registerCommand(`dossier.deadDrop.${id}`, run);
  const timer = setInterval(() => void drop.dailyCheck(), LOOK_EVERY_MS);
  context.subscriptions.push(
    view,
    drop.onDidChange(draw),
    // Another window signed in or out.
    context.secrets.onDidChange(({ key }) => void (key === KEY && drop.restore())),
    command('signIn', () => drop.signIn()),
    command('signOut', () => drop.signOut()),
    command('check', () => drop.check()),
    command('pull', () => drop.pull()),
    command('send', () => drop.send()),
    // From a right-click: the note clicked, or every note selected with it.
    command('sendThis', (clicked?: vscode.Uri, selected?: vscode.Uri[]) => drop.send(selected?.length ? selected : clicked ? [clicked] : undefined)),
    command('openPage', () => drop.openPage()),
    { dispose: () => clearInterval(timer) },
  );
  void drop.restore().then(() => drop.dailyCheck());
}
