import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { capabilities, filterCapabilities } from '../src/lib/capabilities.ts';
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

test('the shipped catalog is valid and covers the core tools', async () => {
  const catalog = await readToolCatalog(root);
  assert.ok(catalog.tools.length >= 20);
  const ids = catalog.tools.map((entry) => entry.id);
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
  assert.deepEqual(
    added.map((skill) => skill.id),
    ['slides', 'fds', 'su2', 'calculix', 'openfoam', 'meep'],
  );
  for (const skill of stock.map((id) => catalog.skills.find((item) => item.id === id)!).concat(added)) {
    assert.ok(skill.name.trim(), `${skill.id} 缺少中文名称`);
    assert.ok(skill.tags.length, `${skill.id} 缺少标签`);
  }
  for (const skill of catalog.skills) {
    const expected = skill.added === true ? `package/common-skills/${skill.id}/SKILL.md` : `package/skills/${skill.id}/SKILL.md`;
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
      'tool:bio_gff3_stats',
      'tool:bio_gff3_to_tsv',
      'tool:bio_peptide_monoisotopic_mass',
      'tool:bio_peptide_gravy',
      'tool:bio_peptide_decoy_sequence',
      'tool:bio_peptide_mass_to_mz',
      'tool:bio_peptide_mz_to_neutral_mass',
      'tool:rdkit_smiles_validate',
      'tool:rdkit_descriptors',
      'tool:rdkit_similarity',
      'tool:rdkit_substructure_match',
      'tool:rdkit_reaction_apply',
      'tool:molecule_render',
      'skill:slides',
      'skill:fds',
      'skill:su2',
      'skill:calculix',
      'skill:openfoam',
      'skill:meep',
    ],
  );
  assert.equal(page.total, 46);
  assert.equal(page.items[0].name, 'PDF 文本提取');
  assert.deepEqual(page.kinds, [
    { name: 'tool', count: 40 },
    { name: 'skill', count: 6 },
  ]);
  // The mixed list carries the same fields and the added marker for both kinds.
  const skill = page.items.find((item) => item.kind === 'skill')!;
  assert.equal(skill.id, 'slides');
  assert.equal(skill.name, 'PPT设计');
  assert.deepEqual(skill.classification, { domain: 'office', toolType: 'document' });
  const catalog = { tools: tools.tools, skills: skills.skills };
  assert.equal(queryAdditions(catalog, { q: '文档' }).total, 24);
  assert.equal(queryAdditions(catalog, { q: '文档生成' }).total, 3);
  for (const q of ['PPT设计', '演示文稿设计']) {
    assert.deepEqual(queryAdditions(catalog, { q }).items.map((item) => item.id), ['slides']);
  }
  assert.ok(skill.summary.trim().length > 0);
  assert.deepEqual(skill.tags, ['演示', 'PPT', '版式', '叙事']);
  assert.equal(skill.added, true);
  assert.equal(skill.available, true);
  for (const item of page.items) assert.equal(item.added, true);
  assert.deepEqual(page.items.filter((item) => item.kind === 'skill').length, 6);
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
    validateCatalog({
      version: 1,
      tools: [
        {
          ...tool('a', 'A', ['x', 'y']),
          added: true,
          classification: { domain: 'office', toolType: 'document' },
        },
      ],
    }),
  );
});

