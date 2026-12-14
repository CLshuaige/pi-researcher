import { expect } from '@playwright/test';
import { test } from './research-mode.fixture';

test('switching the composer to chat prevents auto-opening nodes on send and reload', async ({
  page,
  h,
}) => {
  // Use the deterministic demo; no model call or credentials are needed.
  await page.goto(`${h.url}/c/demo`);
  const toggle = page.getByRole('switch', { name: '科研流程' });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  const nodes = page.getByRole('button', { name: '研究节点', exact: true });
  await expect(nodes).toHaveCount(0);
  await page.getByPlaceholder('输入消息', { exact: true }).fill('/researcher resume');
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await expect(
    page.getByText('已收到你的消息。这是普通对话演示，不会运行科研流程。'),
  ).toBeVisible();
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await expect(nodes).toHaveCount(0);
  await expect(page.locator('.app-shell')).toHaveAttribute('data-inspector', 'closed');
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(nodes).toBeVisible();
  expect(h.calls).toHaveLength(0);
});

test('draft mode persists and rejects stale sends before any model turn', async ({
  page,
  request,
  h,
}) => {
  await page.goto(h.url);
  const toggle = page.getByRole('switch', { name: '科研流程' });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  const id = new URL(page.url()).pathname.split('/').at(-1);
  const base = `${h.url}/studioapi/sessions/${id}`;
  const stale = await request.post(`${base}/messages`, {
    data: { text: '过期标签页', researchEnabled: true },
  });
  expect(stale.status()).toBe(409);
  expect((await request.post(`${base}/commands`, { data: { command: 'resume' } })).status()).toBe(
    409,
  );
  expect((await (await request.get(base)).json()).messages).toEqual([]);
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByPlaceholder('输入消息', { exact: true })).toBeVisible();
  await expect(page.locator('.app-shell')).toHaveAttribute('data-inspector', 'closed');
  expect(h.calls).toHaveLength(0);
});
