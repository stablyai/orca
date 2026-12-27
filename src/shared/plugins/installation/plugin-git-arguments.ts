/** Exact Git argv for plugin downloads, shared with the real-binary compatibility matrix. */

import type { PluginGitRemoteUrl } from './plugin-git-url'

const PLUGIN_GIT_SETTINGS = [
  // Why per-protocol keys too: a user's `protocol.<name>.allow` outranks `protocol.allow`, and
  // an insteadOf rewrite or a redirect must not reach file, ext or plain-http transports.
  'protocol.allow=never',
  'protocol.https.allow=always',
  'protocol.ssh.allow=always',
  ...['file', 'ext', 'git', 'http', 'ftp', 'ftps'].map((name) => `protocol.${name}.allow=never`),
  'submodule.recurse=false',
  'fetch.recurseSubmodules=false',
  'gc.auto=0',
  'maintenance.auto=false',
  'init.defaultObjectFormat=sha1',
  // Why: keeps every fetched object in one pack so the size watcher sees it grow.
  'fetch.unpackLimit=0'
]

/** An empty hooksPath and template stop user or global hooks (e.g. reference-transaction);
 *  unknown keys are ignored by older Git, so these stay 2.25-safe. */
export function pluginGitConfigArgs(emptyHooksPath: string): string[] {
  return [`core.hooksPath=${emptyHooksPath}`, ...PLUGIN_GIT_SETTINGS].flatMap((setting) => [
    '-c',
    setting
  ])
}

// Commit and trees only; blobs are fetched on demand.
const BLOBLESS_FILTER = '--filter=blob:none'

export function pluginGitCloneArgs(
  url: PluginGitRemoteUrl,
  ref: string,
  repository: string,
  blobless = false
): string[] {
  return [
    'clone',
    '--quiet',
    '--no-checkout',
    '--no-local',
    '--template=',
    '--depth',
    '1',
    ...(blobless ? [BLOBLESS_FILTER] : []),
    ...(ref.length > 0 ? ['--branch', ref] : []),
    '--',
    url,
    repository
  ]
}

/** Branches and tags (with peeled `^{}` lines) without downloading objects. */
export function pluginGitListRefsArgs(url: PluginGitRemoteUrl): string[] {
  return ['ls-remote', '--tags', '--heads', '--', url]
}

export function pluginGitRemoteHeadArgs(url: PluginGitRemoteUrl): string[] {
  return ['ls-remote', '--', url, 'HEAD']
}

/** Resolves one branch, tag, full ref, or HEAD without downloading objects. */
export function pluginGitResolveRefArgs(url: PluginGitRemoteUrl, ref: string): string[] {
  if (!ref) {
    return pluginGitRemoteHeadArgs(url)
  }
  if (ref.startsWith('refs/')) {
    return ['ls-remote', '--', url, ref, `${ref}^{}`]
  }
  return ['ls-remote', '--', url, `refs/heads/${ref}`, `refs/tags/${ref}`, `refs/tags/${ref}^{}`]
}

/** Prints the URL after insteadOf rewrites, without contacting the remote. */
export function pluginGitResolveUrlArgs(url: PluginGitRemoteUrl): string[] {
  return ['ls-remote', '--get-url', '--', url]
}

/** `revision` is an exact commit or a full ref; FETCH_HEAD then names what it fetched. */
export function pluginGitFetchRevisionArgs(revision: string, blobless = false): string[] {
  return [
    'fetch',
    '--quiet',
    '--no-tags',
    '--depth',
    '1',
    ...(blobless ? [BLOBLESS_FILTER] : []),
    'origin',
    revision
  ]
}

/** Why noop: the default negotiator advertises the commit, so the server sends none of its blobs. */
const NOOP_NEGOTIATOR_FETCH = [
  '-c',
  'fetch.negotiationAlgorithm=noop',
  'fetch',
  '--quiet',
  '--no-tags',
  '--no-write-fetch-head'
]

/** Fetches the blobs named one per line on stdin in one request, as Git's own lazy fetch does;
 *  stdin keeps a plugin's thousands of ids off the Windows command line. */
export const PLUGIN_GIT_FETCH_OBJECTS_ARGS: readonly string[] = [
  ...NOOP_NEGOTIATOR_FETCH,
  BLOBLESS_FILTER,
  '--stdin',
  'origin'
]

/** Fetches every blob of `commit` up to `maxBytes`, so one request settles which of many are small enough. */
export function pluginGitFetchBlobsUpToArgs(commit: string, maxBytes: number): string[] {
  return [
    ...NOOP_NEGOTIATOR_FETCH,
    '--depth',
    '1',
    // Git omits blobs of at least n bytes; +1 keeps a blob of exactly maxBytes.
    `--filter=blob:limit=${maxBytes + 1}`,
    'origin',
    commit
  ]
}

/** Git before 2.29 ignores the noop negotiator and lacks `fetch --stdin`, so blob fetches would fail; it keeps full downloads. */
export function pluginGitSupportsBlobFetch(versionOutput: string): boolean {
  const match = /^git version (\d+)\.(\d+)/.exec(versionOutput.trim())
  if (!match) {
    return false
  }
  const [major, minor] = [Number(match[1]), Number(match[2])]
  return major > 2 || (major === 2 && minor >= 29)
}

/** `path` lists only that directory, with entries relative to it (`<commit>:<path>` tree-ish).
 *  Unsized omits `-l`, which needs every blob's size and so cannot run in a blobless clone yet. */
export function pluginGitTreeArgs(commit: string, path?: string, sized = true): string[] {
  return [
    'ls-tree',
    '-r',
    '-t',
    ...(sized ? ['-l'] : []),
    '-z',
    '--full-tree',
    path ? `${commit}:${path}` : commit
  ]
}
