import {
  WSL_REUSABLE_PLUGINS,
  type WslReusablePlugin
} from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { readInstalledOmp, readInstalledOpenCode } from './wsl-installed-plugin'
import type { PluginSources, MaterializePiResult } from '../installation/plugin-sources'
import { RelayClaudeAgentViewPlugin } from './claude-agent-view-plugin'
import { refreshOpenCodeOverlay } from '../../../shared/agent-launch/plugins/opencode/opencode-overlay-refresh'
import { mirrorOpenCodeConfig } from '../opencode/opencode-overlay-mirror'
import { resolveOpenCodeSourceConfigDir } from './plugin-overlay-env'
import {
  writeOpenCodeStartupPromptPlugin,
  OPENCODE_STARTUP_PROMPT_PLUGIN_DIRECTORY
} from '../../../shared/agent-launch/plugins/opencode/opencode-startup-prompt-install'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { materializeOmpFreshConfig } from '../../../shared/agent-launch/startup/omp-fresh-config'
// Install remotely because host paths and Electron services are unavailable to the relay.
// Receive plugin source at session-ready: relay and desktop update independently, so bundled copies could stay stale.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { assertPluginSourceUnderByteCap } from '../installation/plugin-source-limit'
import { writeOverlayOpenCodePluginAtomically } from '../../../shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { safeRemoveOverlay } from '../../../main/pty/scrollback/overlay-mirror'
import type { PiAgentKind } from '../../../shared/agent-launch/catalog/pi-agent-kind'
import {
  installOpenCodePluginInCanonicalConfig,
  isRelayOpenCodeOverlayPath,
  type OpenCodeAgent
} from '../opencode/opencode-canonical-config'
import { writeRelayOmpStatusExtension } from './omp-status-extension'
import {
  openCodeTuiPluginDirName,
  writeOpenCodeTuiPlugin
} from '../../../shared/agent-launch/plugins/opencode/opencode-tui-plugin-install'
import { errorMessage } from '../../../shared/errors/error-message'
type LegacyOverlayAgentKind = Exclude<PiAgentKind, 'prime-agent'>
const RELAY_HOOKS_DIR = '.orca-relay'
const OPENCODE_OVERLAY_SUBDIR = 'opencode-overlays'
const OPENCODE2_OVERLAY_SUBDIR = 'opencode2-overlays'
const PI_OVERLAY_SUBDIR_BY_KIND: Record<LegacyOverlayAgentKind, string> = {
  pi: 'pi-overlays',
  omp: 'omp-overlays'
}
const OPENCODE_PLUGIN_FILE = 'orca-opencode-status.js'
const OPENCODE2_PLUGIN_FILE = 'orca-opencode2-status.js'
// Orca's own entries (either major, file and TUI copy) are never mirrored from user config.
const ORCA_OPENCODE_PLUGIN_ENTRIES = new Set([
  OPENCODE_STARTUP_PROMPT_PLUGIN_DIRECTORY,
  ...[OPENCODE_PLUGIN_FILE, OPENCODE2_PLUGIN_FILE].flatMap((f) => [f, openCodeTuiPluginDirName(f)])
])
const PI_EXTENSION_FILE = 'orca-agent-status.ts'
const PI_AGENT_SUBDIR = 'agent'
const OMP_MANAGED_STATUS_EXTENSION_DIR = 'omp-managed-status-extension'
// Bare OMP uses relay-managed status without creating ~/.omp; match the local installer.
const ORCA_MANAGED_EXTENSION_MARKER = '@orca-managed-pi-extension'
function withOrcaManagedPiExtensionMarker(source: string): string {
  return source.includes(ORCA_MANAGED_EXTENSION_MARKER)
    ? source
    : `// ${ORCA_MANAGED_EXTENSION_MARKER}\n${source}`
}
// Select source by launching agent, never disk presence; Pi and OMP share an env key but use different homes.
const PI_AGENT_HOME_DIR_NAME: Record<PiAgentKind, string> = {
  pi: '.pi',
  omp: '.omp',
  'prime-agent': '.prime'
}
function safeDirName(input: string): string {
  // Hash pane keys into portable directory names because embedded tab ids can contain unsafe characters.
  return createHash('sha256').update(input).digest('hex').slice(0, 32)
}
function isUsableId(id: string): boolean {
  return typeof id === 'string' && id.length > 0 && id.length <= 1024
}
// Check the plugin file, not its directory: a failed rebuild can leave an unusable empty overlay.
export function getRelayOpenCodePluginPath(
  overlayDir: string,
  agent: 'opencode' | 'opencode2' = 'opencode'
): string {
  return join(
    overlayDir,
    'plugins',
    agent === 'opencode2' ? OPENCODE2_PLUGIN_FILE : OPENCODE_PLUGIN_FILE
  )
}
export class PluginOverlayManager {
  readonly claudeAgentView: RelayClaudeAgentViewPlugin
  private opencodeStartupPromptSource: string | null = null
  private opencodePluginSource: string | null = null
  private opencode2PluginSource: string | null = null
  private piExtensionSources: Record<PiAgentKind, string | null> = {
    pi: null,
    omp: null,
    'prime-agent': null
  }
  private homeDir: string
  private opencodeRoot: string
  private opencode2Root: string
  private piRoots: Record<LegacyOverlayAgentKind, string>
  constructor(opts?: { homeDir?: string }) {
    const home = opts?.homeDir ?? homedir()
    this.homeDir = home
    this.claudeAgentView = new RelayClaudeAgentViewPlugin(home)
    this.opencodeRoot = join(home, RELAY_HOOKS_DIR, OPENCODE_OVERLAY_SUBDIR)
    this.opencode2Root = join(home, RELAY_HOOKS_DIR, OPENCODE2_OVERLAY_SUBDIR)
    this.piRoots = {
      pi: join(home, RELAY_HOOKS_DIR, PI_OVERLAY_SUBDIR_BY_KIND.pi),
      omp: join(home, RELAY_HOOKS_DIR, PI_OVERLAY_SUBDIR_BY_KIND.omp)
    }
  }
  // Refresh cached source for future PTYs; running agents retain the source they loaded at startup.
  setSources(sources: PluginSources): void {
    this.claudeAgentView.setSource(sources.claudeAgentViewSource)
    if (typeof sources.opencodeStartupPromptSource === 'string') {
      this.opencodeStartupPromptSource = sources.opencodeStartupPromptSource
    }
    if (typeof sources.opencodePluginSource === 'string') {
      this.opencodePluginSource = sources.opencodePluginSource
    }
    if (typeof sources.opencode2PluginSource === 'string') {
      this.opencode2PluginSource = sources.opencode2PluginSource
    }
    if (typeof sources.piExtensionSource === 'string') {
      this.piExtensionSources.pi = withOrcaManagedPiExtensionMarker(sources.piExtensionSource)
    }
    if (typeof sources.ompExtensionSource === 'string') {
      this.piExtensionSources.omp = withOrcaManagedPiExtensionMarker(sources.ompExtensionSource)
    }
    if (typeof sources.primeAgentExtensionSource === 'string') {
      this.piExtensionSources['prime-agent'] = withOrcaManagedPiExtensionMarker(
        sources.primeAgentExtensionSource
      )
    }
  }
  hasOpenCodeSource(agent: 'opencode' | 'opencode2' = 'opencode'): boolean {
    return Boolean(agent === 'opencode2' ? this.opencode2PluginSource : this.opencodePluginSource)
  }
  hasPiSource(kind?: PiAgentKind): boolean {
    if (kind) {
      return this.getPiExtensionSource(kind) !== null
    }
    return Object.values(this.piExtensionSources).some((source) => source !== null)
  }
  private getPiExtensionSource(kind: PiAgentKind): string | null {
    const source = this.piExtensionSources[kind]
    return source ?? (kind === 'omp' ? this.piExtensionSources.pi : null)
  }
  private writeOpenCodePlugin(overlayDir: string, pluginFileName: string, source: string): void {
    const pluginsDir = join(overlayDir, 'plugins')
    mkdirSync(pluginsDir, { recursive: true })
    const pluginPath = join(pluginsDir, pluginFileName)
    writeOpenCodeTuiPlugin(pluginsDir, pluginFileName, source, 'overlay')
    writeOverlayOpenCodePluginAtomically(pluginPath, source)
  }

