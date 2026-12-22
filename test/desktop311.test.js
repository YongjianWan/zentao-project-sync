import {test} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {hostedDesktop} from '../scripts/windows-host.js';
import {templateProgress} from '../scripts/office.js';
import {startStudio} from '../scripts/studio.js';
import {ROOT} from '../scripts/config.js';

test('仅接收隔离 Office 窗口反馈的有效、单调人数，分行输出不泄露其他字段', () => {
  const items = [];
  const parse = templateProgress(1147, item => items.push(item));
  parse('Windows error\r\nHEXU_PRO');
  parse('GRESS write 25\r\nHEXU_PROGRESS write 10\r\nHEXU_PROGRESS write 2000\n');
  parse('HEXU_PROGRESS write 300 测试姓名\nHEXU_PROGRESS write 1147\r\nHEXU_PROGRESS save 0\n');
  parse('HEXU_PROGRESS read 25\nHEXU_PROGRESS write 800\nHEXU_PROGRESS read 1147\nHEXU_PROGRESS check 0\n');
  assert.deepEqual(items.map(t=>t.done),[25,1147,undefined,25,1147,undefined]);
  assert.ok(items.filter(t=>t.total).every(t=>t.total===1147));
  assert.doesNotMatch(JSON.stringify(items), /测试姓名|Windows error/);
});
test('Windows 宿主在取消、无效类型、目录越权和重复路径时不接受输入', async () => {
  const requests = [];
  let response = null;
  const native = hostedDesktop(async type => { requests.push(type); return response; });
  assert.equal(await native.savePlan(),null);
  assert.equal(await native.choose('file'),null);
  assert.equal(await native.choose('handoff'),null);
  await assert.rejects(native.choose('other'));
  assert.deepEqual(requests,['savePlan','file','handoff']);
  for (const unsafe of ['other.mpp','//share/file.mpp',path.join(ROOT,'templates/标准项目计划.mpp'),path.join(ROOT,'config.example.json')]) {
    response=unsafe;
    await assert.rejects(native.savePlan());
    await assert.rejects(native.choose('file'));
  }
});
test('Windows 宿主只接受有效文件和已确认的打开结果，目标以完整路径传递', async (t) => {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'hexu-test-desktop-'));
  const file=path.join(temp,'测试 文件.mpp');
  t.after(()=>{if(fs.existsSync(file))fs.unlinkSync(file);fs.rmdirSync(temp);});
  let front=false;
  const native = hostedDesktop(async(type,props)=>{
    if(type==='open'){assert.equal(props.file,file);return front;}
    return file;
  });
  assert.equal(await native.savePlan(),file);
  await assert.rejects(native.open(file));
  fs.copyFileSync(path.join(ROOT,'templates/标准项目计划.mpp'),file);
  assert.equal(await native.choose('file'),file);
  await assert.rejects(native.open(file),/未确认/);
  front=true;
  await native.open(file);
});
test('托盘服务空闲不自动关闭，显式退出后端口释放，演示与登录隔离',async(t)=>{
  const native=hostedDesktop(async()=>assert.fail('不应请求原生操作'));
  const studio=await startStudio({native,ttl:25,demoOnly:true,rememberLogin:false});
  t.after(()=>studio.stop());
  await new Promise(r=>setTimeout(r,150));
  const state=await (await fetch(studio.url+'state')).json();
  assert.ok(state.demo && state.capabilities.desktopShell);
  await studio.closeWhenIdle();
  await assert.rejects(fetch(studio.url+'state'));
});
