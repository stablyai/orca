/** Build, hash and install probe share this manifest; order determines the hash. Keep erasable-only TypeScript:
 * Node build scripts import via type stripping, which rejects enums, namespaces and parameter properties. */
// Bun-era slots only: kept so a client can still launch one for rollback.
export const ORCAD_BUN_RUNTIME_FILENAME = 'bun-runtime'
export const ORCAD_WINDOWS_BUN_RUNTIME_FILENAME = 'bun-runtime.exe'
export const ORCAD_BUILD_TARGET_FILENAME = '.build-target'
export const ORCAD_WINDOWS_PROCESS_TREE_FILENAME = 'windows-process-tree.node'
/** native/windows-security: secure-file ACLs without spawning icacls. */
export const ORCAD_WINDOWS_SECURITY_FILENAME = 'windows-security.node'
/** native/windows-registry: the raw binding, since a slot ships no node_modules/@orca package. */
export const ORCAD_WINDOWS_REGISTRY_FILENAME = 'windows-registry.node'
/** native/windows-cli-launcher: cmd.exe and .ps1 shims cannot carry every argv intact. */
export const ORCAD_WINDOWS_CLI_LAUNCHER_FILENAME = 'bin/orca.exe'
/** native/provider-exec: POSIX provider CLIs launch through it; there is no fallback launcher. */
export const ORCAD_PROVIDER_EXEC_FILENAME = 'bin/orca-provider-exec'
/** Its path in a POSIX prebuild slot, compiled by the slot's own toolchain at its libc floor. */
export const ORCAD_PROVIDER_EXEC_SLOT_FILE = 'provider-exec/orca-provider-exec'
export const ORCAD_TERMINAL_HOST_FILENAME = 'bin/orca-terminal-host'
export const ORCAD_TERMINAL_HOST_SLOT_FILE = 'terminal-host/orca-terminal-host'
export const orcadTargetShipsTerminalHost = (target: string): boolean =>
  target.startsWith('linux-') && target.endsWith('-glibc')
/** native/worktree-cow-clone: reflinks a new worktree; without it every create is a full checkout. */
export const ORCAD_WORKTREE_COW_CLONE_FILENAME = 'bin/orca-worktree-cow-clone'
export const ORCAD_WORKTREE_COW_CLONE_SLOT_FILE = 'worktree-cow-clone/orca-worktree-cow-clone'
export const orcadTargetShipsWorktreeCowClone = (target: string): boolean =>
  target.startsWith('linux-') && target.endsWith('-glibc')

/** native/process-query-macos: without it a Mac server falls back to rationed ps reads, and chat starts can fail. */
export const ORCAD_PROCESS_QUERY_FILENAME = 'bin/orca-process-query'
/** Read before each start of the helper, so altered bytes never run. */
export const ORCAD_PROCESS_QUERY_SHA256_FILENAME = `${ORCAD_PROCESS_QUERY_FILENAME}.sha256`
export const ORCAD_PROCESS_QUERY_SLOT_FILE = 'process-query/orca-process-query'
export const orcadTargetShipsProcessQuery = (target: string): boolean =>
  target.startsWith('darwin-')

/** The version hash covers the process reader by its checksum file: a lost or altered one must not stop the server. */
export const orcadIdentityFilenames = (filenames: readonly string[]): string[] =>
  filenames.includes(ORCAD_PROCESS_QUERY_SHA256_FILENAME)
    ? filenames.filter((filename) => filename !== ORCAD_PROCESS_QUERY_FILENAME)
    : [...filenames]

/** Files every install path must mark executable; SFTP and plain copies drop the mode. */
export const isOrcadExecutableArtifact = (filename: string): boolean =>
  /(?:^|\/)(?:orcad|rg|spawn-helper|orca-provider-exec|orca-process-query|journal-file-lock|orca-terminal-host|orca-sidecar|orca-worktree-cow-clone)$/.test(
    filename
  )

const isWindowsTarget = (target: string): boolean =>
  target === 'win32' || target.startsWith('win32-')

export const orcadBunRuntimeFilename = (target: string): string =>
  isWindowsTarget(target) ? ORCAD_WINDOWS_BUN_RUNTIME_FILENAME : ORCAD_BUN_RUNTIME_FILENAME

