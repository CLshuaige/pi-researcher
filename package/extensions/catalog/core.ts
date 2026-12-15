/**
 * Tool catalog: display metadata (Chinese name, summary, tags) for every tool this
 * deployment ships. The catalog never registers tools — registration stays in the pi
 * extensions — it only makes the current set browsable and filterable.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveFds } from '../fds/index.ts';
import { findManifestsSync, toolEnvStatus } from '../shared/tool-env.ts';

export type ToolScope = 'main' | 'child' | 'both';

export interface AvailabilityRule {
  kind: 'always' | 'path' | 'plugin' | 'fds' | 'tool-env';
  /** Relative path used by `path` rules. */
  path?: string;
  /** npm package name used by `plugin` rules. */
  package?: string;
  /** Environment name declared in an extension manifest.json, used by `tool-env` rules. */
  env?: string;
}

export interface ToolEntry {
  id: string;
  name: string;
  summary: string;
  tags: string[];
  category: string;
  scope: ToolScope;
  /** Marks capabilities added on this branch; GET /studioapi/additions only returns these. */
  added?: boolean;
  availability?: AvailabilityRule;
}

export interface ToolCatalog {
  version: number;
  description?: string;
  tools: ToolEntry[];
}

export interface ToolItem extends Omit<ToolEntry, 'availability'> {
  available: boolean;
  reason?: string;
}

export interface ToolQueryOptions {
  q?: string;
  tags?: string[];
  category?: string;
  /** Accept raw query values; they are normalized with toPositiveInt. */
  page?: unknown;
  pageSize?: unknown;
  /** Project root used to evaluate availability rules. */
  root?: string;
}

export interface Facet {
  name: string;
  count: number;
}

