import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  parseTags,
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

test('the shipped skill catalog lists the seven stage skills', async () => {
  const catalog = await readSkillCatalog(root);
  assert.deepEqual(
    catalog.skills.map((skill) => skill.id),
    [
      'research-task',
      'research-literature',
      'research-hypothesis',
      'research-method',
      'research-experiment',
      'research-report',
      'research-review',
    ],
  );
  for (const skill of catalog.skills) {
    assert.ok(skill.name.trim(), `${skill.id} 缺少中文名称`);
    assert.ok(skill.tags.length, `${skill.id} 缺少标签`);
    assert.ok(skill.availability?.path?.endsWith(`package/skills/${skill.id}/SKILL.md`));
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
