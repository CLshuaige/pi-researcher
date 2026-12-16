import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  parseTags,
  queryAdditions,
  queryTools,
  readSkillCatalog,
  readToolCatalog,
  validateCatalog,
  type ToolEntry,
} from '../server/tool-catalog.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));

const tool = (id: string, name: string, tags: string[], category = '测试'): ToolEntry => ({
  id,
  name,
  summary: `${name}简介`,
  tags,
  category,
  scope: 'both',
  availability: { kind: 'always' },
});

const fixture: ToolEntry[] = [
  tool('alpha', '火灾仿真', ['仿真', '科学计算']),
  tool('beta', '文献检索', ['文献', '检索']),
  tool('gamma', '网页搜索', ['检索', '网页']),
  tool('delta', '实验执行', ['实验', '仿真']),
  tool('epsilon', '读取文件', ['文件'], '内置'),
];

test('the shipped catalog is valid and covers the FDS tool', async () => {
  const catalog = await readToolCatalog(root);
  assert.ok(catalog.tools.length >= 20);
  const ids = catalog.tools.map((entry) => entry.id);
  assert.ok(ids.includes('fds_simulate'));
  assert.ok(ids.includes('bash'));
  for (const entry of catalog.tools) {
    assert.ok(entry.name.trim(), `${entry.id} 缺少中文名称`);
    assert.ok(entry.summary.trim(), `${entry.id} 缺少简介`);
    assert.ok(entry.tags.length, `${entry.id} 缺少标签`);
  }
});

test('the shipped skill catalog keeps the stock stages and adds our own skills', async () => {
  const catalog = await readSkillCatalog(root);
  const stock = ['research-task', 'research-literature', 'research-hypothesis', 'research-method', 'research-experiment', 'research-report', 'research-review'];
  assert.deepEqual(
    catalog.skills.filter((skill) => skill.added !== true).map((skill) => skill.id),
    stock,
  );
  const added = catalog.skills.filter((skill) => skill.added === true);
  assert.deepEqual(added.map((skill) => skill.id), ['slides']);
  for (const skill of stock.map((id) => catalog.skills.find((item) => item.id === id)!).concat(added)) {
    assert.ok(skill.name.trim(), `${skill.id} 缺少中文名称`);
    assert.ok(skill.tags.length, `${skill.id} 缺少标签`);
  }
  for (const skill of catalog.skills) {
    const expected = skill.added === true ? 'package/common-skills/slides/SKILL.md' : `package/skills/${skill.id}/SKILL.md`;
    assert.ok(skill.availability?.path?.endsWith(expected), `${skill.id} 的实现路径不对`);
  }
});

test('duplicate ids and empty tags are rejected', () => {
  assert.throws(() => validateCatalog({ version: 1, tools: [tool('a', 'A', ['x']), tool('a', 'B', ['y'])] }), /重复/);
  assert.throws(() => validateCatalog({ version: 1, tools: [tool('a', 'A', [])] }), /tags/);
  assert.throws(() => validateCatalog({ version: 1, tools: [] }), /非空数组/);
});

test('name search is fuzzy and case-insensitive', () => {
  assert.deepEqual(queryTools(fixture, { q: '仿真' }).items.map((item) => item.id), ['alpha', 'delta']);
  assert.deepEqual(queryTools(fixture, { q: 'ALPHA' }).items.map((item) => item.id), ['alpha']);
  assert.equal(queryTools(fixture, { q: '不存在的工具' }).total, 0);
});

test('tags filter with AND semantics and accept comma or repeated values', () => {
  const both = queryTools(fixture, { tags: ['仿真', '科学计算'] });
  assert.deepEqual(both.items.map((item) => item.id), ['alpha']);
  assert.deepEqual(queryTools(fixture, { tags: ['仿真', '不存在'] }).total, 0);
  assert.deepEqual(parseTags(['仿真,科学计算', '文献']), ['仿真', '科学计算', '文献']);
  assert.deepEqual(parseTags('仿真, 科学计算'), ['仿真', '科学计算']);
});

test('pagination keeps totals and clamps page size', () => {
  const first = queryTools(fixture, { page: 1, pageSize: 2 });
  assert.equal(first.total, 5);
  assert.equal(first.pages, 3);
  assert.deepEqual(first.items.map((item) => item.id), ['alpha', 'beta']);

  const last = queryTools(fixture, { page: 3, pageSize: 2 });
  assert.deepEqual(last.items.map((item) => item.id), ['epsilon']);

  const oversized = queryTools(fixture, { pageSize: 9999 });
  assert.equal(oversized.pageSize, MAX_PAGE_SIZE);

  const defaults = queryTools(fixture);
  assert.equal(defaults.pageSize, DEFAULT_PAGE_SIZE);
  assert.equal(defaults.page, 1);
});