/** A Node slot's server target (e.g. linux-x64-musl); `.build-target` would mark it as Bun. */
export const ORCAD_SERVER_TARGET_FILENAME = '.server-target'

/** The pinned Node executableSha256 enters the version hash here. Never ship .build-target in Node slots:
 * Bun-era selectors exit 78 without bun-runtime. */
export const ORCAD_NODE_RUNTIME_MARKER_FILENAME = '.runtime-node'
/** Beside the slot dirs and shared across Orca versions: `runtimes/node-<sha256>/bin/node`. */
export const ORCAD_RUNTIMES_DIRNAME = 'runtimes'
export const ORCAD_NODE_RUNTIME_DIR_PREFIX = 'node-'
export const ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE = 'bin/node'
// Upstream's own name and layout: renaming node.exe is the masquerading pattern EDR scores.
export const ORCAD_NODE_RUNTIME_WINDOWS_EXECUTABLE = 'node.exe'

export const orcadNodeRuntimeExecutable = (target: string): string =>
  isWindowsTarget(target)
    ? ORCAD_NODE_RUNTIME_WINDOWS_EXECUTABLE
    : ORCAD_NODE_RUNTIME_POSIX_EXECUTABLE

/** Slot-relative path segments of the runtime a slot's marker names. */
export const orcadNodeRuntimeRelativePath = (
  target: string,
  executableSha256: string
): string[] => [
  '..',
  ORCAD_RUNTIMES_DIRNAME,
  `${ORCAD_NODE_RUNTIME_DIR_PREFIX}${executableSha256}`,
  ...orcadNodeRuntimeExecutable(target).split('/')
]

export const ORCAD_NODE_PTY_DIR = 'node_modules/node-pty'
export const ORCAD_CLI_ENTRY_FILENAME = 'out/cli/index.js'
export const ORCAD_CLI_PACKAGE_FILENAME = 'out/package.json'
// Test files and sources stay out; these are every module the runtime path requires.
export const ORCAD_NODE_PTY_JS_ARTIFACTS = [
  'package.json',
  'lib/conpty_console_list_agent.js',
  'lib/eventEmitter2.js',
  'lib/index.js',
  'lib/interfaces.js',
  'lib/shared/conout.js',
  'lib/terminal.js',
  'lib/types.js',
  'lib/unixTerminal.js',
  'lib/utils.js',
  'lib/windowsConoutConnection.js',
  'lib/windowsPtyAgent.js',
  'lib/windowsTerminal.js',
  'lib/worker/conoutSocketWorker.js'
].map((file) => `${ORCAD_NODE_PTY_DIR}/${file}`)

/** The prebuild slot's files (config/scripts/orcad-distribution/prebuilds/orcad-prebuild-slot-contents.mjs), relative to build/Release. */
export function orcadNodePtySlotFiles(target: string): string[] {
  if (isWindowsTarget(target)) {
    return [
      'journal-file-lock.exe',
      'conpty.node',
      'conpty_console_list.node',
      'conpty/conpty.dll',
      'conpty/OpenConsole.exe',
      // node-pty's winpty backend, which it selects below Windows build 18309.
      'pty.node',
      'winpty.dll',
      'winpty-agent.exe'
    ]
  }
  return target.startsWith('darwin-')
    ? ['journal-file-lock', 'pty.node', 'spawn-helper']
    : ['journal-file-lock', 'pty.node']
}

export const orcadNodePtyNativeArtifacts = (target: string): string[] =>
  orcadNodePtySlotFiles(target).map((file) => `${ORCAD_NODE_PTY_DIR}/build/Release/${file}`)

export const ORCAD_PARCEL_WATCHER_ENTRY = 'node_modules/@parcel/watcher/index.js'
export const ORCAD_PARCEL_WATCHER_NATIVE = 'node_modules/@parcel/watcher/watcher.node'
export const ORCAD_EMOJI_SHORTCODE_DATASET =
  'node_modules/emojibase-data/en/shortcodes/emojibase.json'
/** pdf.js's CJK character maps in one file; the PDF worker beside it unpacks them on first use. */
export const ORCAD_PDF_CHARACTER_MAPS_FILENAME = 'google-pdf-character-maps.br'

