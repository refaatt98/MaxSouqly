// MAX Management — desktop shell around the web app.
// Everything the system needs runs from the site, so updates reach the app on their own.
const { app, BrowserWindow, Menu, shell, session, ipcMain } = require('electron');
const path = require('path');

const APP_URL = 'https://maxsouqly.netlify.app';
const APP_HOST = new URL(APP_URL).host;

// ---------------------------------------------------------------- silent printing
// The web app hands a finished HTML document (receipt / kitchen ticket) to the shell,
// which renders it in a hidden window and prints it straight to the default printer —
// no dialog, no printer picking. This is what makes "confirm → it just prints" work.
// Race a promise against a timeout so no single step can wedge the whole print.
function withTimeout(p, ms, fallback) {
  return Promise.race([Promise.resolve(p).catch(() => fallback), new Promise((r) => setTimeout(() => r(fallback), ms))]);
}

const MICRONS_PER_PX = 264.5833; // 96 CSS px per inch, 25400 microns per inch

async function printDoc(html, opts = {}) {
  let pw = null;
  const printOnce = (silent, pageSize) =>
    new Promise((resolve) => {
      try {
        pw.webContents.print(
          {
            silent,
            printBackground: true,
            margins: { marginType: 'none' },
            ...(pageSize ? { pageSize } : {}),
            ...(opts.deviceName ? { deviceName: String(opts.deviceName) } : {}),
            ...(typeof opts.copies === 'number' && opts.copies > 0 ? { copies: Math.min(opts.copies, 5) } : {}),
          },
          (success, reason) => resolve({ success, reason }),
        );
      } catch (e) {
        resolve({ success: false, reason: String((e && e.message) || e) });
      }
    });
  try {
    pw = new BrowserWindow({
      show: false,
      width: 320,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    await withTimeout(pw.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)), 5000, null);
    // let fonts settle, but never wait on them for more than a moment (restaurant network can be slow)
    await withTimeout(
      pw.webContents.executeJavaScript('document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true'),
      1200,
      true,
    );
    // wait for the logo image too, so the measured height includes it
    await withTimeout(
      pw.webContents.executeJavaScript(
        'Promise.all(Array.from(document.images).map(i => i.complete ? 1 : new Promise(r => { i.onload = i.onerror = r; }))).then(() => true)',
      ),
      2000,
      true,
    );
    // Measure the rendered receipt. Silent printing with CSS 'size: auto' can produce an empty job
    // (prints "successfully" but nothing comes out of the printer), so we give it an explicit page size.
    const h = await withTimeout(
      pw.webContents.executeJavaScript('Math.ceil(Math.max(document.body.scrollHeight, document.documentElement.scrollHeight))'),
      1500,
      0,
    );
    const pageSize =
      h && h > 0 ? { width: 80000, height: Math.max(40000, Math.ceil(h * MICRONS_PER_PX) + 4000) } : undefined;

    // 1) try silent — straight to the chosen printer, no dialog. Bounded so a stuck printer can't wedge it.
    const r = await withTimeout(printOnce(true, pageSize), 8000, { success: false, reason: 'silent-timeout' });
    if (r.success) return { ok: true, handled: true };
    // 2) silent couldn't do it (no / wrong printer) → let the web layer show its own print dialog,
    //    which is the proven path, instead of a dialog parented to this hidden window.
    return { ok: false, error: String((r && r.reason) || 'print failed'), handled: false };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err), handled: false };
  } finally {
    try {
      if (pw && !pw.isDestroyed()) pw.destroy();
    } catch {
      /* ignore */
    }
  }
}

ipcMain.handle('max:print', (_e, payload) => {
  const { html, opts } = payload || {};
  if (typeof html !== 'string' || html.length === 0) return { ok: false, error: 'no content', handled: false };
  return printDoc(html, opts || {});
});

ipcMain.handle('max:printers', async () => {
  try {
    const list = win ? await win.webContents.getPrintersAsync() : [];
    return list.map((p) => ({ name: p.name, displayName: p.displayName, isDefault: p.isDefault }));
  } catch {
    return [];
  }
});

// one window only: opening the app again focuses the running one
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let win = null;

function createWindow() {
  win = new BrowserWindow({
    title: 'MAX Management',
    width: 1366,
    height: 860,
    minWidth: 1024,
    minHeight: 640,
    backgroundColor: '#131110',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
  });

  // keep the window title on the app name
  win.on('page-title-updated', (e) => {
    e.preventDefault();
    win.setTitle('MAX Management');
  });

  // links to other sites open in the normal browser; the system itself stays in the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (new URL(url).host === APP_HOST) return { action: 'allow' };
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    const host = new URL(url).host;
    if (host !== APP_HOST && !url.startsWith('file:')) {
      e.preventDefault();
      void shell.openExternal(url);
    }
  });

  // no internet: show a friendly page that retries by itself
  win.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3 = navigation replaced, not an error
    void win.loadFile(path.join(__dirname, 'offline.html'), { query: { to: url || APP_URL } });
  });

  // Ctrl/Cmd + R reload, F11 full screen, Ctrl/Cmd + +/- zoom
  win.webContents.on('before-input-event', (event, input) => {
    const mod = input.control || input.meta;
    if (input.type !== 'keyDown') return;
    if ((mod && input.key.toLowerCase() === 'r') || input.key === 'F5') {
      win.webContents.reloadIgnoringCache();
      event.preventDefault();
    } else if (input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    } else if (mod && (input.key === '=' || input.key === '+')) {
      win.webContents.setZoomLevel(win.webContents.getZoomLevel() + 0.5);
      event.preventDefault();
    } else if (mod && input.key === '-') {
      win.webContents.setZoomLevel(win.webContents.getZoomLevel() - 0.5);
      event.preventDefault();
    } else if (mod && input.key === '0') {
      win.webContents.setZoomLevel(0);
      event.preventDefault();
    }
  });

  void win.loadURL(APP_URL);
}

app.on('second-instance', () => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(() => {
  // the site may use notifications, sound and fullscreen; nothing else is granted
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    const host = (() => {
      try {
        return new URL(wc.getURL()).host;
      } catch {
        return '';
      }
    })();
    callback(host === APP_HOST && ['notifications', 'fullscreen', 'clipboard-sanitized-write'].includes(permission));
  });

  if (process.platform === 'darwin') {
    // standard Mac menu so copy / paste / quit shortcuts work
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { role: 'appMenu' },
        { role: 'editMenu' },
        { label: 'View', submenu: [{ role: 'reload' }, { role: 'togglefullscreen' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
        { role: 'windowMenu' },
      ]),
    );
  } else {
    Menu.setApplicationMenu(null);
  }

  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
