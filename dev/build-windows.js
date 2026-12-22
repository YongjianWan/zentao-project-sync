/** Build the desktop client and per-user MSI. Build tools are local; see windows/README.md. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ROOT } from '../scripts/config.js';

if (process.platform !== 'win32') throw new Error('在 64 位 Windows 上构建。');
const tools = path.join(ROOT, 'dist/windows-tools');
const web = path.join(tools, 'webview2');
const wix = path.join(tools, 'wix314');
const build = process.argv.includes('--verify') ? 'dist/verify' : 'dist';
const output = path.join(ROOT, build, 'desktop');
const stage = path.join(ROOT, build, 'installer');
const run = (exe, args) => execFileSync(exe, args, { cwd: ROOT, windowsHide: true, stdio: 'inherit' });
const manifest = new Map();
for (const name of [output, stage]) fs.mkdirSync(name, { recursive: true });
function ship(target, source) {
  const dest = path.join(output, target);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (source) fs.copyFileSync(source, dest);
  if (!fs.statSync(dest).isFile()) throw new Error('Missing component ' + target);
  manifest.set(target, dest);
}
for (const lib of ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll'])
  ship(lib, path.join(web, 'lib/net462', lib));
ship('WebView2Loader.dll', path.join(web, 'runtimes/win-x64/native/WebView2Loader.dll'));
ship('licenses/WebView2-LICENSE.txt', path.join(web, 'LICENSE.txt'));
ship('licenses/WebView2-NOTICE.txt', path.join(web, 'NOTICE.txt'));
ship('licenses/Bun-LICENSE.md', path.join(tools, 'Bun-LICENSE.md'));
for (const name of ['Manrope-OFL.txt','NotoSansSC-OFL.txt','Lucide-LICENSE.txt'])
  ship('licenses/' + name, path.join(ROOT, 'assets', name));
ship('licenses/DProject.txt', path.join(ROOT, 'vendor/dproject/LICENSE'));
ship('licenses/DProject-NOTICE.md', path.join(ROOT, 'vendor/dproject/NOTICE.md'));
ship('合序.exe.config', path.join(ROOT, 'windows/Hexu.exe.config'));
if (!process.argv.includes('--host-only')) run(process.execPath, ['dev/build.js','--desktop-engine']);
ship('engine/Hexu.Service.exe', path.join(ROOT,'dist/hexu/Hexu.Service.exe'));
const csc = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
run(csc, [
  '/nologo','/target:winexe','/platform:x64','/codepage:65001','/optimize+','/win32icon:assets/hexu.ico',
  '/win32manifest:windows/Hexu.manifest', '/r:Microsoft.CSharp.dll','/r:System.Web.Extensions.dll',
  '/r:System.Windows.Forms.dll','/r:System.Drawing.dll',
  '/r:' + path.join(output,'Microsoft.Web.WebView2.Core.dll'),
  '/r:' + path.join(output,'Microsoft.Web.WebView2.WinForms.dll'),
  '/out:' + path.join(output, '合序.exe'),
  ...fs.readdirSync(path.join(ROOT,'windows')).filter(f=>f.endsWith('.cs')).map(f=>path.join(ROOT,'windows',f))
]);
ship('合序.exe');
console.log('Windows x64 desktop compiled');
if (process.argv.includes('--no-msi')) process.exit(0);
const guid = str => createHash('sha256').update('hexu311/'+str).digest('hex').slice(0,32)
  .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/,'$1-$2-4$3-8$4-$5').toUpperCase();
let xml = '<?xml version="1.0" encoding="utf-8"?>\n<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi"><Fragment><ComponentGroup Id="Payload">\n';
for (const [file] of manifest) {
  const dir = file.includes('/') ? file.split('/')[0].toUpperCase() : 'INSTALLDIR';
  const id = 'Id' + guid(file).replaceAll('-','');
  xml += '<Component Id="C' + id + '" Directory="' + dir + '" Guid="' + guid(file) + '" Win64="yes">' +
    '<File Id="F' + id + '" Source="' + path.relative(ROOT, manifest.get(file)) + '" />' +
    '<RegistryValue Root="HKCU" Key="Software\\Hexu\\Desktop\\Files" Name="' + id +
    '" Type="integer" Value="1" KeyPath="yes"/></Component>\n';
}
xml += '</ComponentGroup></Fragment></Wix>';
fs.writeFileSync(path.join(stage,'Payload.wxs'),xml);
run(path.join(wix,'candle.exe'),['-nologo','-arch','x64','-out',stage + path.sep,'windows/Installer.wxs',path.join(stage,'Payload.wxs')]);
const filename = path.join(stage, '合序-3.1.6-测试版-x64.msi');
run(path.join(wix,'light.exe'),['-nologo','-cultures:zh-cn','-ext',path.join(wix,'WixUIExtension.dll'),
  '-out', filename,path.join(stage,'Installer.wixobj'),path.join(stage,'Payload.wixobj')]);
console.log('MSI', filename, fs.statSync(filename).size, createHash('sha256').update(fs.readFileSync(filename)).digest('hex'));
