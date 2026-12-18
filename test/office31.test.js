import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prepareTemplate, previewPlan, writePlan } from '../scripts/office.js';

// 用不存在的源文件区分参数校验和后续的磁盘访问。测试不启动 Project。
const source = fileURLToPath(new URL('./__missing31__.mpp', import.meta.url));
const target = fileURLToPath(new URL('./__not_created31__.mpp', import.meta.url));
const blank = fileURLToPath(new URL('../templates/标准项目计划.mpp', import.meta.url));
const sample = fileURLToPath(new URL('../templates/示例项目计划.mpp', import.meta.url));
const directory = {
  siteKey: 'a'.repeat(64),
  users: [
    { account: 'person-a', realname: '同名' },
    { account: 'person-b', realname: '同名' },
  ],
};
const edit = (fields) => ({ updates: [{ uid: 1, fields }] });

test('新模板同时保留预计、实际、外部交付和人员字段', () => {
  for (const file of [blank, sample]) {
    const raw = fs.readFileSync(file);
    for (const name of [
      '禅道预计开始',
      '禅道截止',
      '禅道实际开始',
      '禅道实际完成',
      '外部单位',
      '外部估算小时',
      '交付进度',
      '合序人员标识',
    ])
      assert.ok(raw.includes(Buffer.from(name, 'utf16le')), name);
  }
});
test('空白模板准备不允许覆盖、错误站点、空目录、重复账号或不可保存的账号', async () => {
  await assert.rejects(prepareTemplate(blank, blank, directory), /已存在/);
  await assert.rejects(prepareTemplate(blank, sample, directory), /已存在/);
  for (const item of [
    null,
    {},
    { ...directory, siteKey: 'https://invalid' },
    { ...directory, users: [] },
    { ...directory, users: [...directory.users, { account: 'Person-A' }] },
    ...['', ' ', ' a', 'a|b', 'a,b', 'a[b]', 'a;b', 'a\nb', 'closed', 'a'.repeat(181)].map((account) => ({
      ...directory,
      users: [{ account }],
    })),
    { ...directory, users: [{ account: 'person-a', realname: '\u202e样本' }] },
  ])
    await assert.rejects(prepareTemplate(source, target, item), /目录|账号|姓名/);
  await assert.rejects(prepareTemplate(source, target, directory), /找不到/);
  assert.ok(!fs.existsSync(target));
});
test('预演、保存都必须引用本次目录里的准确账号，禁止直写原生资源对象', async () => {
  for (const value of [
    edit({ resourceAccount: 'person-a' }),
    { ...edit({ resourceAccount: 'person-c' }), directory },
    { ...edit({ resourceAccount: 'Person-A' }), directory },
    { ...edit({ resourceAccount: '同名' }), directory },
    { ...edit({ resourceName: '同名' }), directory },
    edit({ nativeResources: [] }),
    edit({ schema31: true }),
    edit({ ownerText: 'person-a' }),
    edit({ releaseSummary: false }),
    edit({ releaseSummary: true, resourceAccount: 'person-a' }),
    edit({ releaseSummary: true, native: { splitConfirmed: true } }),
    { additions: [{ releaseSummary: true }] },
  ]) {
    await assert.rejects(previewPlan(source, value), /账号|写入|释放父项/);
    await assert.rejects(writePlan(source, target, value), /账号|写入|释放父项/);
  }
});
test('外部进度允许未知或零，预计日期镜像接受空字符串和有效日期', async () => {
  for (const entry of [
    { vendorProgress: -1 },
    { vendorProgress: 101 },
    { vendorProgress: Infinity },
    { vendorProgress: '50' },
    { vendorHours: -1 },
    { vendorHours: '24' },
    { vendor: null },
    { planStart: '2026-02-29' },
    { planFinish: '2027-08-23 17:00:00' },
    { planStart: null },
    { planFinish: 42 },
  ])
    await assert.rejects(previewPlan(source, edit(entry)), /进度|工时|日期|文本列/);
  for (const f of [
    { vendor: '单位甲', vendorProgress: null, vendorHours: 24 },
    { vendorProgress: 0 },
    { vendorProgress: 10.5 },
    { vendorProgress: 100 },
    { planStart: '', planFinish: '' },
    { planStart: '2028-02-29', planFinish: '2028-03-03' },
    { resourceAccount: 'person-b' },
    { releaseSummary: true },
  ])
    await assert.rejects(writePlan(source, target, { ...edit(f), directory }), /找不到/);
  assert.ok(!fs.existsSync(target));
});
