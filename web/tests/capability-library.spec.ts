import { expect } from '@playwright/test';
import { lastUser, test } from './research-mode.fixture';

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
  await expect(input).toHaveValue('测试条目\n\n我的选题');
  await expect(input).not.toHaveValue(/模拟时长|网格/);
  await expect(input).toBeFocused();
  await input.fill('/test-tool');
  await page.getByRole('option', { name: /新增工具/ }).waitFor();
  await input.press('Tab');
  await expect(input).toHaveValue('测试条目');
  await expect(page.getByRole('group', { name: '底部已选工具' })).toHaveText('新增技能新增工具');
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

test('card and slash prompts contain only the task, never the tool identifier or dispatch instructions', async ({
  page,
  request,
  h,
}) => {
  const catalog = await (
    await request.get(`${h.url}/studioapi/additions?pageSize=100`)
  ).json();
  // Exercise selection even without an FDS runtime. This case never sends a message.
  await page.route('**/studioapi/additions?*', (route) =>
    route.fulfill({
      json: {
        ...catalog,
        items: catalog.items.map((item: object) => ({ ...item, available: true })),
      },
    }),
  );
  const cases = [
    ['fds_simulate', '火灾仿真', '20×20×20'],
    ['pdf_text_extract', 'PDF 文本提取', 'OCR'],
    ['docx_text_extract', 'Word 文本提取', '段落'],
    ['xlsx_to_csv', 'Excel 转 CSV', '工作表'],
    ['markdown_to_html', 'Markdown 转 HTML', '代码块'],
    ['html_to_text', 'HTML 正文提取', '脚本'],
  ];
  await page.goto(h.url);
  const input = page.getByRole('textbox', { name: '研究消息' });
  for (const [id, name, detail] of cases) {
    await input.fill('');
    await page.getByRole('button', { name: 'SciToolWorld' }).click();
    await page
      .getByRole('main', { name: 'SciToolWorld' })
      .getByRole('button', { name: new RegExp(name) })
      .click();
    await expect(input).toBeFocused();
    const inline = page.getByRole('button', { name: `移除正文开头标签：${name}` });
    const bottom = page.getByRole('button', { name: `移除底部标签：${name}` });
    await expect(inline).toBeVisible();
    await expect(bottom).toBeVisible();
    for (const label of await page.locator('.composer-capability > span').all()) {
      expect(await label.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
    const prompt = await input.inputValue();
    expect(prompt).toContain(detail);
    expect(prompt).not.toContain(name);
    expect(prompt).not.toContain(id);
    expect(prompt).not.toMatch(/工具|调用|bash|请使用技能/);
    if (id !== 'fds_simulate') expect(prompt).not.toMatch(/火灾|模拟时长|网格|完整实验/);
    const layout = await input.evaluate((field) => ({
      indent: parseFloat(getComputedStyle(field).textIndent),
      hiddenText: field.scrollHeight - field.clientHeight,
      scroll: field.parentElement!.scrollTop,
    }));
    expect(layout.indent).toBeGreaterThan(
      (await page.locator('.inline-capabilities').boundingBox())!.width,
    );
    expect(layout.hiddenText).toBeLessThanOrEqual(1);
    expect(layout.scroll).toBe(0);
    await bottom.click();
    await expect(input).toHaveValue(prompt);
    await input.fill(`/${id}`);
    await page.getByRole('option', { name: new RegExp(name) }).click();
    await expect(input).toHaveValue(prompt);
    if (id === 'fds_simulate') {
      await page.keyboard.insertText('\n补充：请保留这段草稿。');
      await expect(input).toHaveValue(/补充：请保留这段草稿。$/);
      const remaining = await input.evaluate((field) => {
        const editor = field.parentElement!;
        return editor.scrollHeight - editor.clientHeight - editor.scrollTop;
      });
      expect(remaining).toBeLessThanOrEqual(1);
    }
    const before = await input.inputValue();
    await inline.click();
    await expect(input).toHaveValue(before);
  }
  expect(h.calls).toHaveLength(0);
});

test('long tool names wrap in both rows and leave the first line of text clear on resize', async ({
  page,
  h,
}) => {
  const name = '火灾仿真' + 'LongToolName'.repeat(4);
  const item = {
    id: 'long-tool',
    name,
    kind: 'tool',
    summary: '测试正文',
    available: true,
    scope: 'both',
    tags: [],
  };
  await page.route('**/studioapi/additions?*', (route) =>
    route.fulfill({ json: { pages: 1, items: [item] } }),
  );
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(h.url);
  const input = page.getByRole('textbox', { name: '研究消息' });
  await input.fill('/long-tool');
  await expect(page.getByRole('option', { name: /火灾仿真/ })).toBeVisible();
  await input.press('Tab');
  await expect(input).toHaveValue('测试正文');
  await expect(input).toHaveCSS('text-indent', '0px');
  for (const side of ['正文开头', '底部']) {
    const group = page.getByRole('group', { name: `${side}已选工具` });
    const label = group.locator('.composer-capability > span');
    await expect(label).toHaveText(name);
    const layout = await label.evaluate((el) => ({
      lines: el.clientHeight / parseFloat(getComputedStyle(el).lineHeight),
      overflow: el.scrollWidth - el.clientWidth,
      chipHeight: el.parentElement!.clientHeight,
      height: el.clientHeight,
    }));
    expect(layout.lines).toBeGreaterThan(1);
    expect(layout.overflow).toBeLessThanOrEqual(1);
    expect(layout.chipHeight).toBeGreaterThanOrEqual(layout.height);
    const box = (await group.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(360);
    if (side === '正文开头')
      expect(box.y + box.height).toBeLessThanOrEqual((await input.boundingBox())!.y);
  }
  await page.setViewportSize({ width: 1536, height: 900 });
  await expect(input).not.toHaveCSS('text-indent', '0px');
});

test('batch selection: label clicks are inert, hover reveals only its own cross and removal keeps all text', async ({
  page,
  h,
}) => {
  await page.goto(h.url);
  const input = page.getByRole('textbox', { name: '研究消息' });
  await input.fill('我的文件在附件里。');
  await page.getByRole('button', { name: '浏览能力卡片' }).click();
  const library = page.getByRole('main', { name: 'SciToolWorld' });
  await library.getByRole('button', { name: '多选' }).click();
  await library.getByRole('button', { name: /PDF 文本提取/ }).click();
  const excel = library.getByRole('button', { name: /Excel 转 CSV/ });
  await excel.click();
  await expect(excel).toHaveAttribute('aria-pressed', 'true');
  await excel.click();
  await expect(excel).toHaveAttribute('aria-pressed', 'false');
  await excel.click();
  await library.getByRole('button', { name: '添加到对话（2）' }).click();
  const draft = await input.inputValue();
  expect(draft).toMatch(/OCR.*工作表.*我的文件在附件里。$/s);
  for (const side of ['正文开头', '底部']) {
    const group = page.getByRole('group', { name: `${side}已选工具` });
    await expect(group).toHaveText('PDF 文本提取Excel 转 CSV');
    const label = group.getByText('PDF 文本提取', { exact: true });
    const cross = group.getByRole('button', { name: /PDF/ }).locator('.capability-cross');
    await input.hover();
    await expect(cross).toHaveCSS('opacity', '0');
    await label.hover();
    await expect(cross).toHaveCSS('opacity', '1');
    await expect(
      group.getByRole('button', { name: /Excel/ }).locator('.capability-cross'),
    ).toHaveCSS('opacity', '0');
    await label.click();
    await expect(library).toHaveCount(0);
    await expect(input).toHaveValue(draft);
    await expect(group.getByRole('button')).toHaveCount(2);
  }
  await input.fill(draft.replace('200 行', '30 行') + '\n我的备注');
  const edited = await input.inputValue();
  await page.reload();
  await expect(page.locator('.composer-capability')).toHaveCount(4);
  await page.getByRole('button', { name: '移除底部标签：PDF 文本提取' }).click();
  await expect(input).toHaveValue(edited);
  await expect(page.locator('.composer-capability')).toHaveCount(2);
  await expect(page.getByRole('group', { name: '底部已选工具' })).toHaveText('Excel 转 CSV');
  await page.getByRole('button', { name: '移除正文开头标签：Excel 转 CSV' }).click();
  await expect(input).toHaveValue(edited);
  await expect(page.locator('.composer-capability')).toHaveCount(0);
  await page.reload();
  await expect(input).toHaveValue(edited);
  expect(h.calls).toHaveLength(0);
});

test('narrow composer adds from the picker or a fresh slash line without duplicating tags or prompts', async ({
  page,
  h,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(h.url);
  const input = page.getByRole('textbox', { name: '研究消息' });
  const add = async (name: string) => {
    await page.getByRole('button', { name: '浏览能力卡片' }).click();
    await page
      .getByRole('main', { name: 'SciToolWorld' })
      .getByRole('button', { name: new RegExp(name) })
      .click();
  };
  await add('PDF 文本提取');
  const first = await input.inputValue();
  await add('PDF 文本提取');
  await expect(input).toHaveValue(first);
  await add('Excel 转 CSV');
  const two = await input.inputValue();
  await input.fill(`${two}\n/markdown_to_html`);
  await page.getByRole('option', { name: /Markdown/ }).click();
  const three = await input.inputValue();
  expect(three.startsWith(two)).toBeTruthy();
  expect(three).toContain('代码块');
  await expect(page.locator('.composer-capability')).toHaveCount(6);
  await expect(input).toHaveCSS('text-indent', '0px');
  for (const chip of await page.locator('.composer-capability').all()) {
    const bounds = (await chip.boundingBox())!;
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  }
  const send = (await page.getByRole('button', { name: '发送消息' }).boundingBox())!;
  expect(send.x + send.width).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: '移除底部标签：Excel 转 CSV' }).click();
  await add('Excel 转 CSV');
  await expect(input).toHaveValue(three);
  await expect(page.locator('.composer-capability')).toHaveCount(6);
  expect(h.calls).toHaveLength(0);
});

test('send keeps user text intact, signals selected tools and excludes removed ones only for this message', async ({
  page,
  h,
}) => {
  await page.goto(h.url);
  const toggle = page.getByRole('switch', { name: '科研流程' });
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  const input = page.getByRole('textbox', { name: '研究消息' });
  for (const id of ['pdf_text_extract', 'xlsx_to_csv', 'html_to_text']) {
    await input.fill(`${await input.inputValue()}\n/${id}`);
    await page.getByRole('option').click();
  }
  const text = await input.inputValue();
  await page.getByRole('button', { name: '移除底部标签：HTML 正文提取' }).click();
  await expect(input).toHaveValue(text);
  await page.reload();
  await expect(page.locator('.composer-capability')).toHaveCount(4);
  const send = page.getByRole('button', { name: '发送消息' });
  const request = page.waitForRequest(
    (r) => r.method() === 'POST' && r.url().endsWith('/messages'),
  );
  await send.click();
  expect((await request).postDataJSON()).toMatchObject({
    text,
    capabilities: {
      selected: ['tool:pdf_text_extract', 'tool:xlsx_to_csv'],
      removed: ['tool:html_to_text'],
    },
  });
  await expect(page.getByLabel('智能体回答').last()).toContainText('本地回执');
  expect(lastUser(h.calls[0])).toBe(text);
  const tools = h.calls[0].tools!.map((t) => t.function) as { name: string; description: string }[];
  expect(tools.map((t) => t.name)).not.toContain('html_to_text');
  expect(
    tools
      .filter((t) => t.description.includes('本次请求选中'))
      .map((t) => t.name)
      .sort(),
  ).toEqual(['pdf_text_extract', 'xlsx_to_csv']);
  await expect(page.locator('.composer-capability')).toHaveCount(0);
  await expect(input).toHaveValue('');
  const messages = page.getByRole('article', { name: '你的消息' });
  const tags = messages.first().getByRole('group', { name: '本条消息已选工具' });
  await expect(tags.locator('.message-capability')).toHaveText(['PDF 文本提取', 'Excel 转 CSV']);
  await expect(tags.locator('button, a')).toHaveCount(0);
  await expect(messages.first().locator('.user-text')).not.toContainText('PDF 文本提取');
  await tags.getByText('PDF 文本提取').click();
  await expect(page.getByRole('main', { name: '研究对话' })).toBeVisible();
  await page.reload();
  await expect(tags.locator('.message-capability')).toHaveText(['PDF 文本提取', 'Excel 转 CSV']);
  await input.fill('下一轮普通请求');
  await send.click();
  await expect(page.getByLabel('智能体回答').last()).toContainText('本地回执 2');
  expect(h.calls[1].tools?.some((t) => t.function.name === 'html_to_text')).toBeTruthy();
  expect(JSON.stringify(h.calls[1].tools)).not.toContain('本次请求选中');
  await expect(messages).toHaveCount(2);
  await expect(messages.last().locator('.message-capability')).toHaveCount(0);
  await expect(tags.locator('.message-capability')).toHaveCount(2);
});

test('actual calls use the catalog name without inventing a user selection', async ({
  page,
  h,
}) => {
  await page.goto(h.url);
  const toggle = page.getByRole('switch', { name: '科研流程' });
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  h.tool('html_to_text', { html: '<p>hello</p>' });
  await page.getByRole('textbox', { name: '研究消息' }).fill('从 HTML 提取文字');
  await page.getByRole('button', { name: '发送消息' }).click();
  const step = page.getByRole('region', { name: 'HTML 正文提取', exact: true });
  await expect(step.getByRole('img', { name: '已完成' })).toBeVisible();
  await expect(page.getByRole('group', { name: '本条消息已选工具' })).toHaveCount(0);
});

test('the server rejects non-catalog keys and blocks calls to the last removed tool', async ({
  request,
  h,
}) => {
  const session = await (await request.post(`${h.url}/studioapi/sessions`)).json();
  const api = `${h.url}/studioapi/sessions/${session.id}`;
  await request.post(`${api}/research-mode`, { data: { enabled: false } });
  for (const selected of [['tool:bash'], ['missing'], ['tool:html_to_text']]) {
    const r = await request.post(`${api}/messages`, {
      data: { text: 'test', capabilities: { selected, removed: ['tool:html_to_text'] } },
    });
    expect(r.status()).toBe(400);
  }
  expect(h.calls).toHaveLength(0);
  h.tool('html_to_text', { html: '<p>content</p>' });
  const r = await request.post(`${api}/messages`, {
    data: { text: '只做文字说明', capabilities: { selected: [], removed: ['tool:html_to_text'] } },
  });
  expect(r.status()).toBe(202);
  await expect.poll(() => h.calls.length).toBe(2);
  expect(h.calls[0].tools?.some((t) => t.function.name === 'html_to_text')).toBe(false);
  expect(JSON.stringify(h.calls[1].messages)).toContain('用户已从本条消息移除此工具');
});

test('research mode applies the same selection without adding it to the research request', async ({
  request,
  h,
}) => {
  const session = await (await request.post(`${h.url}/studioapi/sessions`)).json();
  const api = `${h.url}/studioapi/sessions/${session.id}`;
  const text = '整理附件，保留原文。';
  h.hold();
  const sent = await request.post(`${api}/messages`, {
    data: {
      text,
      researchEnabled: true,
      capabilities: { selected: ['tool:pdf_text_extract'], removed: ['tool:html_to_text'] },
    },
  });
  expect(sent.status()).toBe(202);
  await expect.poll(() => h.calls.some((call) => call.stream)).toBeTruthy();
  const call = h.calls.find((item) => item.stream)!;
  expect(JSON.parse(lastUser(call)).pendingInstructions).toEqual([{ text }]);
  expect(call.tools?.some((tool) => tool.function.name === 'research_checklist')).toBeTruthy();
  expect(call.tools?.some((tool) => tool.function.name === 'html_to_text')).toBe(false);
  expect(
    JSON.stringify(call.tools?.find((tool) => tool.function.name === 'pdf_text_extract')),
  ).toContain('本次请求选中');
  await request.post(`${api}/stop`);
});

test('a single-tag draft from the previous version loses only its generated tool prefix', async ({
  page,
  h,
}) => {
  await page.goto(h.url);
  const input = page.getByRole('textbox', { name: '研究消息' });
  await expect(input).toBeVisible();
  const id = new URL(page.url()).pathname.split('/').at(-1);
  const text = '提取我提供的 PDF 中可复制的文字。\n保留我手写的 pdf_text_extract 备注。';
  await page.evaluate(
    ({ id, text }) => {
      localStorage.setItem(
        `gewu-draft-${id}`,
        JSON.stringify({
          text: `请使用工具「PDF 文本提取」(pdf_text_extract)${text}`,
          files: [],
          capabilityKey: 'tool:pdf_text_extract',
        }),
      );
    },
    { id, text },
  );
  await page.reload();
  await expect(input).toHaveValue(`请${text}`);
  await page.getByRole('button', { name: '移除正文开头标签：PDF 文本提取' }).click();
  await expect(input).toHaveValue(`请${text}`);
});

test('SciToolWorld groups once by primary discipline and counts each filter against the other row', async ({
  page,
  h,
}) => {
  await page.goto(h.url);
  await page.getByRole('button', { name: 'SciToolWorld' }).click();
  const library = page.getByRole('main', { name: 'SciToolWorld' });
  const cards = library.locator('.cap-card');
  const directions = library.getByRole('group', { name: '科研方向' });
  const types = library.getByRole('group', { name: '工具类型' });
  const reset = library.getByRole('button', { name: '重置筛选' });
  await expect(library.getByRole('heading', { name: '探索科研工具' })).toBeVisible();
  await expect(cards).toHaveCount(38);
  await expect(library.getByRole('region')).toHaveCount(4);
  await expect(library.getByRole('region').first()).toHaveAccessibleName('办公');
  await expect(library.getByRole('region', { name: '办公' }).locator('.cap-card')).toHaveCount(23);
  await expect(directions.getByRole('button')).toHaveText([
    '全部 38 个',
    '办公 23 个',
    '安全科学与工程 1 个',
    '动力工程及工程热物理 1 个',
    '力学 9 个',
    '生物学 5 个',
  ]);
  await expect(types.getByRole('button')).toHaveCount(11);
  await expect(types.getByRole('button').first()).toHaveText('全部 38 个');
  await expect(types.getByRole('button').nth(1)).toHaveText('文档 24 个');
  await expect(types.getByRole('button', { name: /文本提取|格式转换|文档生成/ })).toHaveCount(0);
  await expect(types.getByRole('button', { name: /0 个$/ })).toHaveCount(2);
  await expect(types.locator('button:disabled')).toHaveCount(2);
  await expect(types.getByRole('button', { name: '机器学习 0 个' })).toBeDisabled();
  const fds = cards.filter({ hasText: '火灾仿真' });
  await expect(fds).toHaveCount(1);
  await expect(fds.locator('.cap-tags span')).toHaveText([
    '仿真',
    'FDS',
    'CFD',
    '火灾动力学',
    '烟气输运',
    '热传递',
  ]);
  await directions.getByRole('button', { name: '办公 23 个' }).click();
  await expect(cards).toHaveCount(23);
  await expect(types.getByRole('button', { name: '仿真 0 个' })).toBeDisabled();
  await types.getByRole('button', { name: '文档 23 个' }).click();
  await expect(cards).toHaveCount(23);
  await expect(cards.locator('.cap-type')).toHaveText(Array(23).fill('文档'));
  await expect(cards.locator('strong').first()).toHaveText('PPT设计');
  await expect(directions.getByRole('button', { name: '办公 23 个' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await library.getByRole('textbox').fill('格式转换');
  await expect(cards.locator('strong')).toHaveText([
    'Excel 转 CSV',
    'Markdown 转 HTML',
    'PDF 页面渲染',
    '合并 PDF',
    '提取 PDF 页码',
    'Word 转 HTML',
    'CSV 转 Excel',
    '文档转 Markdown',
    'HTML 转 PDF',
    'Word 转 PDF',
  ]);
  await reset.click();
  for (const name of ['安全科学与工程', '动力工程及工程热物理']) {
    await directions.getByRole('button', { name: `${name} 1 个` }).click();
    await expect(cards).toHaveCount(1);
    await expect(library.getByRole('region', { name }).locator('.cap-card strong')).toHaveText(
      '火灾仿真',
    );
  }
  await directions.getByRole('button', { name: '全部 38 个' }).click();
  await types.getByRole('button', { name: '仿真 4 个' }).click();
  await expect(cards).toHaveCount(4);
  await expect(directions.getByRole('button', { name: '办公 0 个' })).toBeDisabled();
  await expect(fds).toBeVisible();
  await reset.click();
  const search = library.getByRole('textbox');
  for (const term of ['cfD', '计算流体力学', '0807', '消防工程', '工学 热传递']) {
    await search.fill(term);
    await expect(cards).toHaveCount(1);
    await expect(fds).toBeVisible();
    await expect(types.getByRole('button', { name: '仿真 1 个' })).toBeEnabled();
  }
  await types.getByRole('button', { name: '仿真 1 个' }).click();
  await search.fill('PDF');
  await expect(cards).toHaveCount(0);
  await expect(library.getByRole('status')).toContainText('没有匹配的工具');
  await expect(types.getByRole('button', { name: '文档 10 个' })).toBeEnabled();
  await reset.click();
  await expect(search).toHaveValue('');
  await expect(cards).toHaveCount(38);
  await expect(reset).toBeDisabled();
  expect(h.calls).toHaveLength(0);
});

test('mobile multi-select keeps click order across discipline, type, search and reset', async ({
  page,
  request,
  h,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const catalog = await (
    await request.get(`${h.url}/studioapi/additions?pageSize=100`)
  ).json();
  // Make the selection path testable on workstations without an FDS installation.
  await page.route('**/studioapi/additions?*', (route) =>
    route.fulfill({
      json: {
        ...catalog,
        items: catalog.items.map((item: object) => ({ ...item, available: true })),
      },
    }),
  );
  await page.goto(h.url);
  const input = page.getByRole('textbox', { name: '研究消息' });
  await input.fill('保留我的草稿。');
  await page.getByRole('button', { name: '浏览能力卡片' }).click();
  const library = page.getByRole('main', { name: 'SciToolWorld' });
  const directions = library.getByRole('group', { name: '科研方向' });
  await library.getByRole('button', { name: '多选' }).click();
  await directions.getByRole('button', { name: /办公/ }).click();
  await library.getByRole('button', { name: /文档 23 个/ }).click();
  const pdf = library.getByRole('button', { name: /PDF 文本提取/ });
  await pdf.click();
  await library.getByRole('button', { name: '重置筛选' }).click();
  await directions.getByRole('button', { name: /动力工程及工程热物理/ }).click();
  await library.getByRole('textbox').fill('计算流体力学');
  const fds = library.getByRole('button', { name: /火灾仿真/ });
  await fds.click();
  await library.getByRole('button', { name: '重置筛选' }).click();
  await expect(pdf).toHaveAttribute('aria-pressed', 'true');
  await expect(fds).toHaveAttribute('aria-pressed', 'true');
  const add = library.getByRole('button', { name: '添加到对话（2）' });
  await expect(add).toBeVisible();
  const overflow = await library
    .locator('.library-content, .cap-nav, .cap-toolbar, .cap-card')
    .evaluateAll((nodes) =>
      nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.className),
    );
  expect(overflow).toEqual([]);
  await add.click();
  await expect(input).toHaveValue(/PDF.*火灾模拟实验.*保留我的草稿。$/s);
  await expect(page.getByRole('group', { name: '底部已选工具' })).toHaveText(
    'PDF 文本提取火灾仿真',
  );
  await page.reload();
  await expect(page.getByRole('group', { name: '正文开头已选工具' })).toHaveText(
    'PDF 文本提取火灾仿真',
  );
  await expect(input).toHaveValue(/PDF.*火灾模拟实验.*保留我的草稿。$/s);
  expect(h.calls).toHaveLength(0);
});