export const ORCAD_VERSION = '0.1.0'
export const ORCAD_LAUNCHER_FILENAME = 'orcad.js'
export const ORCAD_SERVER_ENTRY_FILENAME = 'orcad-server.js'
export const ORCAD_BOOT_FILENAME = 'orcad-boot.js'
/** Set by the launcher on the server it starts and stays attached to. */
export const ORCAD_BUNDLED_LAUNCHER_ENV = 'ORCA_BUNDLED_LAUNCHER_CHANNEL'
/** Passed to the server's Node on its command line: V8 cannot shrink its young generation later. */
export const ORCAD_RUNTIME_V8_FLAG = '--max-semi-space-size=8'

// Equals FOREIGN_SQLITE_READER_ENTRY_FILENAME; that module is not loadable under type stripping.
export const ORCAD_FOREIGN_SQLITE_READER_ENTRY = 'foreign-sqlite-reader-entry.js'
/** Worker thread that runs workspace port detection's probe commands off the event loop. */
export const ORCAD_PORT_SCAN_COMMAND_WORKER_ENTRY = 'port-scan-command-worker-entry.js'
// Equals AI_VAULT_SERVICE_ENTRY_FILENAME: the forked child that lists agent sessions.
export const ORCAD_SESSION_SCANNER_SERVICE_ENTRY = 'session-scanner-service-entry.js'
/** Worker thread SessionSearchWorkerClient loads; without it remote session search is unavailable. */
export const ORCAD_SESSION_SEARCH_WORKER_ENTRY = 'session-search-worker-entry.js'
// Equals COMPUTER_SIDECAR_ENTRY_FILENAME, and the desktop's out/main entry name.
export const ORCAD_COMPUTER_SIDECAR_ENTRY = 'computer-sidecar.js'
/** Plain scripts, one copy for every target: each platform's sidecar runs only its own. */
export const ORCAD_COMPUTER_USE_RUNTIME_ARTIFACTS = [
  'computer-use-linux/runtime.py',
  'computer-use-windows/runtime.ps1'
] as const

// Kept here because build-orcad.mjs imports this manifest directly under Node type stripping.
export const ORCAD_RIPGREP_ARTIFACTS = [
  'ripgrep/linux-x64/rg',
  'ripgrep/linux-arm64/rg',
  'ripgrep/darwin-x64/rg',
  'ripgrep/darwin-arm64/rg',
  'ripgrep/win32-x64/rg.exe',
  'ripgrep/win32-arm64/rg.exe'
] as const

/** Only the target's own ripgrep ships; both libcs share one static build. */
export function orcadRipgrepArtifact(target: string): string {
  const [platform, arch] = target.split('-')
  const artifact = ORCAD_RIPGREP_ARTIFACTS.find((candidate) =>
    candidate.startsWith(`ripgrep/${platform}-${arch}/`)
  )
  if (!artifact) {
    throw new Error(`orcad ships no ripgrep for ${target}`)
  }
  return artifact
}

/** Packaging-only references; deployed slots still contain their own verified binary. */
export function orcadTemplatePackagedRipgrep(
  schemaVersion: number,
  target: string,
  reference: unknown
): string | null {
  if (reference === undefined) {
    return null
  }
  if (
    reference !== true ||
    (schemaVersion === 4 && target.startsWith('darwin-')) ||
    (schemaVersion !== 4 && schemaVersion !== 5 && schemaVersion !== 6)
  ) {
    throw new Error(`Invalid packaged ripgrep reference for ${target}`)
  }
  return orcadRipgrepArtifact(target)
}

export const ORCAD_RIPGREP_LICENSE_ARTIFACTS = [
  'ripgrep/licenses/JEMALLOC-COPYING',
  'ripgrep/licenses/LICENSE-MIT',
  'ripgrep/licenses/LLVM-LIBUNWIND-LICENSE.TXT',
  'ripgrep/licenses/MUSL-COPYRIGHT',
  'ripgrep/licenses/PCRE2-LICENCE.md',
  'ripgrep/licenses/README.md',
  'ripgrep/licenses/RUST-CRATE-NOTICES.txt',
  'ripgrep/licenses/SLJIT-LICENSE',
  'ripgrep/licenses/UNLICENSE'
] as const