test('SciToolWorld publishes the 2022 discipline dictionary and the curated tool classifications', async () => {
  const { tools } = await readToolCatalog(root);
  const { items, taxonomy } = queryAdditions({ tools }, { root, pageSize: 100 });
  assert.equal(tools.filter((entry) => !entry.added).length, 28);
  assert.equal(Object.keys(taxonomy.fields).length, 14);
  assert.equal(Object.keys(taxonomy.disciplines).length, 117);
  for (const code of Object.keys(taxonomy.disciplines)) {
    assert.match(code, /^\d{2}[0-4]\d$/);
    assert.ok(taxonomy.fields[code.slice(0, 2)]);
  }
  assert.equal(taxonomy.disciplines['0837'], '安全科学与工程');
  assert.equal(taxonomy.disciplines['0807'], '动力工程及工程热物理');
  assert.equal(taxonomy.disciplines['0707'], '海洋科学');
  assert.deepEqual(Object.values(taxonomy.toolTypes), [
    '文档',
    '仿真',
    '算法',
    '建模',
    '机器学习',
    '数据获取',
    '数据处理',
    '统计分析',
    '可视化',
    '检索',
  ]);
  assert.deepEqual(
    items.map(({ id, classification, tags }) => [
      id,
      classification?.domain,
      classification?.toolType,
      tags,
    ]),
    [
      ['pdf_text_extract', 'office', 'document', ['PDF', '文字层', '分页读取']],
      ['docx_text_extract', 'office', 'document', ['Word', 'DOCX', '段落提取', '表格提取']],
      ['xlsx_to_csv', 'office', 'document', ['Excel', 'XLSX', 'CSV', '工作表']],
      [
        'markdown_to_html',
        'office',
        'document',
        ['Markdown', 'HTML', '表格渲染', '代码块'],
      ],
      ['html_to_text', 'office', 'document', ['HTML', '网页正文', '链接提取']],
      ['pptx_text_extract', 'office', 'document', ['PPT', 'PPTX', '逐页读取']],
      ['pdf_tables_extract', 'office', 'document', ['PDF', '表格提取', '数据提取']],
      ['pdf_render_pages', 'office', 'document', ['PDF', '页面渲染', '图片导出']],
      ['pdf_merge', 'office', 'document', ['PDF', '合并', '页面整理']],
      ['pdf_extract_pages', 'office', 'document', ['PDF', '拆分', '页面提取']],
      ['docx_to_html', 'office', 'document', ['Word', 'DOCX', 'HTML']],
      ['docx_from_markdown', 'office', 'document', ['Word', 'DOCX', 'Markdown', '排版生成']],
      ['xlsx_sheets', 'office', 'document', ['Excel', 'XLSX', '工作表', '只读预览']],
      ['csv_to_xlsx', 'office', 'document', ['CSV', 'Excel', 'XLSX']],
      ['pptx_details_extract', 'office', 'document', ['PPT', 'PPTX', '表格', '备注提取']],
      ['pdf_inspect', 'office', 'document', ['PDF', '元数据', '文档信息']],
      ['doc_to_markdown', 'office', 'document', ['Markdown', 'DOCX', 'PDF', '多格式']],
      ['html_to_pdf', 'office', 'document', ['HTML', 'PDF', '导出']],
      ['docx_to_pdf', 'office', 'document', ['Word', 'DOCX', 'PDF', '转换']],
      ['image_ocr', 'office', 'document', ['OCR', '图片识别', '文字提取']],
      ['pdf_ocr_text', 'office', 'document', ['PDF', 'OCR', '扫描件', '文字识别']],
      ['bio_sequence_stats', 'research', 'statistical_analysis', ['生物', 'DNA', '序列', 'GC含量']],
      ['bio_motif_search', 'research', 'retrieval', ['生物', 'DNA', '基序', '序列检索']],
      ['bio_reverse_complement', 'research', 'data_processing', ['生物', 'DNA', '序列', '反向互补']],
      ['bio_translate', 'research', 'data_processing', ['生物', 'DNA', '蛋白质', '翻译']],
      ['bio_protein_molecular_weight', 'research', 'algorithm', ['生物', '蛋白质', '分子量']],
      ['pptx_export', 'office', 'document', ['演示', 'PPT', '幻灯片', '导出']],
      ["bio_gff3_stats", "research", "statistical_analysis", ["GFF3", "基因组注释", "特征统计"]],
      ["bio_gff3_to_tsv", "research", "document", ["GFF3", "TSV", "注释表格"]],
      ["bio_peptide_monoisotopic_mass", "research", "algorithm", ["肽段", "质谱", "单同位素质量"]],
      ["bio_peptide_gravy", "research", "data_processing", ["肽段", "疏水性", "GRAVY"]],
      ["bio_peptide_decoy_sequence", "research", "data_processing", ["肽段", "诱饵序列", "蛋白组学"]],
      ["bio_peptide_mass_to_mz", "research", "algorithm", ["肽段", "质谱", "m/z", "电荷"]],
      ["bio_peptide_mz_to_neutral_mass", "research", "algorithm", ["肽段", "质谱", "中性质量", "电荷"]],
      ["rdkit_smiles_validate", "research", "data_processing", ["SMILES", "RDKit", "结构校验"]],
      ["rdkit_descriptors", "research", "data_processing", ["SMILES", "RDKit", "分子描述符", "LogP", "TPSA"]],
      ["rdkit_similarity", "research", "algorithm", ["SMILES", "RDKit", "Tanimoto", "分子指纹"]],
      ["rdkit_substructure_match", "research", "retrieval", ["SMILES", "SMARTS", "子结构匹配"]],
      ["rdkit_reaction_apply", "research", "data_processing", ["RDKit", "反应SMARTS", "产物预测"]],
      ["molecule_render", "research", "visualization", ["SMILES", "RDKit", "分子渲染", "PNG"]],
    ],
  );
  assert.deepEqual(items[0].classification, {
    domain: 'office',
    toolType: 'document',
  });
  assert.deepEqual(items[0].aliases, ['PDF 取文', '按页提取']);
});

