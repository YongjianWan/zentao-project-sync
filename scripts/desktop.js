import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ROOT } from './config.js';
import { projectApp } from './webui.js';
import { atomic } from './storage.js';

const run = promisify(execFile);
const windows = (...parts) => path.resolve(process.env.SystemRoot || 'C:\\Windows', ...parts);
export const appRoot =
  typeof Bun !== 'undefined' &&
  process.execPath.toLowerCase().endsWith('.exe') &&
  !process.execPath.toLowerCase().endsWith('bun.exe')
    ? path.dirname(process.execPath)
    : ROOT;
export function resource(file) {
  if (globalThis.hexuResources?.[file]) return Buffer.from(globalThis.hexuResources[file], 'base64');
  return fs.readFileSync(path.join(appRoot, file));
}
const ps = (script, args = {}, options = {}) =>
  run(
    windows('System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-WindowStyle',
      'Hidden',
      '-EncodedCommand',
      Buffer.from(
        "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " +
          script,
        'utf16le'
      ).toString('base64'),
    ],
    { windowsHide: true, timeout: 180000, env: { ...process.env, ...args }, ...options }
  );

export function validLocalFile(file, ext = '.mpp') {
  if (
    typeof file !== 'string' ||
    !path.isAbsolute(file) ||
    (process.platform === 'win32' && !/^[a-z]:[/\\]/i.test(file)) ||
    path.extname(file).toLowerCase() !== ext ||
    /^[/\\]{2}/.test(file) ||
    file.slice(2).includes(':') ||
    /[\x00-\x1f]/.test(file)
  )
    throw new Error('请选择本机的 ' + ext + ' 文件。');
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || !info.size || info.size > 128 * 1024 * 1024)
    throw new Error('请选择本机有效文件，文件上限为 128 MB。');
  if (ext === '.mpp') {
    const f = fs.openSync(file, 'r');
    const head = Buffer.alloc(8);
    try {
      fs.readSync(f, head, 0, 8, 0);
    } finally {
      fs.closeSync(f);
    }
    if (head.toString('hex') !== 'd0cf11e0a1b11ae1')
      throw new Error('文件格式不符，请在 Microsoft Project 中另存为标准 MPP。');
  }
  return path.resolve(file);
}