/** `orca plugin types|test|check` read these from the CLI's app root, at their checkout paths. */
export const ORCAD_PLUGIN_AUTHORING_ARTIFACTS = [
  'declarative/orca.d.ts',
  'declarative/orca-components.d.ts',
  'declarative/orca-components-layout.d.ts',
  'declarative/orca-components-data.d.ts',
  'declarative/orca-runtime.mjs',
  'declarative/orca-testing.mjs',
  'declarative/orca-test-hooks.mjs',
  'declarative/orca-test-register.mjs',
  'types/orca-host.d.ts',
  'types/orca-frame.d.ts',
  'types/orca-worker.d.ts',
  'types/orca-services.d.ts',
  'types/orca-testing.d.ts'
].map((file) => `resources/plugins/${file}`)

/** The skill plugin native-chat agents load by path; mirrors resources/native-chat-visuals. */
export const ORCAD_NATIVE_CHAT_VISUALS_ARTIFACTS = [
  'native-chat-visuals/.claude-plugin/plugin.json',
  'native-chat-visuals/skills/orca-chat-visuals/SKILL.md'
] as const

/** Phones load this page via mobileWeb.bundle.*; its content-addressed assets are listed only in the manifest. */
export const ORCAD_MOBILE_WEB_DIR = 'out/mobile-web'
export const ORCAD_MOBILE_WEB_MANIFEST = `${ORCAD_MOBILE_WEB_DIR}/manifest.json`

// Mirrors manifest-contract ASSET_PATH_PATTERN; cannot import under type stripping.
const MOBILE_WEB_ASSET_PATH = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/

/** A bundle-relative asset path that stays inside the page directory. */
export function isOrcadMobileWebAssetPath(path: string): boolean {
  return (
    MOBILE_WEB_ASSET_PATH.test(path) &&
    !path.split('/').some((segment) => segment === '.' || segment === '..')
  )
}

/** Slot paths of every asset `manifestText` lists, their brotli copies and the host-only catalogs, sorted; throws rather than ship a partial page. */
export function orcadMobileWebAssetFilenames(manifestText: string): string[] {
  const manifest: unknown = JSON.parse(manifestText)
  const assets =
    manifest && typeof manifest === 'object' && 'assets' in manifest ? manifest.assets : undefined
  if (!Array.isArray(assets) || assets.length === 0) {
    throw new Error(`${ORCAD_MOBILE_WEB_MANIFEST} lists no assets`)
  }
  const catalogs =
    manifest && typeof manifest === 'object' && 'catalogs' in manifest ? manifest.catalogs : []
  if (!Array.isArray(catalogs)) {
    throw new Error(`${ORCAD_MOBILE_WEB_MANIFEST} catalogs is not a list`)
  }
  const app = manifest && typeof manifest === 'object' && 'app' in manifest ? manifest.app : null
  const appAssets = app && typeof app === 'object' && 'assets' in app ? app.assets : []
  if (!Array.isArray(appAssets)) {
    throw new Error(`${ORCAD_MOBILE_WEB_MANIFEST} app assets is not a list`)
  }
  const filenames = [...assets, ...appAssets, ...catalogs].flatMap((asset: unknown) => {
    const entry = asset && typeof asset === 'object' ? asset : {}
    const path = 'path' in entry ? entry.path : undefined
    if (typeof path !== 'string' || !isOrcadMobileWebAssetPath(path)) {
      throw new Error(`${ORCAD_MOBILE_WEB_MANIFEST} names an unsafe asset path: ${String(path)}`)
    }
    const slotPath = `${ORCAD_MOBILE_WEB_DIR}/${path}`
    // Compressed non-entrypoint assets ship only as .br; entrypoint stays raw for direct HTML checks.
    if ('brotliByteLength' in entry) {
      return path === 'index.html' ? [slotPath, `${slotPath}.br`] : [`${slotPath}.br`]
    }
    return [slotPath]
  })
  return filenames.sort(compareCodeUnits)
}

/** Code-unit order: page asset lists feed the install hash, so they must not depend on locale. */
export const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

