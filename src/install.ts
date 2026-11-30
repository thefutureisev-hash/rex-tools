/**
 * "Install app" support. Browsers announce that the app can be installed once,
 * soon after the page loads (often while the sign-in screen is showing), so the
 * announcement is caught here at start-up and kept until the button is pressed.
 */

export interface InstallPrompt extends Event {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: InstallPrompt | null = null;
export const installEvents = new EventTarget();

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as InstallPrompt;
    installEvents.dispatchEvent(new Event('change'));
  });
  window.addEventListener('appinstalled', () => {
    deferred = null;
    installEvents.dispatchEvent(new Event('change'));
  });
}

export const canPromptInstall = () => !!deferred;

/** Already running as an installed app */
export const isInstalled = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;

/** Shows the browser's install dialog; false when the browser hasn't offered one */
export async function promptInstall(): Promise<boolean> {
  if (!deferred) return false;
  const e = deferred;
  deferred = null;
  await e.prompt();
  installEvents.dispatchEvent(new Event('change'));
  return true;
}

/** Steps to install by hand, for this browser */
export function installSteps(): string[] {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return ['Open this page in Safari.', 'Tap the Share button (square with an arrow).', 'Tap "Add to Home Screen", then "Add".'];
  if (/SamsungBrowser/.test(ua)) return ['Tap the menu (☰) at the bottom.', 'Tap "Add page to", then "Home screen".'];
  if (/Android/.test(ua)) return ['Open this page in Chrome.', 'Tap the menu (⋮) at the top right.', 'Tap "Install app" (or "Add to Home screen"), then "Install".'];
  if (/Edg\//.test(ua)) return ['Click the menu (…) at the top right of Edge.', 'Choose "Apps", then "Install this site as an app".', 'Or click the install icon at the right of the address bar.'];
  if (/Firefox\//.test(ua)) return ['Firefox on a computer cannot install web apps.', 'Open this page in Chrome or Edge to install it.'];
  if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) return ['In Safari on a Mac: File menu, then "Add to Dock".'];
  return ['Click the install icon at the right of Chrome’s address bar (a screen with a down arrow),', 'or open the menu (⋮), then "Cast, save and share", then "Install page as app".'];
}