test('facets follow the text filter and categories are reported', () => {
  const page = queryTools(fixture, { q: '仿真' });
  assert.deepEqual(
    page.tags.map((facet) => `${facet.name}:${facet.count}`).sort(),
    ['仿真:2', '实验:1', '科学计算:1'].sort(),
  );
  const categories = queryTools(fixture).categories;
  assert.ok(categories.some((facet) => facet.name === '内置' && facet.count === 1));
});

test('category filter narrows before text search', () => {
  assert.deepEqual(queryTools(fixture, { category: '内置' }).items.map((item) => item.id), ['epsilon']);
  assert.equal(queryTools(fixture, { category: '内置', q: '仿真' }).total, 0);
});

test('additions only return capabilities flagged added=true', async () => {
  const [tools, skills] = await Promise.all([readToolCatalog(root), readSkillCatalog(root)]);
  const page = queryAdditions({ tools: tools.tools, skills: skills.skills }, { root, pageSize: 100 });
  assert.deepEqual(
    page.items.map((item) => `${item.kind}:${item.id}`),
    [
      'tool:fds_simulate',
      'tool:pdf_text_extract',
      'tool:docx_text_extract',
      'tool:xlsx_to_csv',
      'tool:markdown_to_html',
      'tool:html_to_text',
      'tool:pptx_text_extract',
      'tool:pdf_tables_extract',
      'tool:pdf_render_pages',
      'tool:pdf_merge',
      'tool:pdf_extract_pages',
      'tool:docx_to_html',
      'tool:docx_from_markdown',
      'tool:xlsx_sheets',
      'tool:csv_to_xlsx',
      'tool:pptx_details_extract',
      'tool:pdf_inspect',
      'tool:doc_to_markdown',
      'tool:html_to_pdf',
      'tool:docx_to_pdf',
      'tool:image_ocr',
      'tool:pdf_ocr_text',
      'tool:bio_sequence_stats',
      'tool:bio_motif_search',
      'tool:bio_reverse_complement',
      'tool:bio_translate',
      'tool:bio_protein_molecular_weight',
      'tool:pptx_export',
      'skill:slides',
    ],
  );
  assert.equal(page.total, 29);
  assert.equal(page.items[0].name, '火灾仿真');
  assert.deepEqual(page.kinds, [
    { name: 'tool', count: 28 },
    { name: 'skill', count: 1 },
  ]);
  // The mixed list carries the same fields and the added marker for both kinds.
  const skill = page.items.find((item) => item.kind === 'skill')!;
  assert.equal(skill.id, 'slides');
  assert.equal(skill.name, '演示文稿设计');
  assert.ok(skill.summary.trim().length > 0);
  assert.deepEqual(skill.tags, ['演示', 'PPT', '版式', '叙事']);
  assert.equal(skill.added, true);
  assert.equal(skill.available, true);
  for (const item of page.items) assert.equal(item.added, true);
  assert.deepEqual(page.items.filter((item) => item.kind === 'skill').length, 1);
});

test('additions mix tools and skills, filter by kind, tag and text, and paginate', () => {
  const addedTool = (id: string, name: string, tags: string[]): ToolEntry => ({
    ...tool(id, name, tags),
    added: true,
  });
  const addedSkill: ToolEntry = { ...tool('my-skill', '我的技能', ['技能', '仿真'], '新增'), added: true };
  const catalogs = {
    tools: [...fixture, addedTool('fds', '火灾仿真', ['仿真', '火灾科学'])],
    skills: [tool('research-task', '任务解析', ['研究流程']), addedSkill],
  };
  const all = queryAdditions(catalogs);
  assert.deepEqual(all.items.map((item) => `${item.kind}:${item.id}`), ['tool:fds', 'skill:my-skill']);
  assert.equal(all.total, 2);
  assert.deepEqual(queryAdditions(catalogs, { kind: 'skill' }).items.map((item) => item.id), ['my-skill']);
  assert.deepEqual(queryAdditions(catalogs, { q: '火灾' }).items.map((item) => item.id), ['fds']);
  assert.equal(queryAdditions(catalogs, { tags: ['仿真', '火灾科学'] }).total, 1);
  assert.equal(queryAdditions(catalogs, { tags: ['不存在'] }).total, 0);

  const first = queryAdditions(catalogs, { page: 1, pageSize: 1 });
  assert.equal(first.pages, 2);
  assert.deepEqual(first.items.map((item) => item.id), ['fds']);
  assert.deepEqual(queryAdditions(catalogs, { page: 2, pageSize: 1 }).items.map((item) => item.id), ['my-skill']);
  assert.equal(first.kinds.length, 2);
});

test('the added flag must be a boolean when present', () => {
  assert.throws(
    () => validateCatalog({ version: 1, tools: [{ ...tool('a', 'A', ['x']), added: 'yes' }] }),
    /added/,
  );
  assert.doesNotThrow(() =>
    validateCatalog({ version: 1, tools: [{ ...tool('a', 'A', ['x']), added: true }] }),
  );
});
