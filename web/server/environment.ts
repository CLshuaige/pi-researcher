import { delimiter, resolve, sep } from 'node:path';

/** Avoid borrowing Python environments from the shell that launched the web host. */
export function workspaceEnvironment(input: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...input };
  const inherited = [env.VIRTUAL_ENV, env.CONDA_PREFIX].filter(Boolean) as string[];
  const boundary = sep === '\\' ? '\\\\' : '/';
  // Windows usually stores PATH as "Path"; a plain-object lookup of env.PATH would miss it
  // and wipe PATH entirely. Find the key case-insensitively, then normalize to PATH.
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path');
  env.PATH = (pathKey ? env[pathKey] || (sep === '\\' ? '' : '/usr/local/bin:/usr/bin:/bin') : sep === '\\' ? '' : '/usr/local/bin:/usr/bin:/bin')
    .split(delimiter)
    .filter(
      (entry) =>
        !inherited.some((prefix) => entry === prefix || entry.startsWith(prefix + sep)) &&
        !new RegExp(`(?:^|${boundary})(?:\\.venv|venv|(?:mini|ana)conda\\d*|condabin)(?:${boundary}|$)`, 'i').test(entry),
    )
    .join(delimiter);
  if (pathKey && pathKey !== 'PATH') delete env[pathKey];
  for (const key of [
    'VIRTUAL_ENV',
    'VIRTUAL_ENV_PROMPT',
    'CONDA_PREFIX',
    'CONDA_DEFAULT_ENV',
    'CONDA_SHLVL',
    'PYTHONHOME',
    'PYTHONPATH',
    'BASH_ENV',
  ])
    delete env[key];
  return env;
}

/** pi-subagents' supported read-only discovery path for file-defined project agents. */
export function researchAgentPaths(root: string, inherited = '') {
  return [
    ...new Set([...inherited.split(delimiter).filter(Boolean), resolve(root, 'package/agents')]),
  ].join(delimiter);
}