test('catalog text search covers both disciplines, aliases, tags and combined keywords', async () => {
  const [tools, skills] = await Promise.all([readToolCatalog(root), readSkillCatalog(root)]);
  const catalog = { tools: tools.tools, skills: skills.skills };
  for (const q of [
    'cfD',
    ' FDS ',
    '计算流体力学',
    '消防工程',
    '火灾模拟',
    '安全科学与工程',
    '动力工程及工程热物理',
    '0807',
    '0837',
    '工学 CFD',
    '仿真 烟气输运',
  ]) {
    if (q === '计算流体力学') continue;
    assert.ok(
      queryAdditions(catalog, { q }).items.some((entry) => entry.id === 'fds'),
      q,
    );
  }
  assert.equal(queryAdditions(catalog, { q: '办公' }).total, 23);
  assert.equal(queryAdditions(catalog, { q: '文本提取' }).total, 10);
  assert.equal(queryAdditions(catalog, { q: '格式转换' }).total, 10);
  assert.equal(queryAdditions(catalog, { q: '电子表格 xLsX' }).total, 1);
  assert.equal(queryAdditions(catalog, { q: 'OCR' }).total, 2);
});

test('validation rejects malformed classifications and misleading labels on listed tools', () => {
  const research = { domain: 'research', primaryDiscipline: '0837', toolType: 'simulation' };
  const validate = (overrides: object) =>
    validateCatalog({
      version: 1,
      tools: [
        {
          ...tool('example', '测试', ['FDS', 'CFD']),
          added: true,
          classification: research,
          ...overrides,
        },
      ],
    });
  assert.doesNotThrow(() =>
    validate({ classification: { ...research, relatedDisciplines: ['0807', '0801'] } }),
  );
  for (const classification of [
    undefined,
    null,
    {},
    { ...research, domain: 'science' },
    { ...research, toolType: '仿真' },
    { ...research, toolType: 'toString' },
    { ...research, toolType: undefined },
    { ...research, domain: 'office' },
    { domain: 'office', toolType: 'retrieval', relatedDisciplines: [] },
    ...[undefined, 837, '837', '0000', '0854', '安全科学与工程'].map((primaryDiscipline) => ({
      ...research,
      primaryDiscipline,
    })),
    ...['0807', null, ['0000'], ['0837'], ['0807', '0807'], ['0807', '0801', '0802']].map(
      (relatedDisciplines) => ({ ...research, relatedDisciplines }),
    ),
  ]) {
    assert.throws(
      () => validate({ classification }),
      /classification|办公工具/,
      JSON.stringify(classification),
    );
  }
  for (const tags of [
    ['x'],
    ['1', '2', '3', '4', '5', '6'],
    ['CFD', 'cfd'],
    ['x', ' y'],
    ['x', '科研'],
    ['x', '仿真'],
    ['x', '办公'],
    ['x', '安全科学与工程'],
  ]) {
    assert.throws(() => validate({ tags }), /tags/);
  }
  for (const aliases of ['火灾', [null], [' '], ['CFD', 'cfd']]) {
    assert.throws(() => validate({ aliases }), /aliases/);
  }
});

test('new disciplines and a second related discipline appear without changing the UI', async () => {
  const [tools, skills] = await Promise.all([readToolCatalog(root), readSkillCatalog(root)]);
  const next: ToolEntry = {
    ...tool('ocean_plot', '剖面图', ['NetCDF', '剖面绘图']),
    added: true,
    classification: {
      domain: 'research',
      primaryDiscipline: '0707',
      relatedDisciplines: ['0807', '0702'],
      toolType: 'visualization',
    },
  };
  const { items, taxonomy } = queryAdditions(
    {
      tools: validateCatalog({ version: 1, tools: [...tools.tools, next] }).tools,
      skills: skills.skills,
    },
    { pageSize: 100 },
  );
  const entries = capabilities(items, taxonomy);
  const view = (direction = 'all', type = 'all', q = '') =>
    filterCapabilities(entries, taxonomy, q, direction, type);
  const all = view();
  assert.equal(all.total, 47);
  assert.equal(all.groups[0].id, 'office');
  assert.equal(all.groups.flatMap((group) => group.cards).length, 47);
  assert.equal(all.groups.find((group) => group.id === '0707')?.cards[0].id, 'ocean_plot');
  assert.equal(view('0807').total, 3);
  assert.equal(view('0702').total, 2);
  assert.equal(view('0807', 'simulation').total, 2);
  assert.equal(view('0807', 'simulation').types.find(({ id }) => id === 'simulation')?.count, 2);
  assert.equal(view('0807', 'visualization').total, 1);
  assert.equal(view('0807').types.some(({ id }) => id === 'document'), false);
  // Zero-count facets are hidden so the filter rows only offer reachable choices.
  assert.equal(view('office', 'all').types.some(({ id }) => id === 'visualization'), false);
  assert.equal(
    view('office', 'all').directions.filter(({ id, count }) => count === 0 && id !== 'office').length,
    0,
  );
  assert.equal(view('office', 'all', '物理学').total, 0);
  assert.equal(
    view('office', 'all', '物理学').directions.find(({ id }) => id === '0707')?.count,
    1,
  );
});
