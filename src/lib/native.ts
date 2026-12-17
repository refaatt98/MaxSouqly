// Bridge to the MAX Management phone apps (Android / iOS). A WebView there cannot print or download
// on its own, so the page hands the work to the app. In a normal browser these return false and do nothing.

interface AndroidBridge {
  print(html: string, title: string): void;
  saveFile(name: string, mime: string, base64: string): void;
}
interface IosHandlers {
  maxPrint?: { postMessage(m: unknown): void };
  maxSave?: { postMessage(m: unknown): void };
}
interface DesktopBridge {
  app: string;
  print(html: string, opts?: { deviceName?: string; copies?: number }): Promise<{ ok: boolean; error?: string; handled?: boolean }>;
  listPrinters(): Promise<{ name: string; displayName: string; isDefault: boolean }[]>;
}

const android = (): AndroidBridge | undefined => (window as unknown as { MaxNative?: AndroidBridge }).MaxNative;
const ios = (): IosHandlers | undefined =>
  (window as unknown as { webkit?: { messageHandlers?: IosHandlers } }).webkit?.messageHandlers;
const desktop = (): DesktopBridge | undefined => (window as unknown as { maxDesktop?: DesktopBridge }).maxDesktop;

export function isNativeApp(): boolean {
  return Boolean(android() || ios()?.maxPrint || desktop());
}

/** Running inside the Windows / Mac desktop shell (Electron), which can print silently. */
export function isDesktopApp(): boolean {
  return Boolean(desktop());
}

export interface DesktopPrinter {
  name: string;
  displayName: string;
  isDefault: boolean;
}

// Which printer the desktop app prints receipts on. Chosen by this device (the cashier's computer)
// and kept on it, so silent print no longer depends on which printer Windows calls "default".
const PRINTER_KEY = 'max.desktop.printer';
export function getDesktopPrinter(): string | null {
  try {
    return localStorage.getItem(PRINTER_KEY);
  } catch {
    return null;
  }
}
export function setDesktopPrinter(name: string | null): void {
  try {
    if (name) localStorage.setItem(PRINTER_KEY, name);
    else localStorage.removeItem(PRINTER_KEY);
  } catch {
    /* ignore */
  }
}
export function listDesktopPrinters(): Promise<DesktopPrinter[]> {
  const d = desktop();
  if (!d) return Promise.resolve([]);
  return Promise.resolve(d.listPrinters())
    .then((l) => (Array.isArray(l) ? l : []))
    .catch(() => []);
}

/**
 * Print a finished HTML document silently through the desktop app — on the printer this device chose
 * (or the system default if none chosen). Resolves { ok, error? }; never hangs.
 */
export function desktopPrintResult(html: string): Promise<{ ok: boolean; error?: string; handled: boolean }> {
  const d = desktop();
  if (!d) return Promise.resolve({ ok: false, error: 'not-desktop', handled: false });
  const deviceName = getDesktopPrinter() || undefined;
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: { ok: boolean; error?: string; handled: boolean }) => {
      if (done) return;
      done = true;
      resolve(r);
    };
    // Last-resort backstop only: the desktop normally answers quickly (silent) or when the user acts in
    // the fallback dialog. This fires only if the shell is truly stuck. Kept high so a dialog the cashier
    // is still using is not treated as a failure and double-printed.
    const timer = setTimeout(() => finish({ ok: false, error: 'timeout', handled: false }), 180000);
    Promise.resolve(d.print(html, deviceName ? { deviceName } : undefined))
      .then((r) => {
        clearTimeout(timer);
        finish({ ok: Boolean(r && r.ok), error: r && r.error, handled: Boolean(r && r.handled) });
      })
      .catch((e) => {
        clearTimeout(timer);
        finish({ ok: false, error: String(e), handled: false });
      });
  });
}

/**
 * Print a finished HTML document silently through the desktop app. Resolves true if printed,
 * false if there is no desktop bridge or the print failed (so the caller can fall back to the dialog).
 */
export function desktopPrint(html: string): Promise<boolean> {
  const d = desktop();
  if (!d) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (v: boolean) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    const timer = setTimeout(() => finish(false), 16000);
    Promise.resolve(d.print(html, getDesktopPrinter() ? { deviceName: getDesktopPrinter() as string } : undefined))
      .then((r) => {
        clearTimeout(timer);
        finish(Boolean(r && r.ok));
      })
      .catch(() => {
        clearTimeout(timer);
        finish(false);
      });
  });
}

/** Print a complete HTML document through the app. */
export function nativePrint(html: string, title: string): boolean {
  const a = android();
  if (a) {
    a.print(html, title);
    return true;
  }
  const h = ios()?.maxPrint;
  if (h) {
    h.postMessage({ html, title });
    return true;
  }
  return false;
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Save / share a text file (CSV) through the app. */
export function nativeSave(name: string, mime: string, text: string): boolean {
  const a = android();
  if (a) {
    a.saveFile(name, mime, toBase64(text));
    return true;
  }
  const h = ios()?.maxSave;
  if (h) {
    h.postMessage({ name, mime, base64: toBase64(text) });
    return true;
  }
  return false;
}
