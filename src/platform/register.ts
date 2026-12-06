import path from 'node:path';
import { runCmd } from './exec.js';

const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

export interface RegistrationResult {
  /**
   * The app declares LSUIElement / LSBackgroundOnly: macOS treats it as a
   * menu-bar / background app, so it has no Dock or Launchpad icon by design.
   */
  menuBarOnly: boolean;
  /** lsregister accepted the bundle; a soft failure only means the app may appear later. */
  registered: boolean;
}

function plistBool(plistPath: string, key: string): boolean {
  const res = runCmd('plutil', ['-extract', key, 'raw', '-o', '-', plistPath], { timeoutMs: 10_000 });
  return res.ok && /^(true|1|yes)$/i.test(res.stdout.trim());
}

/**
 * Register a freshly installed .app with Launch Services and report whether it
 * is a menu-bar app (which will never show up in Launchpad/Apps). Never throws:
 * registration is a nicety, not part of the install contract.
 */
export function registerApplication(appPath: string): RegistrationResult {
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  const menuBarOnly = plistBool(plist, 'LSUIElement') || plistBool(plist, 'LSBackgroundOnly');
  const res = runCmd(LSREGISTER, ['-f', appPath], { timeoutMs: 30_000 });
  return { menuBarOnly, registered: res.ok };
}
