/** Messages between the extension host and the Live Preview webview. */
import type { NoteEntry } from './resolve';

export interface LinePos {
  line: number;
  ch: number;
}

export interface EditChange {
  from: LinePos;
  to: LinePos;
  insert: string;
}

export interface PreviewSettings {
  addDoneDate: boolean;
  readableLineLength: boolean;
  /** 'dossier' uses the built-in BlackOps Dossier palette; 'editor' follows VS Code's colors. */
  colors: 'dossier' | 'editor';
  /** Set when the editor runs in a web page (see src/web). Everything here is off inside VS Code. */
  web?: WebSettings;
}

/** What the web host switches on. VS Code owns undo, shortcuts and file names, so it leaves these out. */
export interface WebSettings {
  dark: boolean;
  mode: 'live' | 'source' | 'reading';
  /** Frontmatter keys the host manages itself. They sit behind "Show more" in Properties. */
  managedKeys: string[];
}

/** A field of the note that lives outside its Markdown, shown at the top as a property. */
export interface HostProperty {
  key: string;
  label: string;
  type: 'select' | 'text' | 'tags';
  value: string;
  /** For `tags`. */
  values?: string[];
  options?: { value: string; label: string }[];
  placeholder?: string;
}

export interface NoteMeta {
  title: string;
  properties: HostProperty[];
}

export interface Heading {
  level: number;
  text: string;
  /** Zero-based line. */
  line: number;
}

export interface CompletionItem {
  title: string;
  detail?: string;
}

export type HostMessage =
  | { type: 'init'; text: string; /** Web: numbers the texts the host sent, so an edit can say which one it was made on. */ rev?: number; eol: string; settings: PreviewSettings; notes: NoteEntry[]; docPath: string; css: string; cursor?: LinePos; meta?: NoteMeta }
  | { type: 'update'; text: string; ackSeq: number; rev?: number }
  | { type: 'notes'; notes: NoteEntry[]; /** Web: link targets that were looked up and don't exist. */ missing?: string[] }
  | { type: 'meta'; meta: NoteMeta }
  | { type: 'reveal'; line: number; focus: boolean }
  | { type: 'completions'; id: number; items: CompletionItem[] }
  | { type: 'noteContent'; id: number; note: { title: string; markdown: string } | null }
  | { type: 'settings'; settings: PreviewSettings }
  | { type: 'css'; css: string }
  | { type: 'image'; id: number; src: string | null; /** Web: the bytes, since the frame can't load anything itself. */ blob?: Blob };

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'edit'; seq: number; changes: EditChange[]; rev?: number }
  | { type: 'openLink'; target: string; subpath?: string; side: boolean }
  | { type: 'openHref'; href: string; side: boolean }
  | { type: 'resolveImage'; id: number; target: string; wiki: boolean }
  | { type: 'cursor'; pos: LinePos }
  | { type: 'copy'; text: string }
  | { type: 'switchToSource' }
  // Web host only.
  | { type: 'title'; value: string }
  | { type: 'property'; key: string; value: string; values?: string[] }
  | { type: 'outline'; headings: Heading[] }
  | { type: 'topLine'; line: number }
  | { type: 'links'; targets: string[] }
  | { type: 'completeNotes'; id: number; query: string }
  | { type: 'getNote'; id: number; target: string }
  | { type: 'shortcut'; name: 'save' | 'toggleReading' | 'switcher' };
