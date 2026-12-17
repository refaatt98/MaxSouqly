// Bridge exposed to the MAX web app when it runs inside the desktop (Electron) shell.
// Printing goes through the normal browser print dialog, so no print bridge is needed —
// this only marks that the site is running inside the desktop app. In a normal browser
// window.maxDesktop is absent.
const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('maxDesktop', { app: 'max-management' });