export interface ToolPage {
  items: ToolItem[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
  /** Tag facets over the text/category filter (before the tag filter narrows further). */
  tags: Facet[];
  categories: Facet[];
}

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;
const SCOPES: ToolScope[] = ['main', 'child', 'both'];

const fail = (message: string): never => {
  throw new Error(`工具目录无效：${message}`);
};

/** Shape validation runs once per read, so a broken JSON file fails loudly instead of serving junk. */
export function validateCatalog(value: unknown): ToolCatalog {
  if (!value || typeof value !== 'object') fail('顶层必须是对象');
  const catalog = value as ToolCatalog;
  if (!Number.isInteger(catalog.version)) fail('version 必须是整数');
  if (!Array.isArray(catalog.tools) || !catalog.tools.length) fail('tools 必须是非空数组');
  const ids = new Set<string>();
  catalog.tools.forEach((tool, index) => {
    const at = `tools[${index}]`;
    for (const field of ['id', 'name', 'summary', 'category'] as const) {
      if (typeof tool[field] !== 'string' || !tool[field].trim()) fail(`${at}.${field} 必须是非空字符串`);
    }
    if (ids.has(tool.id)) fail(`${at}.id 重复：${tool.id}`);
    ids.add(tool.id);
    if (!Array.isArray(tool.tags) || !tool.tags.length) fail(`${at}.tags 必须是非空数组`);
    if (tool.tags.some((tag) => typeof tag !== 'string' || !tag.trim())) fail(`${at}.tags 含空标签`);
    if (!SCOPES.includes(tool.scope)) fail(`${at}.scope 必须是 ${SCOPES.join(' / ')}`);
    if (tool.added !== undefined && typeof tool.added !== 'boolean') fail(`${at}.added 必须是布尔值`);
    const kind = tool.availability?.kind ?? 'always';
    if (!['always', 'path', 'plugin', 'fds', 'tool-env'].includes(kind)) fail(`${at}.availability.kind 未知：${kind}`);
    if (kind === 'path' && !tool.availability?.path) fail(`${at}.availability.path 缺失`);
    if (kind === 'plugin' && !tool.availability?.package) fail(`${at}.availability.package 缺失`);
    if (kind === 'tool-env' && !tool.availability?.env) fail(`${at}.availability.env 缺失`);
  });
  return catalog;
}

export async function readToolCatalog(root: string): Promise<ToolCatalog> {
  const raw = await readFile(join(root, 'package/config/tool-catalog.json'), 'utf8');
  return validateCatalog(JSON.parse(raw));
}

/** Whether the runtime behind a catalog entry exists in this deployment. */
export function checkAvailability(root: string, tool: ToolEntry): { available: boolean; reason?: string } {
  const rule = tool.availability ?? { kind: 'always' as const };
  switch (rule.kind) {
    case 'always':
      return { available: true };
    case 'path':
      return existsSync(join(root, String(rule.path)))
        ? { available: true }
        : { available: false, reason: `缺少实现文件：${rule.path}` };
    case 'plugin':
      return existsSync(join(root, '.pi/npm/node_modules', String(rule.package)))
        ? { available: true }
        : { available: false, reason: `插件未安装：${rule.package}` };
    case 'fds':
      try {
        resolveFds(undefined, process.env);
        return { available: true };
      } catch {
        return { available: false, reason: '未检测到 FDS 运行时（fds / fds.exe / FDS_BIN）' };
      }
    case 'tool-env': {
      const manifest = findManifestsSync(root).find((item) => item.env === rule.env);
      if (!manifest) return { available: false, reason: `未找到工具环境 ${rule.env} 的 manifest.json` };
      const status = toolEnvStatus(root, manifest);
      return status.available
        ? { available: true }
        : { available: false, reason: status.reason ?? `工具环境 ${rule.env} 未就绪` };
    }
  }
}

const lower = (value: string) => value.trim().toLowerCase();

function matchesText(tool: ToolEntry, needle: string): boolean {
  if (!needle) return true;
  return [tool.id, tool.name, tool.summary, tool.tags.join(' ')].join(' ').toLowerCase().includes(needle);
}

function countFacets(values: string[]): Facet[] {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'));
}

function toPositiveInt(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : fallback;
}

export function queryTools(tools: ToolEntry[], options: ToolQueryOptions = {}): ToolPage {
  const root = options.root ?? process.cwd();
  const pageSize = Math.min(toPositiveInt(options.pageSize, DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
  const requestedPage = toPositiveInt(options.page, 1);
  const needle = lower(options.q ?? '');
  const wanted = [...new Set((options.tags ?? []).map(lower).filter(Boolean))];
  const category = lower(options.category ?? '');

  const byCategory = category
    ? tools.filter((tool) => lower(tool.category) === category)
    : tools;
  // Facets follow the text search so the UI can show which tags are still worth offering.
  const byText = byCategory.filter((tool) => matchesText(tool, needle));
  const filtered = wanted.length
    ? byText.filter((tool) => wanted.every((tag) => tool.tags.some((item) => lower(item) === tag)))
    : byText;

  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, pages);
  const start = (page - 1) * pageSize;
  const items = filtered.slice(start, start + pageSize).map((tool) => {
    const { availability: _rule, ...rest } = tool;
    return { ...rest, ...checkAvailability(root, tool) };
  });

  return {
    items,
    total,
    page,
    pageSize,
    pages,
    tags: countFacets(byText.flatMap((tool) => tool.tags)),
    categories: countFacets(byText.map((tool) => tool.category)),
  };
}

export type AdditionKind = 'tool' | 'skill';export interface AdditionItem extends ToolItem {
  kind: AdditionKind;
}

export interface AdditionQueryOptions extends ToolQueryOptions {
  kind?: AdditionKind | '';
}

export interface AdditionPage {
  items: AdditionItem[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
  tags: Facet[];
  categories: Facet[];
  kinds: Facet[];
}

/**
 * Query only the capabilities added on this branch (`added: true`) from both catalogs.
 * The full catalogs stay available through queryTools / readSkillCatalog.
 */
export function queryAdditions(
  catalogs: { tools?: ToolEntry[]; skills?: ToolEntry[] },
  options: AdditionQueryOptions = {},
): AdditionPage {
  const root = options.root ?? process.cwd();
  const pageSize = Math.min(toPositiveInt(options.pageSize, DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);
  const requestedPage = toPositiveInt(options.page, 1);
  const needle = lower(options.q ?? '');
  const wanted = [...new Set((options.tags ?? []).map(lower).filter(Boolean))];
  const category = lower(options.category ?? '');
  const kind = lower(options.kind ?? '');

  const added: { entry: ToolEntry; kind: AdditionKind }[] = [
    ...(catalogs.tools ?? [])
      .filter((entry) => entry.added === true)
      .map((entry) => ({ entry, kind: 'tool' as const })),
    ...(catalogs.skills ?? [])
      .filter((entry) => entry.added === true)
      .map((entry) => ({ entry, kind: 'skill' as const })),
  ];

  const byKind = kind ? added.filter((item) => item.kind === kind) : added;
  const byCategory = category
    ? byKind.filter((item) => lower(item.entry.category) === category)
    : byKind;
  const byText = byCategory.filter((item) => matchesText(item.entry, needle));
  const filtered = wanted.length
    ? byText.filter((item) =>
        wanted.every((tag) => item.entry.tags.some((value) => lower(value) === tag)),
      )
    : byText;

  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, pages);
  const start = (page - 1) * pageSize;
  const items = filtered.slice(start, start + pageSize).map(({ entry, kind: entryKind }) => ({
    ...presentEntry(root, entry),
    kind: entryKind,
  }));

  return {
    items,
    total,
    page,
    pageSize,
    pages,
    tags: countFacets(byText.flatMap((item) => item.entry.tags)),
    categories: countFacets(byText.map((item) => item.entry.category)),
    kinds: countFacets(byText.map((item) => item.kind)),
  };
}

/** Newly added skills only (added=true), paginated like the tools catalog. */
export function queryAddedSkills(skills: ToolEntry[], options: ToolQueryOptions = {}): AdditionPage {
  return queryAdditions({ skills }, options);
}

/** `?tag=仿真&tag=科学计算` and `?tag=仿真,科学计算` are both accepted. */
export function parseTags(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return list
    .flatMap((item) => String(item).split(','))
    .map((item) => item.trim())
    .filter(Boolean);
}

export interface SkillCatalog {
  version: number;
  description?: string;
  skills: ToolEntry[];
}

/** Skills reuse the tool entry shape so one validator and one availability check serve both. */
export function validateSkillCatalog(value: unknown): SkillCatalog {
  if (!value || typeof value !== 'object') fail('顶层必须是对象');
  const catalog = value as SkillCatalog;
  if (!Array.isArray(catalog.skills) || !catalog.skills.length) fail('skills 必须是非空数组');
  validateCatalog({ version: catalog.version, tools: catalog.skills });
  return catalog;
}

export async function readSkillCatalog(root: string): Promise<SkillCatalog> {
  const raw = await readFile(join(root, 'package/config/skill-catalog.json'), 'utf8');
  return validateSkillCatalog(JSON.parse(raw));
}

/** Strip the availability rule and add the evaluated result. */
export function presentEntry(root: string, entry: ToolEntry): ToolItem {
  const { availability: _rule, ...rest } = entry;
  return { ...rest, ...checkAvailability(root, entry) };
}