export type OrcadArtifact = {
  filename: string
  /** Missing optional agent-browser means no headless browser, not a torn install; the remote probe must allow it. */
  optional?: boolean
}

export const ORCAD_ARTIFACTS: readonly OrcadArtifact[] = [
  { filename: ORCAD_CLI_ENTRY_FILENAME },
  { filename: ORCAD_CLI_PACKAGE_FILENAME },
  { filename: ORCAD_LAUNCHER_FILENAME },
  // Loaded by the launcher on the pinned Node; it verifies and starts the server.
  { filename: ORCAD_BOOT_FILENAME },
  { filename: ORCAD_SERVER_ENTRY_FILENAME },
  // Forked so a native @parcel/watcher fault kills the child, not the server.
  { filename: 'parcel-watcher-process-entry.js' },
  // Forked so PTYs outlive the runtime process; its absence makes every restart destructive.
  { filename: 'daemon-entry.js' },
  { filename: 'runtime-environment-store-worker-entry.js' },
  { filename: 'profile-state-writer-worker-entry.js' },
  { filename: 'profile-state-backup-worker-entry.js' },
  { filename: 'command-path-directory-worker-entry.js' },
  // Worker thread that reads other apps' SQLite (the OpenCode binder and history) off the event loop.
  { filename: ORCAD_FOREIGN_SQLITE_READER_ENTRY },
  { filename: 'journal-sql-worker-entry.js' },
  { filename: 'journal-sql-reader-entry.js' },
  // Terminal agent identity SQL runs in this worker thread, off the hook server's loop.
  { filename: 'agent-identity-worker-entry.js' },
  // Bot stores' SQL (items) runs in this worker thread, off the event loop.
  { filename: 'bots-db-worker-entry.js' },
  // Codex launch trust grants edit configs and the ownership ledger in this worker thread.
  { filename: 'codex-project-trust-worker-entry.js' },
  { filename: 'codex-history-disk-usage-worker-entry.js' },
  { filename: 'codex-account-copies-worker-entry.js' },
  // Routine GitHub cache saves commit in this worker thread, off the event loop.
  { filename: 'github-cache-writer-worker-entry.js' },
  { filename: 'codex-rollout-history-references-worker-entry.js' },
  // Orchestration read queries (connector worker activity) run in this worker thread, off the event loop.
  { filename: 'orchestration-reader-entry.js' },
  { filename: 'page-metadata-worker-entry.js' },
  { filename: ORCAD_PORT_SCAN_COMMAND_WORKER_ENTRY },
  // Forked so transcript parsing stays off the server's event loop.
  { filename: ORCAD_SESSION_SCANNER_SERVICE_ENTRY },
  // Forked so a stalled WSL UNC syscall can be killed without pinning libuv threads.
  { filename: 'wsl-transcript-fs-process-entry.js' },
  // Session search queries run in a worker thread, also off the event loop.
  { filename: ORCAD_SESSION_SEARCH_WORKER_ENTRY },
  // Account worker threads keep CLI probes and Claude setup off the event loop.
  { filename: 'worker-thread-child-process-entry.js' },
  { filename: 'speech-migration-worker-entry.js' },
  { filename: 'claude-profile-setup-worker-entry.js' },
  // Claude fork and rewind copy a transcript in a worker thread, off the event loop.
  { filename: 'claude-conversation-fork-worker-entry.js' },
  // Stats & Usage scans this host's agent transcripts in a worker thread, off the event loop.
  { filename: 'usage-scan-worker-entry.js' },
  { filename: 'workspace-space-scan-worker-entry.js' },
  // Dictation loads the recognizer named by orca serve (#31174).
  { filename: 'stt-worker.js' },
  // Reads a Drive PDF's text off the event loop for `orca drive read`.
  { filename: 'google-pdf-text-worker-entry.js' },
  { filename: ORCAD_PDF_CHARACTER_MAPS_FILENAME },
  // Lists sites with cookies in a source browser profile off the event loop.
  { filename: 'browser-cookie-source-sites-worker-entry.js' },
  // The forked computer sidecar finds platform runtimes beside itself (#31777).
  { filename: ORCAD_COMPUTER_SIDECAR_ENTRY },
  ...ORCAD_COMPUTER_USE_RUNTIME_ARTIFACTS.map((filename) => ({ filename })),
  // Target-specific even when the JavaScript bundle is shared across packaged slots.
  { filename: ORCAD_SERVER_TARGET_FILENAME },
  // orcad never depends on a host runtime or host-installed native module.
  { filename: ORCAD_NODE_RUNTIME_MARKER_FILENAME },
  { filename: ORCAD_PARCEL_WATCHER_ENTRY },
  { filename: ORCAD_PARCEL_WATCHER_NATIVE },
  { filename: ORCAD_EMOJI_SHORTCODE_DATASET },
  ...ORCAD_NODE_PTY_JS_ARTIFACTS.map((filename) => ({ filename })),
  ...ORCAD_RIPGREP_LICENSE_ARTIFACTS.map((filename) => ({ filename })),
  ...ORCAD_NATIVE_CHAT_VISUALS_ARTIFACTS.map((filename) => ({ filename })),
  ...ORCAD_PLUGIN_AUTHORING_ARTIFACTS.map((filename) => ({ filename })),
  // Missing page suppresses mobileWeb.bundle.v1, leaving paired phones without a page.
  { filename: ORCAD_MOBILE_WEB_MANIFEST }
]

