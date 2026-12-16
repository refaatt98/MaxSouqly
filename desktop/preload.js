// Bridge exposed to the MAX web app when it runs inside the desktop (Electron) shell.
// It lets the site print receipts and kitchen tickets SILENTLY to the default printer —
// no print dialog, no choosing a printer each time. In a normal browser this object is
// absent, so the site falls back to the usual print dialog.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('maxDesktop', {
  app: 'max-management',
  // Print a complete HTML document silently. Resolves { ok: boolean, error?: string }.
  print: (html, opts) => ipcRenderer.invoke('max:print', { html, opts: opts || {} }),
  // Names of the installed printers (for an optional printer picker later).
  listPrinters: () => ipcRenderer.invoke('max:printers'),
});
