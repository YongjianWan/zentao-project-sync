/** Check the compiled form and its own Windows notification icon. No desktop input or user session. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../scripts/config.js';

const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
const app = path.join(ROOT, process.argv.includes('--verify') ? 'dist/verify' : 'dist', 'desktop/合序.exe');
if (!fs.existsSync(app)) throw Error('先构建 Windows 客户端。');
const folder = fs.mkdtempSync(path.join(ROOT, 'dist/tray-fixture-'));
const runner = path.join(folder, 'TrayCheck.exe');
const options = { cwd: ROOT, windowsHide: true, stdio: 'inherit', timeout: 20000 };
execFileSync(csc, ['/nologo', '/platform:x64', '/codepage:65001', '/r:System.Windows.Forms.dll',
  '/r:System.Drawing.dll', '/win32icon:' + path.join(ROOT, 'assets/hexu.ico'), '/out:' + runner,
  path.join(ROOT, 'dev/desktop-tray-check.cs')], options);
execFileSync(runner, [app], options);