  private installedWslPlugin(instanceKey: string, agent: WslReusablePlugin) {
    try {
      if (agent === 'omp') {
        const file = join(this.getDefaultPiAgentDir('omp'), 'extensions', PI_EXTENSION_FILE)
        return readInstalledOmp(this.homeDir, file, `// ${ORCA_MANAGED_EXTENSION_MARKER}\n`)
      }
      const root = agent === 'opencode' ? this.opencodeRoot : this.opencode2Root
      const dir = join(root, safeDirName(instanceKey))
      const file = getRelayOpenCodePluginPath(dir, agent)
      return readInstalledOpenCode(this.homeDir, file, agent, (tuiEntry, current) => {
        const env = process.env
        const source =
          resolveOpenCodeSourceConfigDir(env, env.SHELL) ??
          resolveOpenCodeConfigDirectory(env, this.homeDir)
        return refreshOpenCodeOverlay({
          sourceDir: source,
          overlayDir: dir,
          excludedPluginEntries: ORCA_OPENCODE_PLUGIN_ENTRIES,
          tuiEntry,
          current
        })
      })
    } catch {
      return undefined
    }
  }

  installedWslPlugins(instanceKey: string) {
    const plugins: Partial<Record<WslReusablePlugin, string>> = {}
    for (const agent of WSL_REUSABLE_PLUGINS) {
      const plugin = this.installedWslPlugin(instanceKey, agent)
      if (plugin) {
        plugins[agent] = plugin.hash
      }
    }
    return plugins
  }

