/**
 * Entry for the editor inside a web page. It runs in a sandboxed iframe with an
 * opaque origin, and speaks the same protocol the VS Code webview does, over
 * postMessage to the page that holds it.
 */
import type { WebviewMessage } from '../core/protocol';

(window as unknown as { acquireVsCodeApi: unknown }).acquireVsCodeApi = () => ({
  // The frame's origin is opaque, so it can't name the parent's. Nothing secret goes out: it's the note the parent sent.
  postMessage: (m: WebviewMessage) => window.parent.postMessage({ dossier: 1, m }, '*'),
  getState: () => null,
  setState: () => {},
});
