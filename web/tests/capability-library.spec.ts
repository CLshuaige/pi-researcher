import { expect } from '@playwright/test';
import { test } from './research-mode.fixture';

test('library and slash menu show the real additions response, not the full catalogs', async ({
  page,
  request,
  h,
}) => {
  const legacyRequests: string[] = [];
  page.on('request', (r) => {
    if (/\/studioapi\/(tools|skills)$/.test(new URL(r.url()).pathname))
      legacyRequests.push(r.url());
  });
  const response = await request.get(`${h.url}/studioapi/additions`);
  expect(response.ok()).toBe(true);
  const { items } = await response.json();
  const fds = items.find((item: { id: string }) => item.id === 'fds_simulate');
  await page.goto(h.url);
  await page.getByRole('button', { name: 'SciToolWorld' }).click();
  const library = page.getByRole('main', { name: 'SciToolWorld' });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('main', { name: '研究对话' })).toHaveCount(0);
  const card = library.getByRole('button', { name: /火灾仿真/ });
  await expect(card).toBeVisible();
  if (!fds.available) {
    await expect(card).toBeDisabled();
    await expect(card).toContainText(fds.reason);
  }
  await expect(library.getByRole('button', { name: /文献调研|读取文件/ })).toHaveCount(0);
  await library.getByRole('textbox').press('Escape');
  await expect(library).toBeHidden();
  const input = page.getByRole('textbox', { name: '研究消息' });
  await input.fill('/');
  await expect(page.getByRole('option', { name: /火灾仿真/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /文献调研|读取文件/ })).toHaveCount(0);
  expect(legacyRequests).toEqual([]);
});

test('retry loads every additions page for both pickers and preserves the draft without sending', async ({
  page,
  h,
}) => {
  let fail = true;
  const entry = { summary: '测试条目', tags: ['测试'], scope: 'both', available: true };
  await page.route('**/studioapi/additions?*', (route) => {
    if (fail) return route.fulfill({ status: 503, json: { error: 'test' } });
    const pageNumber = Number(new URL(route.request().url()).searchParams.get('page') || 1);
    const item =
      pageNumber === 1
        ? { id: 'test-tool', name: '新增工具', kind: 'tool' }
        : { id: 'test-skill', name: '新增技能', kind: 'skill' };
    return route.fulfill({ json: { pages: 2, page: pageNumber, items: [{ ...entry, ...item }] } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(h.url);
  const input = page.getByRole('textbox', { name: '研究消息' });
  await input.fill('我的选题');
  await page.getByRole('button', { name: '浏览能力卡片' }).click();
  const library = page.getByRole('main', { name: 'SciToolWorld' });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('main', { name: '研究对话' })).toHaveCount(0);
  await expect(library).toHaveCSS('width', '390px');
  await expect(library.getByRole('alert')).toContainText('加载失败');
  fail = false;
  await library.getByRole('button', { name: '重新加载' }).click();
  await library.getByRole('textbox').fill('test-skill');
  await library.getByRole('button', { name: /新增技能/ }).click();
  await expect(input).toHaveValue(/请以「新增技能」为核心完成一个可复现的完整实验.*我的选题/s);
  await expect(input).toBeFocused();
  await input.fill('/test-tool');
  await page.getByRole('option', { name: /新增工具/ }).waitFor();
  await input.press('Tab');
  await expect(input).toHaveValue(/^请以「新增工具」.*\(test-tool\)/s);
  await expect(input).not.toHaveValue(/我的选题/);
  expect(h.calls).toHaveLength(0);
});

test('an empty additions page never falls back to old cards', async ({ page, h }) => {
  await page.route('**/studioapi/additions?*', (r) => r.fulfill({ json: { pages: 1, items: [] } }));
  await page.goto(h.url);
  await page.getByRole('button', { name: '浏览能力卡片' }).click();
  await expect(page.getByText('暂无新增能力。')).toBeVisible();
  await expect(page.getByRole('main', { name: 'SciToolWorld' }).locator('.cap-card')).toHaveCount(
    0,
  );
});

test('SciToolWorld fills the workspace and returns to the same draft and inspector', async ({
  page,
  h,
}) => {
  await page.goto(`${h.url}/c/demo`);
  const input = page.getByRole('textbox', { name: '研究消息' });
  await input.fill('保留这段草稿');
  const inspector = page.getByRole('complementary', { name: '研究信息' });
  await expect(inspector).toBeVisible();
  const nav = page.getByRole('button', { name: 'SciToolWorld' });
  await nav.click();
  const library = page.getByRole('main', { name: 'SciToolWorld' });
  await expect(nav).toHaveAttribute('aria-current', 'page');
  await expect(inspector).toBeHidden();
  await expect(input).toBeHidden();
  const sidebar = page.getByRole('complementary', { name: '研究会话' });
  const width = (await sidebar.boundingBox())!.width;
  const viewport = page.viewportSize()!;
  expect(await library.boundingBox()).toEqual({
    x: width,
    y: 0,
    width: viewport.width - width,
    height: viewport.height,
  });
  await library.getByRole('button', { name: '返回对话' }).click();
  await expect(input).toHaveValue('保留这段草稿');
  await expect(input).toBeFocused();
  await expect(inspector).toBeVisible();
  await nav.click();
  await sidebar.getByRole('button', { name: /交互演示/ }).click();
  await expect(library).toBeHidden();
  await expect(input).toHaveValue('保留这段草稿');
  expect(h.calls).toHaveLength(0);
});
