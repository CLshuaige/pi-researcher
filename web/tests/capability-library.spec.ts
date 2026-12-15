import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from '@playwright/test';
import { test } from './research-mode.fixture';

test('selecting expert, skill and connector cards edits the current draft without sending', async ({
  page,
  h,
}) => {
  // The isolated catalog checks plugin installation, but no plugin is executed.
  await mkdir(join(h.root, '.pi/npm/node_modules/pi-web-access'), { recursive: true });
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/(messages|slash)$/.test(r.url())) writes.push(r.url());
  });
  await page.goto(h.url);
  const input = page.getByRole('textbox', { name: '研究消息' });
  await input.fill('我的选题');
  await page.getByRole('button', { name: '专家 · 技能 · 连接器' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /文献调研专家/ }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(/^请以文献调研专家[^\n]+\n我的选题$/);
  const browse = page.getByRole('button', { name: '浏览能力卡片' });
  await browse.click();
  await dialog.getByRole('button', { name: '技能', exact: true }).click();
  await expect(dialog.getByRole('button', { name: /方法设计/ })).toBeVisible();
  await dialog.screenshot({ path: test.info().outputPath('skill-cards.png'), animations: 'disabled' });
  await dialog.getByRole('textbox', { name: '搜索技能' }).fill('research-method');
  await dialog.getByRole('button', { name: /方法设计/ }).click();
  await expect(input).toHaveValue(/^请按「方法设计」技能开展研究：\n请以文献调研专家/s);
  await browse.click();
  await dialog.getByRole('button', { name: '连接器', exact: true }).click();
  await dialog.getByRole('textbox').fill('web_search');
  await dialog.getByRole('button', { name: /网页搜索/ }).click();
  await expect(input).toHaveValue(/^请使用「网页搜索」\(web_search\) 完成：\n.*我的选题$/s);
  await expect(input).toBeFocused();
  expect(writes).toEqual([]);
  expect(h.calls).toHaveLength(0);
});

test('catalog failure can be retried, unavailable tools show a reason, slash menu only shows branch additions', async ({
  page,
  h,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(
    '**/studioapi/skills',
    (r) => r.fulfill({ status: 503, json: { error: 'test' } }),
    { times: 1 },
  );
  await page.route('**/studioapi/tools?*', async (route) => {
    const response = await route.fetch();
    const catalog = await response.json();
    Object.assign(
      catalog.items.find((e: { id: string }) => e.id === 'fds_simulate'),
      { available: false, reason: '测试环境缺少 FDS' },
    );
    await route.fulfill({ response, json: catalog });
  });
  await page.goto(h.url + '/c/demo');
  const input = page.getByRole('textbox', { name: '研究消息' });
  await page.getByRole('button', { name: '浏览能力卡片' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '重新加载' }).click();
  await dialog.getByRole('button', { name: '工具', exact: true }).click();
  await expect(dialog.getByRole('button', { name: /不可用：测试环境缺少 FDS/ })).toBeDisabled();
  await dialog.getByRole('textbox').fill('research_finish');
  await expect(dialog.getByText('没有匹配的卡片，试试其他关键词。')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(input).toBeFocused();
  await input.fill('/');
  await expect(page.getByRole('option', { name: /火灾仿真/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /方法设计/ })).toHaveCount(0);
  await input.fill('/research-method');
  await expect(page.getByRole('listbox', { name: '技能与工具' })).toHaveCount(0);
});
