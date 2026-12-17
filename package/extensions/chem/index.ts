/**
 * Local chemistry and cheminformatics tools (RDKit only, no network calls).
 *
 * Ported from the AI4S Tool Platform `chem-tools-server` registry: SMILES validation,
 * molecular descriptors, Morgan fingerprint similarity, SMARTS substructure/reaction,
 * and PNG molecule rendering. Dependencies live in the tool-env managed `chem`
 * environment (installed on first use).
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { runPythonTool } from '../shared/py-tool.ts';
import type { ToolEnvManifest } from '../shared/tool-env.ts';

const PROJECT_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const RUNNER = fileURLToPath(new URL('./runner.py', import.meta.url));
const DEFAULT_TIMEOUT_MS = 180_000;

export const CHEM_MANIFEST: ToolEnvManifest = {
  env: 'chem',
  extension: 'chem',
  requirements: fileURLToPath(new URL('./requirements.txt', import.meta.url)),
  modules: ['rdkit', 'PIL'],
  python: '>=3.10',
};

export const CHEM_TOOL_IDS = [
  'rdkit_smiles_validate',
  'rdkit_descriptors',
  'rdkit_similarity',
  'rdkit_substructure_match',
  'rdkit_reaction_apply',
  'molecule_render',
] as const;

export interface ChemRunOptions {
  cwd: string;
  tool: string;
  args: Record<string, unknown>;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Test seam: full argv replacing [python, runner.py]. */
  command?: string[];
  root?: string;
}

export async function runChemTool(options: ChemRunOptions) {
  if (!(CHEM_TOOL_IDS as readonly string[]).includes(options.tool)) {
    throw new Error(`未知化学工具：${options.tool}`);
  }
  const cwd = realpathSync(options.cwd);
  const { timeoutSeconds: _timeout, ...args } = options.args ?? {};
  return runPythonTool({
    tool: options.tool,
    cwd,
    args,
    manifest: CHEM_MANIFEST,
    runner: RUNNER,
    root: options.root ?? PROJECT_ROOT,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    signal: options.signal,
    command: options.command,
  });
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const smilesList = Type.Union([
  Type.String({ minLength: 1, description: 'SMILES 字符串。' }),
  Type.Array(Type.String({ minLength: 1 }), { minItems: 1, description: 'SMILES 字符串数组。' }),
]);

export default function chemExtension(pi: ExtensionAPI) {
  const timer = (description: string) =>
    Type.Optional(Type.Integer({ minimum: 1, maximum: 600, description }));

  async function call(
    ctxCwd: string,
    tool: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    const started = Date.now();
    try {
      const { timeoutSeconds, ...rest } = params;
      const result = await runChemTool({
        cwd: ctxCwd,
        tool,
        args: rest,
        timeoutMs:
          typeof timeoutSeconds === 'number' && timeoutSeconds > 0
            ? timeoutSeconds * 1000
            : undefined,
        signal,
      });
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        details: result,
        isError: result.status !== 'completed',
      };
    } catch (error) {
      const result = {
        status: 'failed',
        tool,
        error: message(error),
        durationMs: Date.now() - started,
      };
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
        details: result,
        isError: true,
      };
    }
  }

  pi.registerTool({
    name: 'rdkit_smiles_validate',
    label: 'SMILES validator',
    description:
      'Validate a SMILES string with RDKit and return canonical SMILES, molecular formula and exact molecular weight; invalid SMILES return is_valid=false.',
    parameters: Type.Object(
      {
        smiles: Type.String({ minLength: 1, maxLength: 4096, description: 'Input SMILES string.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 180.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'rdkit_smiles_validate', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'rdkit_descriptors',
    label: 'Molecular descriptors',
    description:
      'Compute RDKit molecular descriptors from SMILES: formula, molecular weight, exact mass, LogP, TPSA, H-bond donors/acceptors, rotatable bonds, heavy atoms and ring count.',
    parameters: Type.Object(
      {
        smiles: Type.String({ minLength: 1, maxLength: 4096, description: 'Input SMILES string.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 180.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'rdkit_descriptors', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'rdkit_similarity',
    label: 'Molecular similarity',
    description:
      'Compute Morgan fingerprint (radius 2, 2048 bits) Tanimoto similarities between one query SMILES and a list of candidate SMILES; results are sorted by similarity.',
    parameters: Type.Object(
      {
        query_smiles: Type.String({ minLength: 1, maxLength: 4096, description: 'Query SMILES.' }),
        candidate_smiles: { ...smilesList, description: 'Candidate SMILES string or array (max 500).' },
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 180.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'rdkit_similarity', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'rdkit_substructure_match',
    label: 'Substructure match',
    description:
      'Match a SMARTS pattern against a molecule given as SMILES with RDKit; returns whether it matched, match count and atom-index tuples.',
    parameters: Type.Object(
      {
        smiles: Type.String({ minLength: 1, maxLength: 4096, description: 'Molecule SMILES.' }),
        smarts: Type.String({ minLength: 1, maxLength: 4096, description: 'SMARTS substructure pattern.' }),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 180.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'rdkit_substructure_match', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'rdkit_reaction_apply',
    label: 'Reaction SMARTS apply',
    description:
      'Apply an RDKit reaction SMARTS pattern to reactant SMILES and return deduplicated product SMILES sets (results are capped at 100 sets).',
    parameters: Type.Object(
      {
        reaction_smarts: Type.String({ minLength: 1, maxLength: 4096, description: 'Reaction SMARTS, e.g. [C:1][O:2]>>[C:1]=[O:2].' }),
        reactants: { ...smilesList, description: 'Reactant SMILES array (or one SMILES string).' },
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 180.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'rdkit_reaction_apply', params as Record<string, unknown>, signal),
  });

  pi.registerTool({
    name: 'molecule_render',
    label: 'Molecule render',
    description:
      'Render a molecule from SMILES as a PNG image with RDKit and return canonical SMILES plus base64 PNG data (default 400x300).',
    parameters: Type.Object(
      {
        smiles: Type.String({ minLength: 1, maxLength: 4096, description: 'Molecule SMILES.' }),
        width: Type.Optional(Type.Integer({ minimum: 64, maximum: 1200, description: 'Image width in pixels. Default 400.' })),
        height: Type.Optional(Type.Integer({ minimum: 64, maximum: 1200, description: 'Image height in pixels. Default 300.' })),
        image_format: Type.Optional(Type.Literal('png', { description: 'Only png is supported.' })),
        timeoutSeconds: timer('Wall-clock limit in seconds. Default 180.'),
      },
      { additionalProperties: false },
    ),
    execute: (_id, params, signal, _update, ctx) =>
      call(ctx.cwd, 'molecule_render', params as Record<string, unknown>, signal),
  });






}