  async refreshInstalledWslPlugin(
    instanceKey: string,
    params: Record<string, unknown>
  ): Promise<boolean> {
    const agent = WSL_REUSABLE_PLUGINS.find((name) => name === params.agent)
    const source = params.source
    if (!agent || (source !== undefined && (typeof source !== 'string' || !source))) {
      return false
    }
    assertPluginSourceUnderByteCap('source', source)
    const plugin = this.installedWslPlugin(instanceKey, agent)
    return !!plugin && plugin.hash === params.previous && plugin.refresh(source)
  }

  // Materialize the pane’s overlay; missing source/write failure returns null so the CLI can run without status reporting.
  materializeOpenCode(
    id: string,
    existingConfigDir?: string,
    agent: 'opencode' | 'opencode2' = 'opencode'
  ): string | null {
    const source = agent === 'opencode2' ? this.opencode2PluginSource : this.opencodePluginSource
    if ((!source && !this.opencodeStartupPromptSource) || !isUsableId(id)) {
      return null
    }
    const pluginFileName = agent === 'opencode2' ? OPENCODE2_PLUGIN_FILE : OPENCODE_PLUGIN_FILE
    const root = agent === 'opencode2' ? this.opencode2Root : this.opencodeRoot
    const dir = join(root, safeDirName(id))
    try {
      safeRemoveOverlay(dir, root)
      mkdirSync(dir, { recursive: true })
      if (existingConfigDir) {
        if (!existsSync(existingConfigDir)) {
          return null
        }
        // Mirror the remote user config before adding Orca: replacing OpenCode’s single config root must not hide auth/models/keybinds/plugins.
        mirrorOpenCodeConfig(existingConfigDir, dir, ORCA_OPENCODE_PLUGIN_ENTRIES)
      }
      if (source) {
        this.writeOpenCodePlugin(dir, pluginFileName, source)
      }
      if (this.opencodeStartupPromptSource) {
        writeOpenCodeStartupPromptPlugin(dir, this.opencodeStartupPromptSource, 'overlay')
      }
      return dir
    } catch (err) {
      process.stderr.write(
        `[plugin-overlay] failed to materialize OpenCode overlay: ${errorMessage(err)}\n`
      )
      return null
    }
  }

  installOpenCodeStartupPromptPlugin(
    environment: NodeJS.ProcessEnv | Record<string, string>,
    configDir?: string
  ): boolean {
    if (!this.opencodeStartupPromptSource) {
      return false
    }
    try {
      writeOpenCodeStartupPromptPlugin(
        configDir ??
          environment.OPENCODE_CONFIG_DIR ??
          resolveOpenCodeConfigDirectory(environment, this.homeDir),
        this.opencodeStartupPromptSource
      )
      return true
    } catch (error) {
      process.stderr.write(
        `[plugin-overlay] failed to install OpenCode startup prompt: ${errorMessage(error)}\n`
      )
      return false
    }
  }

