/** An empty profile is mandatory. This check never sends credentials or uses the customer's site. */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { ROOT } from '../scripts/config.js';
const exe = path.join(ROOT, process.argv.includes('--verify') ? 'dist/verify' : 'dist','desktop/engine/Hexu.Service.exe');
const temp = fs.mkdtempSync(path.join(ROOT, 'dist/empty-user-'));
async function test(mode) {
  const child = spawn(exe, [], {
    cwd: path.dirname(exe), windowsHide: true, stdio: 'pipe',
    env: { ...process.env, ZENTAO_SYNC_DATA: temp }
  });
  const exit = once(child, 'exit');
  const timeout = setTimeout(() => { child.stdin.end(); process.exitCode = 1; }, 12000);
  const lines = createInterface({ input: child.stdout });
  child.stdin.write('{"type":"start"}\n');
  const welcome = await Promise.race([once(lines,'line'), exit.then(() => {throw Error('Service closed before startup');})]);
  const {type, url} = JSON.parse(welcome[0]);
  assert.equal(type,'ready');
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{64}\/$/.test(url));
  const result = await (await fetch(url+'state')).json();
  assert.ok(result.ok && !result.loggedIn && result.capabilities.desktopShell);
  if (mode === 'stop') child.stdin.write('{"type":"stop"}\n');
  if (mode === 'disconnect') child.stdin.end();
  if (mode === 'exit') {
    const res = await fetch(url+'exit',{method:'POST',headers:{Origin:new URL(url).origin,'Content-Type':'application/json'},body:JSON.stringify({session:result.session})});
    assert.equal(res.status,200);
  }
  const [status] = await exit;
  clearTimeout(timeout);
  assert.equal(status,0);
  await assert.rejects(fetch(url+'progress'));
  console.log('PASS',mode,'closed, endpoint no longer listening');
}
for (const mode of ['stop','disconnect','exit']) await test(mode);
