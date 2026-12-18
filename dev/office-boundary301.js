/** 对合序空模板做空白行、长备注、只读副本、非整小时和独立排程复测。 */
import { assertReady, previewPlan, readPlan, writePlan } from '../scripts/office.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

if (process.platform !== 'win32' || process.argv.length !== 2)
  throw new Error('仅允许在本机使用空白模板生成隔离数据。');
const root = fileURLToPath(new URL('..', import.meta.url));
const qa = path.resolve(process.env.HEXU_NATIVE_QA || path.join(root, 'dist', 'office-qa'));
fs.mkdirSync(qa, { recursive: true });
const dir = fs.mkdtempSync(path.join(qa, 'boundary301-'));
console.log('隔离边界样本', dir);
process.env.TEMP = dir;
process.env.TMP = dir;
const template = path.join(root, 'templates', '标准项目计划.mpp');
const plan = path.join(dir, 'boundary.mpp');
const readonly = path.join(dir, 'readonly.mpp');
const out = path.join(dir, 'approved.mpp');
const sha = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const t = sha(template);
const blank = await readPlan(template);
assert.deepEqual(blank.rows, []);
fs.copyFileSync(template, plan, fs.constants.COPYFILE_EXCL);
const fixture = [
  "$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'",
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)',
  "if(Get-Process -Name WINPROJ -ErrorAction SilentlyContinue){throw '请先退出其他 Project 窗口。'}",
  '$dir=[IO.Path]::GetFullPath($env:HS_BOUNDARY)',
  "if([IO.Path]::GetFileName($dir) -notmatch '^boundary301-[a-zA-Z0-9_-]{6}$'){throw '测试目录无效'}",
  "$path=Join-Path $dir 'boundary.mpp'",
  '$m=[Type]::Missing;$owned=$false',
  '$app=New-Object -ComObject MSProject.Application',
  'try{',
  " if($app.Visible -or $app.Projects.Count){throw '已检测到其他项目。'}",
  ' $owned=$true;$app.DisplayAlerts=$false;$app.AutomationSecurity=3;$app.ScreenUpdating=$false',
  " if(!$app.FileOpenEx($path,$false,$m,$m,$m,$m,$true,$m,$m,'MSProject.mpp',$m,4)){throw '模板打开失败'}",
  ' $p=$app.ActiveProject;$p.ProjectStart=[datetime]::new(2026,12,15,8,0,0)',
  " $header=$p.Tasks.Add('边界检查');$header.Manual=$false",
  " $a=$p.Tasks.Add('计划 A & notes 🧊');$a.OutlineLevel=2;$a.Manual=$true",
  ' $a.Start=[datetime]::new(2026,12,15,8,0,0);$a.Finish=[datetime]::new(2026,12,16,17,0,0)',
  " $a.Text4='开发';$a.Text5='lin';$a.Number1=6.25;$a.Notes=('交付 & 验收 <记录> ' * 280) + '末行标识'",
  " $b=$p.Tasks.Add('计划 B');$b.OutlineLevel=2;$b.Manual=$true;$b.Predecessors='2'",
  ' $b.Start=[datetime]::new(2026,12,17,8,0,0);$b.Finish=[datetime]::new(2026,12,18,17,0,0)',
  " $b.Text4='测试';$b.Text5='xu';$b.Number1=8.75",
  ' [void]$app.BaselineSave($true,0,0,$false,$false,$false)',
  " [void]$app.SelectRow(3,$false);if(!$app.InsertBlankRow()){throw '插入空行失败'}",
  " if($p.Tasks.Count -ne 4 -or $null -ne $p.Tasks.Item(3)){throw '空白行未生效'}",
  " if($app.ActiveProject.FullName -ne $path -or !$app.FileSave()){throw '保存失败'}",
  ' [void]$app.FileCloseEx(0,$true)',
  '}finally{',
  ' try{if($owned){if($app.Projects.Count -eq 1 -and $app.ActiveProject.FullName -eq $path){[void]$app.FileCloseEx(0,$true)};if(!$app.Visible -and !$app.Projects.Count){[void]$app.Quit(0)}}}',
  ' finally{[void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app)}',
  '}',
].join('\n');
await assertReady();
execFileSync(
  path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ['-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-Command', fixture],
  {
    cwd: root,
    windowsHide: true,
    timeout: 120000,
    encoding: 'utf8',
    env: { ...process.env, HS_BOUNDARY: dir },
  }
);
fs.writeFileSync(readonly, fs.readFileSync(plan), { flag: 'wx', mode: 0o400 });
assert.throws(() => {
  const fd = fs.openSync(readonly, 'r+');
  fs.closeSync(fd);
}, /EPERM|EACCES/);
const initial = sha(readonly);
const read = await readPlan(readonly);
assert.equal(read.rows.length, 3);
const [header, a, b] = read.rows;
assert.ok(
  header.summary && [a, b].every((x) => x.parentUid === header.uid && x.hasBaseline && !x.nativeAssignments)
);
assert.ok(a.notes.length > 3000 && a.notes.endsWith('末行标识'));
assert.deepEqual(b.predecessors, [a.uid]);
assert.deepEqual([a.estimate, b.estimate], [6.25, 8.75]);
const edits = {
  updates: [a, b].map((r) => ({
    uid: r.uid,
    fields: { native: { status: 'wait', consumed: 0, left: r.estimate, realStarted: '', finishedDate: '' } },
  })),
};
const preview = await previewPlan(readonly, edits);
assert.equal(sha(readonly), initial);
const result = await writePlan(readonly, out, edits);
assert.deepEqual(result, preview);
assert.equal(sha(readonly), initial);
assert.equal(sha(template), t);
for (const row of [a, b]) {
  const found = result.rows.find((r) => r.uid === row.uid);
  assert.equal(found.remaining, row.estimate);
  assert.equal(found.notes, row.notes);
  for (const field of [
    'name',
    'owner',
    'predecessors',
    'nativeStart',
    'nativeFinish',
    'hasBaseline',
    'baselineStart',
    'baselineFinish',
    'baselineWork',
    'manual',
    'calendar',
    'nativeAssignments',
  ])
    assert.deepEqual(found[field], row[field]);
}
assert.equal(result.projectSummary.work, 15);
const evidence = {
  ok: true,
  projectVersion: result.version,
  blankRows: blank.rows.length,
  physicalRows: 4,
  nonempty: result.rows.length,
  originalRetained: initial === sha(readonly),
  noteLength: a.notes.length,
  work: result.projectSummary.work,
  assigned: a.nativeAssignments + b.nativeAssignments,
};
fs.writeFileSync(path.join(dir, 'boundary.json'), JSON.stringify(evidence, null, 2), { flag: 'wx' });
console.log(evidence);
