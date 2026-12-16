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
  print(html: string, opts?: { deviceName?: string; copies?: number }): Promise<{ ok: boolean; error?: string }>;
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

/**
 * Print a finished HTML document silently through the desktop app (no dialog, default printer).
 * Resolves true if the desktop printed it, false if there is no desktop bridge or the print failed
 * (so the caller can fall back to the normal dialog).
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
    // never hang: if the desktop doesn't answer at all, fall back to the dialog. This sits above the
    // desktop's own internal timeouts (~13.5s worst case) so a slow-but-working silent print is not
    // double-printed by the fallback.
    const timer = setTimeout(() => finish(false), 16000);
    Promise.resolve(d.print(html))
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
