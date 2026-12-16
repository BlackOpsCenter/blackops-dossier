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
}

export type HostMessage =
  | { type: 'init'; text: string; eol: string; settings: PreviewSettings; notes: NoteEntry[]; docPath: string; css: string; cursor?: LinePos }
  | { type: 'update'; text: string; ackSeq: number }
  | { type: 'notes'; notes: NoteEntry[] }
  | { type: 'settings'; settings: PreviewSettings }
  | { type: 'css'; css: string }
  | { type: 'image'; id: number; src: string | null };

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'edit'; seq: number; changes: EditChange[] }
  | { type: 'openLink'; target: string; subpath?: string; side: boolean }
  | { type: 'openHref'; href: string; side: boolean }
  | { type: 'resolveImage'; id: number; target: string; wiki: boolean }
  | { type: 'cursor'; pos: LinePos }
  | { type: 'copy'; text: string }
  | { type: 'switchToSource' };
