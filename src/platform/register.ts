import path from 'node:path';
import { runCmd } from './exec.js';

const LSREGISTER =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

export interface RegistrationResult {
  /**
   * Info.plist declares LSUIElement / LSBackgroundOnly. Informational only:
   * this static flag does NOT predict runtime appearance. Apps may switch their
   * activation policy at launch (LocalSend 1.19 ships LSUIElement=true yet has
   * a normal window and Dock icon), and a declared menu-bar app still lives in
   * ~/Applications and is fully visible in Finder. Callers must not tell the
   * user the app is "invisible", "has no Dock icon" or "did not install".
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
 * Register a freshly installed .app with Launch Services and report the static
 * LSUIElement / LSBackgroundOnly flag. The flag is informational: it does not
 * tell whether the app will show a Dock icon or a window at runtime. Never
 * throws: registration is a nicety, not part of the install contract.
 */
export function registerApplication(appPath: string): RegistrationResult {
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  const menuBarOnly = plistBool(plist, 'LSUIElement') || plistBool(plist, 'LSBackgroundOnly');
  const res = runCmd(LSREGISTER, ['-f', appPath], { timeoutMs: 30_000 });
  return { menuBarOnly, registered: res.ok };
}