/** Written after the artifacts, so it is never an input to its own hash. */
export const ORCAD_VERSION_FILENAME = '.version'
export const ORCAD_TEMPLATE_MANIFEST_FILENAME = 'orcad-template.json'
export const ORCAD_TEMPLATE_TARGETS_DIR = 'targets'

/** Written last by the installer; its absence means a torn install. */
export const ORCAD_INSTALL_COMPLETE_FILENAME = '.install-complete'

/** Slot files in hash order for <os>-<arch>[-<libc>]; mobileWebAssets comes from the slot’s own page manifest. */
export function orcadArtifactFilenames(
  target: string,
  mobileWebAssets: readonly string[]
): string[] {
  const platformFiles = isWindowsTarget(target)
    ? [
        ORCAD_WINDOWS_PROCESS_TREE_FILENAME,
        ORCAD_WINDOWS_SECURITY_FILENAME,
        ORCAD_WINDOWS_REGISTRY_FILENAME,
        ORCAD_WINDOWS_CLI_LAUNCHER_FILENAME
      ]
    : [
        ORCAD_PROVIDER_EXEC_FILENAME,
        ...(orcadTargetShipsTerminalHost(target) ? [ORCAD_TERMINAL_HOST_FILENAME] : []),
        ...(orcadTargetShipsWorktreeCowClone(target) ? [ORCAD_WORKTREE_COW_CLONE_FILENAME] : []),
        ...(orcadTargetShipsProcessQuery(target)
          ? [ORCAD_PROCESS_QUERY_FILENAME, ORCAD_PROCESS_QUERY_SHA256_FILENAME]
          : [])
      ]
  return [
    ...ORCAD_ARTIFACTS.filter((artifact) => !artifact.optional).map((a) => a.filename),
    ...orcadNodePtyNativeArtifacts(target),
    orcadRipgrepArtifact(target),
    ...platformFiles,
    ...mobileWebAssets
  ]
}

const TARGET_ONLY_ARTIFACTS = new Set([
  ORCAD_SERVER_TARGET_FILENAME,
  ORCAD_NODE_RUNTIME_MARKER_FILENAME,
  ORCAD_PARCEL_WATCHER_NATIVE
])

/** Files shared by every template target; the rest live under `targets/<target>/`. */
export const orcadTemplateCommonFilenames = (mobileWebAssets: readonly string[]): string[] => [
  ...ORCAD_ARTIFACTS.filter((a) => !a.optional && !TARGET_ONLY_ARTIFACTS.has(a.filename)).map(
    (a) => a.filename
  ),
  ...mobileWebAssets
]

/** Files stored under the template's `targets/<target>/`, at their slot-relative paths. */
export const orcadTemplateTargetFilenames = (target: string): string[] => {
  const common = new Set(orcadTemplateCommonFilenames([]))
  return orcadArtifactFilenames(target, []).filter((filename) => !common.has(filename))
}
