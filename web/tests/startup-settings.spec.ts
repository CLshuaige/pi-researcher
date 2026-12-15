import { expect } from '@playwright/test';
import { test } from './research-mode.fixture';

for (const response of [
  { contentType: 'text/html', body: '<!doctype html><div id="root"></div>' },
  { contentType: 'application/json', body: '{}' },
]) {
  test(`invalid settings response (${response.contentType}) does not crash startup`, async ({
    page,
    h,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/studioapi/settings/user', (route) =>
      route.fulfill({ status: 200, ...response }),
    );
    const settings = page.waitForResponse('**/studioapi/settings/user');
    const events = page.waitForResponse((res) =>
      /^\/studioapi\/sessions\/[^/]+\/events$/.test(new URL(res.url()).pathname),
    );
    await page.goto(h.url);
    expect((await settings).status()).toBe(200);
    const stream = await events;
    expect(stream.status()).toBe(200);
    expect(stream.headers()['content-type']).toContain('text/event-stream');
    await expect(page.getByRole('switch', { name: '科研流程' })).toBeChecked();
    await expect(page.getByRole('button', { name: '用户菜单' })).toContainText('研究者');
    expect(errors).toEqual([]);
  });
}
