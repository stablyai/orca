import {
  matchPluginFile,
  pluginFileBaseName,
  type PluginFileMatch,
  type PluginFileMatchResult
} from './plugin-file-match'

/**
 * Files Orca opens itself, or that usually hold secrets or drive tooling. A plugin editor may be
 * offered for them in the view toggle, but never opens them by default.
 */
const CORE_FILE_TYPES = new Set([
  'json',
  'jsonc',
  'json5',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'mts',
  'cts',
  'md',
  'mdx',
  'markdown',
  'mmd',
  'mermaid',
  'yaml',
  'yml',
  'toml',
  'ini',
  'csv',
  'tsv',
  'ipynb',
  'html',
  'htm',
  'css',
  'txt',
  'lock',
  'env',
  'pem',
  'key',
  'p12',
  'pfx'
])

const CORE_FILE_NAMES = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'cargo.lock',
  'go.sum',
  'poetry.lock',
  'gemfile.lock',
  'composer.lock',
  'tsconfig.json',
  '.npmrc',
  'kubeconfig'
])

function isProtectedName(name: string): boolean {
  return CORE_FILE_NAMES.has(name) || name === '.env' || name.startsWith('.env.')
}

/** A worker can open Markdown links, but cannot opt into other core types via exact names. */
export function workerMaySelectCustomEditor(filePath: string, editor: PluginFileMatch): boolean {
  const name = pluginFileBaseName(filePath)
  const match = matchPluginFile(name, editor)
  if (!match || isProtectedName(name) || /\.(env|pem|key|p12|pfx)$/.test(name)) {
    return false
  }
  const extension = match.by === 'extension' ? match.extension.slice(1) : name.split('.').at(-1)
  return (
    !name.includes('.') ||
    extension === 'md' ||
    extension === 'markdown' ||
    !CORE_FILE_TYPES.has(extension ?? '')
  )
}

/** Whether a plugin editor that matched this file may open it by default. */
export function customEditorMayOpenByDefault(
  filePath: string,
  match: PluginFileMatchResult
): boolean {
  const name = pluginFileBaseName(filePath)
  if (isProtectedName(name)) {
    return false
  }
  return match.by === 'filename' || !CORE_FILE_TYPES.has(match.extension.slice(1))
}
