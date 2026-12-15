import { expect } from '@playwright/test';
import { test } from './research-mode.fixture';

test('assistant links open only current workspace artifacts and survive reload', async ({
  page,
  request,
  h,
}) => {
  const base = `${h.url}/studioapi/sessions`;
  const { id } = await (await request.post(base, { data: {} })).json();
  const api = `${base}/${id}`;
  await request.post(`${api}/research-mode`, { data: { enabled: false } });
  h.tool('write', { path: 'experiment_report.md', content: '# 研究报告预览' });
  h.tool('write', { path: 'results/关键 结果.csv', content: 'timestamp,result\n0,123' });
  h.tool('write', { path: 'experiment.zip', content: 'fixture archive' });
  h.answer(
    [
      '[报告](experiment_report.md)',
      '[数据](./results/关键%20结果.csv)',
      '[复现包](experiment.zip)',
      '[论文](https://doi.org/10.1000/xyz)',
      '[未知](missing.pdf) [越界](%2e%2e/experiment_report.md) [隐藏](.pi/private.json)',
      '[绝对路径](/experiment_report.md) [脚本](javascript:alert%281%29) [本机](file:///etc/passwd)',
      '`[示例](experiment_report.md)`',
    ].join('\n\n'),
  );
  const send = await request.post(`${api}/messages`, {
    data: { text: '生成交付文件', researchEnabled: false },
  });
  expect(send.ok()).toBeTruthy();
  await page.goto(`${h.url}/c/${id}`);
  const reply = page.locator('.assistant-body').filter({ hasText: '复现包' });
  const link = (name: string) => reply.getByRole('link', { name, exact: true });
  await expect(link('报告')).toBeVisible({ timeout: 15000 });
  await page.reload();
  await expect(link('报告')).toBeVisible();
  await expect(link('论文')).toHaveAttribute('href', 'https://doi.org/10.1000/xyz');
  await expect(reply.getByRole('link')).toHaveCount(4);
  await expect(reply.locator('code')).toContainText('[示例](experiment_report.md)');
  await link('报告').click();
  await expect(page.locator('.preview-body')).toContainText('研究报告预览');
  await link('数据').click();
  await expect(page.locator('.preview-body')).toContainText('0,123');
  const pending = page.waitForEvent('download');
  await link('复现包').click();
  const download = await pending;
  expect(download.suggestedFilename()).toBe('experiment.zip');
  expect(await download.failure()).toBeNull();
});
