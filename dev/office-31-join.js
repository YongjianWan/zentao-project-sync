/** 从本地测试模板或空白目录副本生成三个虚构任务。不登录站点，不接受账号密码。 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { assertReady, prepareTemplate, readPlan } from '../scripts/office.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const qa = path.resolve(root, '..', 'film/v3/qa');
const blank = path.join(root, 'templates', '标准项目计划.mpp');
const required = ['pm31', 'chen', 'xu'];
const inside = (folder, candidate) => {
  const rel = path.relative(folder, candidate);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};
export async function createJoinPlan({
  site,
  users = required.map((account) => ({ account, realname: account })),
  source = blank,
  target,
  prepared = false,
}) {
  const url = new URL(site);
  if (
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !['http:', 'https:'].includes(url.protocol)
  )
    throw new Error('仅允许无凭证的本机隔离测试地址。');
  const siteKey = createHash('sha256').update(String(site).trim().replace(/\/+$/, '')).digest('hex');
  const file = fs.realpathSync(source);
  if (!inside(qa, file) && !inside(path.join(root, 'templates'), file))
    throw new Error('来源必须为本仓库模板或测试目录中的无任务样本。');
  if (
    target &&
    (!inside(qa, path.join(fs.realpathSync(path.dirname(target)), path.basename(target))) ||
      path.extname(target).toLowerCase() !== '.mpp' ||
      fs.existsSync(target) ||
      path.basename(target).includes(':'))
  )
    throw new Error('目标必须是 film/v3/qa 下尚不存在的 MPP。');
  await assertReady();
  const base = path.join(qa, 'office31');
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, 'suite-'));
  const input = path.join(dir, 'prepared.mpp');
  if (prepared) fs.copyFileSync(file, input, fs.constants.COPYFILE_EXCL);
  const plan = prepared ? await readPlan(input) : await prepareTemplate(file, input, { siteKey, users });
  if (
    !plan.schema31 ||
    plan.rows.length ||
    !required.every((account) =>
      plan.resources.some((r) => r.managed && r.account === account && r.siteKey === siteKey)
    )
  )
    throw new Error('模板需为空白，且包含测试站点的 pm31、chen、xu 三名原生资源。');
  await assertReady();
  const binary = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = fs.readFileSync(path.join(root, 'dev/office-31-fixture.ps1'), 'utf8').replace(/^\uFEFF/, '');
  execFileSync(
    binary,
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-WindowStyle', 'Hidden', '-Command', script],
    {
      cwd: root,
      windowsHide: true,
      timeout: 180000,
      env: { ...process.env, HS_OFFICE_31: path.basename(dir), HS_OFFICE_JOIN: '1' },
    }
  );
  const result = path.join(dir, 'join.mpp');
  const verified = await readPlan(result);
  const [a, b, c] = verified.rows;
  if (
    verified.rows.length !== 3 ||
    a.owner !== 'chen' ||
    a.work !== 2 ||
    a.durationHours !== 24 ||
    a.finish !== '2027-08-20' ||
    a.baselineFinish !== '2027-08-20 17:00:00' ||
    b.owner !== 'xu' ||
    b.start !== '2027-08-23' ||
    c.owner !== 'pm31' ||
    !c.manual ||
    c.finish !== '2027-08-31'
  )
    throw new Error('Project 生成的测试计划与预定日期、资源或工时不符。');
  fs.writeFileSync(
    path.join(dir, 'join-result.json'),
    JSON.stringify(
      {
        version: verified.version,
        workingDays: verified.projectSummary.workingDays,
        rows: verified.rows.map(
          ({ uid, name, owner, start, finish, work, baselineFinish, predecessors }) => ({
            uid,
            name,
            owner,
            start,
            finish,
            work,
            baselineFinish,
            predecessors,
          })
        ),
      },
      null,
      2
    ),
    { flag: 'wx' }
  );
  if (target) fs.copyFileSync(result, target, fs.constants.COPYFILE_EXCL);
  return { file: target ? path.resolve(target) : result, dir, ...verified };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { file, rows, projectSummary } = await createJoinPlan({
    site: process.argv[2],
    users: process.argv[3] ? JSON.parse(process.argv[3]) : undefined,
  });
  console.log(
    JSON.stringify(
      {
        file,
        rows: rows.map(({ uid, name, owner, start, finish, work }) => ({
          uid,
          name,
          owner,
          start,
          finish,
          work,
        })),
        workingDays: projectSummary.workingDays,
      },
      null,
      2
    )
  );
}