  hasOpenCode2Source(): boolean {
    return this.hasOpenCodeSource('opencode2')
  }

  /** Install into OpenCode's normal global config root without changing its environment. */
  installOpenCodePlugin(
    agent: OpenCodeAgent,
    environment: NodeJS.ProcessEnv | Record<string, string>
  ): boolean {
    const source = agent === 'opencode2' ? this.opencode2PluginSource : this.opencodePluginSource
    return source
      ? installOpenCodePluginInCanonicalConfig(source, agent, environment, this.homeDir)
      : false
  }

  isRelayOverlayPath(path: string): boolean {
    return isRelayOpenCodeOverlayPath(path, this.homeDir)
  }

  materializeOpenCode2(id: string, existingConfigDir?: string): string | null {
    return this.materializeOpenCode(id, existingConfigDir, 'opencode2')
  }

  private getDefaultPiAgentDir(kind: PiAgentKind, configDirName?: string): string {
    const root =
      kind === 'omp' ? configDirName || PI_AGENT_HOME_DIR_NAME.omp : PI_AGENT_HOME_DIR_NAME[kind]
    return join(this.homeDir, root, PI_AGENT_SUBDIR)
  }

  private canOverwritePiExtension(path: string): boolean {
    try {
      return readFileSync(path, 'utf8').includes(ORCA_MANAGED_EXTENSION_MARKER)
    } catch {
      return true
    }
  }

  materializeOmpFreshConfig(): string {
    return materializeOmpFreshConfig(
      join(this.homeDir, RELAY_HOOKS_DIR, OMP_MANAGED_STATUS_EXTENSION_DIR)
    )
  }

  /** Install status into the selected Pi-compatible agent home. */
  materializePi(
    id: string,
    existingAgentDir?: string,
    kind: PiAgentKind = 'pi',
    options?: { materializeDefaultHome?: boolean; configDirName?: string }
  ): MaterializePiResult | null {
    const extensionSource = this.getPiExtensionSource(kind)
    if (!extensionSource || !isUsableId(id)) {
      return null
    }
    try {
      const sourceAgentDir =
        existingAgentDir ?? this.getDefaultPiAgentDir(kind, options?.configDirName)
      if (existingAgentDir && !existsSync(existingAgentDir)) {
        return null
      }
      const materializeDefaultHome = options?.materializeDefaultHome !== false
      if (!existingAgentDir && !existsSync(sourceAgentDir) && !materializeDefaultHome) {
        // Why: match local titlebar-extension-service bare-shell OMP policy —
        // status wrapper only, never mkdir ~/.omp for unused agents.
        if (kind === 'omp') {
          const statusExtensionPath = writeRelayOmpStatusExtension(this.homeDir, extensionSource)
          return statusExtensionPath ? { statusExtensionPath } : null
        }
        return null
      }
      const extensionsDir = join(sourceAgentDir, 'extensions')
      mkdirSync(extensionsDir, { recursive: true })
      const extensionPath = join(extensionsDir, PI_EXTENSION_FILE)
      if (!this.canOverwritePiExtension(extensionPath)) {
        return null
      }
      writeFileSync(extensionPath, extensionSource)
      return {
        sourceAgentDir,
        statusExtensionPath: extensionPath
      }
    } catch (err) {
      process.stderr.write(
        `[plugin-overlay] failed to install ${kind} extension: ${errorMessage(err)}\n`
      )
      return null
    }
  }

  clearOverlay(id: string): void {
    if (!isUsableId(id)) {
      return
    }
    const safe = safeDirName(id)
    for (const root of [this.opencodeRoot, this.opencode2Root, ...Object.values(this.piRoots)]) {
      try {
        safeRemoveOverlay(join(root, safe), root)
      } catch (err) {
        process.stderr.write(
          `[plugin-overlay] failed to remove overlay dir ${join(root, safe)}: ${errorMessage(err)}\n`
        )
      }
    }
  }
}