export const desktop = {
  available: () => !!projectApp(),
  async savePlan() {
    let stdout;
    try {
      ({ stdout } = await ps(`
      Add-Type -AssemblyName System.Windows.Forms
      $win=New-Object System.Windows.Forms.Form
      $win.TopMost=$true
      $win.ShowInTaskbar=$false
      $win.Opacity=0
      $dlg=New-Object System.Windows.Forms.SaveFileDialog
      $dlg.Title='保存新主计划 · 文件名将作为建议项目名称'
      $dlg.Filter='Microsoft Project (*.mpp)|*.mpp'
      $dlg.DefaultExt='mpp'
      $dlg.AddExtension=$true
      $dlg.OverwritePrompt=$false
      $dlg.CheckPathExists=$true
      $dlg.RestoreDirectory=$true
      try{
        $win.Show()
        $win.Activate()
        while($dlg.ShowDialog($win) -eq 'OK'){
          if([IO.File]::Exists($dlg.FileName)){
            [void][System.Windows.Forms.MessageBox]::Show($win,'同名文件已存在。请换一个文件名，原计划将保留。','合序')
            continue
          }
          [Console]::Write($dlg.FileName)
          break
        }
      }finally{$dlg.Dispose();$win.Dispose()}
      `));
    } catch {
      throw new Error('无法打开主计划保存窗口，请检查本机桌面权限。');
    }
    return validateSavePath(stdout);
  },
  async choose(kind) {
    const handoff = kind === 'handoff';
    let stdout;
    try {
      ({ stdout } = await ps(
        `
      Add-Type -AssemblyName System.Windows.Forms
      $win=New-Object System.Windows.Forms.Form
      $win.TopMost=$true
      $win.ShowInTaskbar=$false
      $win.Opacity=0
      $dlg=New-Object System.Windows.Forms.OpenFileDialog
      $dlg.Title=$env:HEXU_TITLE
      $dlg.Filter=$env:HEXU_FILTER
      $dlg.CheckFileExists=$true
      $dlg.RestoreDirectory=$true
      try{
        $win.Show()
        $win.Activate()
        if($dlg.ShowDialog($win) -eq 'OK'){[Console]::Write($dlg.FileName)}
      }finally{$dlg.Dispose();$win.Dispose()}
      `,
        {
          HEXU_TITLE: handoff ? '选择同步交接记录' : '选择已保存并关闭的 Project 主计划',
          HEXU_FILTER: handoff ? '合序交接记录 (*.json)|*.json' : 'Microsoft Project (*.mpp)|*.mpp',
        }
      ));
    } catch {
      throw new Error('未能打开文件选择窗口，请检查本机 PowerShell 和桌面权限。');
    }
    return validateSelection(stdout, kind);
  },
  async open(file) {
    validLocalFile(file);
    const app = projectApp();
    if (!app) throw new Error('这台电脑未检测到 Microsoft Project。');
    const { spawn } = await import('node:child_process');
    await new Promise((resolve, reject) => {
      const child = spawn(app, [file], { stdio: 'ignore', detached: true, shell: false, windowsHide: false });
      child.once('error', () => reject(new Error('请用 Microsoft Project 手动打开这份主计划。')));
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
  },
};

export function validateSavePath(file) {
  if (!file) return null;
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.mpp' ||
      (process.platform === 'win32' && !/^[a-z]:[/\\]/i.test(file)) || /[\x00-\x1f]/.test(file) ||
      /^[/\\]{2}/.test(file) || file.slice(2).includes(':') || fs.existsSync(file))
    throw new Error('请在本机目录选择一个尚不存在的 MPP 文件。');
  return path.resolve(file);
}
export function validateSelection(file, kind) {
  if (!file) return null;
  const chosen = validLocalFile(file, kind === 'handoff' ? '.json' : '.mpp');
  if (kind !== 'handoff' && ['标准项目计划.mpp', '示例项目计划.mpp'].some(
    (name) => chosen.toLowerCase() === path.resolve(appRoot, 'templates', name).toLowerCase()
  )) throw new Error('请先将模板另存为本项目的主计划，保留原模板供下次使用。');
  return chosen;
}

// 独立应用窗口保留系统缩放、复制、下载和键盘支持，不要求注册或安装浏览器扩展。
export async function openWindow(url) {
  if (process.platform !== 'win32' || !/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{64}\/$/.test(url)) return false;
  const { spawn } = await import('node:child_process');
  for (const folder of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) {
    if (!folder) continue;
    const app = path.join(folder, 'Microsoft', 'Edge', 'Application', 'msedge.exe');
    if (!fs.existsSync(app)) continue;
    const launched = await new Promise((resolve) => {
      const child = spawn(app, ['--app=' + url, '--window-size=1480,960'], {
        shell: false,
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
      });
      child.once('error', () => resolve(false));
      child.once('spawn', () => {
        child.unref();
        resolve(true);
      });
    });
    if (launched) return true;
  }
  return false;
}

// 本机可选记住身份。凭据只由当前 Windows 用户的 DPAPI 保护，密码不落盘。
const dpapi = `Add-Type -AssemblyName System.Security
$b=[Convert]::FromBase64String($env:HEXU_PAYLOAD)
$s=[Security.Cryptography.DataProtectionScope]::CurrentUser
$e=[Text.Encoding]::UTF8.GetBytes('hexu.desktop.v3')
if($env:HEXU_MODE -eq 'save'){$v=[Security.Cryptography.ProtectedData]::Protect($b,$e,$s)}
else{$v=[Security.Cryptography.ProtectedData]::Unprotect($b,$e,$s)}
[Console]::Write([Convert]::ToBase64String($v))`;
const sessionFile = (dir) => path.join(dir, 'login.dat');
export async function remember(dir, auth) {
  try {
    const { stdout } = await ps(
      dpapi,
      {
        HEXU_MODE: 'save',
        HEXU_PAYLOAD: Buffer.from(
          JSON.stringify({ account: auth.account, server: auth.server, token: auth.token })
        ).toString('base64'),
      },
      { timeout: 15000 }
    );
    if (!stdout) throw new Error();
    atomic(sessionFile(dir), stdout);
  } catch {
    throw new Error('当前系统无法加密保存登录信息。取消勾选「记住登录」即可继续。');
  }
}
export function forget(dir) {
  if (fs.existsSync(sessionFile(dir))) atomic(sessionFile(dir), '');
}
export async function recall(dir) {
  const file = sessionFile(dir);
  if (!fs.existsSync(file)) return null;
  try {
    const saved = fs.readFileSync(file, 'utf8');
    if (!saved || saved.length > 16384) return null;
    const { stdout } = await ps(dpapi, { HEXU_MODE: 'read', HEXU_PAYLOAD: saved }, { timeout: 15000 });
    return JSON.parse(Buffer.from(stdout, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}
