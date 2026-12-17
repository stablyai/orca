// Cache host-shipped sources and install guest overlays without binding the hook listener.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { getRelayOpenCodePluginPath, type PluginOverlayManager } from '../overlays/plugin-overlay'
import { resolveOpenCodeSourceConfigDir } from '../overlays/plugin-overlay-env'
import { resolveOpenCodeConfigDirectory } from '../../../shared/agent-launch/plugins/opencode/opencode-config-directory'
import { assertPluginSourceUnderByteCap } from './plugin-source-limit'
import {
  sanitizeWslHookInstanceKey,
  WSL_HOOK_RELAY_INSTANCE_ENV
} from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'

export type InstallPluginsResult = {
  installed: {
    opencodeStartupPrompt?: boolean
    opencode: boolean
    opencode2?: boolean
    pi: boolean
    omp: boolean
    primeAgent: boolean
    kimchi: boolean
  }
  overlayDirs: {
    claudeAgentView?: string
    claudeConfig?: string
    opencode?: string
    opencode2?: string
    pi?: string
    omp?: string
    kimchi?: string
  }
}

const MAX_GUEST_POLICY_BYTES = 4 * 1024 * 1024
const MAX_GUEST_DROP_IN_FILES = 64

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readGuestPolicyValue(filePath: string): boolean | undefined {
  try {
    const info = statSync(filePath)
    if (!info.isFile() || info.size > MAX_GUEST_POLICY_BYTES) {
      return undefined
    }
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
    if (!isPlainObject(parsed)) {
      return undefined
    }
    if (typeof parsed.disableSideloadFlags === 'boolean') {
      return parsed.disableSideloadFlags
    }
    if (
      isPlainObject(parsed.settings) &&
      typeof parsed.settings.disableSideloadFlags === 'boolean'
    ) {
      return parsed.settings.disableSideloadFlags
    }
    return undefined
  } catch {
    return undefined
  }
}

function isGuestClaudeSideloadRefused(env: NodeJS.ProcessEnv): boolean {
  const override = env.CLAUDE_CODE_MANAGED_SETTINGS_PATH?.trim()
  const managedFile =
    override && override.toLowerCase().endsWith('.json')
      ? override
      : join(override || '/etc/claude-code', 'managed-settings.json')
  const managedDir =
    override && override.toLowerCase().endsWith('.json')
      ? dirname(override)
      : override || '/etc/claude-code'
  let effective: boolean | undefined
  try {
    const dropInDir = join(managedDir, 'managed-settings.d')
    const entries = readdirSync(dropInDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .toReversed()
      .slice(0, MAX_GUEST_DROP_IN_FILES)
    for (const name of entries) {
      const next = readGuestPolicyValue(join(dropInDir, name))
      if (next !== undefined) {
        effective = next
        break
      }
    }
  } catch {
    // Missing or unreadable drop-in dir.
  }
  if (effective === undefined) {
    effective = readGuestPolicyValue(managedFile)
  }
  if (effective === true) {
    return true
  }
  const configDir = env.CLAUDE_CONFIG_DIR?.trim() || (env.HOME ? join(env.HOME, '.claude') : '')
  return configDir ? readGuestPolicyValue(join(configDir, 'remote-settings.json')) === true : false
}

export type InstallPluginsHandler = (params: Record<string, unknown>) => InstallPluginsResult

// OpenCode replaces its default config root when OPENCODE_CONFIG_DIR is set,
// so mirror the default root into the guest overlay as well as explicit paths.
export function createInstallPluginsHandler(
  pluginOverlay: PluginOverlayManager,
  env: NodeJS.ProcessEnv
): InstallPluginsHandler {
  // Rebuild only changed sources: repeat installs share an instance overlay that running/spawning agents may already use.
  let materialized: { source: string; sourceDir: string | undefined; dir: string } | null = null
  let materialized2: { source: string; sourceDir: string | undefined; dir: string } | null = null

  return (params) => {
    const claudeAgentView = params.claudeAgentViewSource
    assertPluginSourceUnderByteCap('claudeAgentViewSource', claudeAgentView)
    const startupPrompt = params.opencodeStartupPromptSource
    const opencode = params.opencodePluginSource
    const opencode2 = params.opencode2PluginSource
    const pi = params.piExtensionSource
    const omp = params.ompExtensionSource
    const primeAgent = params.primeAgentExtensionSource
    const kimchi = params.kimchiExtensionSource
    const kimchiPrefill = params.kimchiPrefillExtensionSource
    // Why: bound per-source bytes so a buggy/hostile host can't OOM the guest relay.
    assertPluginSourceUnderByteCap('opencodeStartupPromptSource', startupPrompt)
    assertPluginSourceUnderByteCap('opencodePluginSource', opencode)
    assertPluginSourceUnderByteCap('opencode2PluginSource', opencode2)
    assertPluginSourceUnderByteCap('piExtensionSource', pi)
    assertPluginSourceUnderByteCap('ompExtensionSource', omp)
    assertPluginSourceUnderByteCap('primeAgentExtensionSource', primeAgent)
    assertPluginSourceUnderByteCap('kimchiExtensionSource', kimchi)
    assertPluginSourceUnderByteCap('kimchiPrefillExtensionSource', kimchiPrefill)
    pluginOverlay.setSources({
      ...(typeof claudeAgentView === 'string' ? { claudeAgentViewSource: claudeAgentView } : {}),
      opencodeStartupPromptSource: typeof startupPrompt === 'string' ? startupPrompt : undefined,
      opencodePluginSource: typeof opencode === 'string' ? opencode : undefined,
      opencode2PluginSource: typeof opencode2 === 'string' ? opencode2 : undefined,
      piExtensionSource: typeof pi === 'string' ? pi : undefined,
      ompExtensionSource: typeof omp === 'string' ? omp : undefined,
      primeAgentExtensionSource: typeof primeAgent === 'string' ? primeAgent : undefined,
      kimchiExtensionSource: typeof kimchi === 'string' ? kimchi : undefined,
      kimchiPrefillExtensionSource: typeof kimchiPrefill === 'string' ? kimchiPrefill : undefined
    })
    let opencodeDir: string | undefined
    const launchKind =
      params.launchKind === 'pi' || params.launchKind === 'omp' || params.launchKind === 'kimchi'
        ? params.launchKind
        : undefined
    let piDir: string | undefined
    let ompDir: string | undefined
    let kimchiDir: string | undefined
    if (pluginOverlay.hasOpenCodeSource()) {
      // An omitted source leaves the manager's cache untouched, so it counts as unchanged.
      const incoming = typeof opencode === 'string' ? opencode : null
      // Include the resolved source dir in the cache key; shell-startup lookup is memoized.
      const sourceDir =
        resolveOpenCodeSourceConfigDir(env as Record<string, string>, env.SHELL) ??
        resolveOpenCodeConfigDirectory(env as Record<string, string>, env.HOME)
      const existingSourceDir = sourceDir && existsSync(sourceDir) ? sourceDir : undefined
      const cached = materialized
      if (
        cached &&
        (incoming === null || incoming === cached.source) &&
        existingSourceDir === cached.sourceDir &&
        // Why: the dir surviving a failed rebuild proves nothing — the plugin does.
        existsSync(getRelayOpenCodePluginPath(cached.dir))
      ) {
        opencodeDir = cached.dir
      } else {
        const overlayId =
          sanitizeWslHookInstanceKey(env[WSL_HOOK_RELAY_INSTANCE_ENV]) ?? 'wsl-opencode'
        // Write failure falls back to guest config without status; never pass a Windows overlay path into WSL.
        opencodeDir = pluginOverlay.materializeOpenCode(overlayId, existingSourceDir) ?? undefined
        materialized =
          opencodeDir && incoming !== null
            ? { source: incoming, sourceDir: existingSourceDir, dir: opencodeDir }
            : null
      }
    }
    let opencode2Dir: string | undefined
    if (pluginOverlay.hasOpenCode2Source()) {
      const incoming = typeof opencode2 === 'string' ? opencode2 : null
      const sourceDir =
        resolveOpenCodeSourceConfigDir(env as Record<string, string>, env.SHELL) ??
        resolveOpenCodeConfigDirectory(env as Record<string, string>, env.HOME)
      const existingSourceDir = sourceDir && existsSync(sourceDir) ? sourceDir : undefined
      const cached = materialized2
      if (
        cached &&
        (incoming === null || incoming === cached.source) &&
        existingSourceDir === cached.sourceDir &&
        existsSync(getRelayOpenCodePluginPath(cached.dir, 'opencode2'))
      ) {
        opencode2Dir = cached.dir
      } else {
        const overlayId =
          sanitizeWslHookInstanceKey(env[WSL_HOOK_RELAY_INSTANCE_ENV]) ?? 'wsl-opencode2'
        opencode2Dir = pluginOverlay.materializeOpenCode2(overlayId, existingSourceDir) ?? undefined
        materialized2 =
          opencode2Dir && incoming !== null
            ? { source: incoming, sourceDir: existingSourceDir, dir: opencode2Dir }
            : null
      }
    }
    // Materialize only the explicitly requested agent. Bare shells must not create
    // ~/.pi/agent or ~/.omp/agent (#10196).
    if (launchKind) {
      const source = launchKind === 'pi' ? pi : launchKind === 'omp' ? omp : kimchi
      if (typeof source === 'string') {
        const result = pluginOverlay.materializePi(`wsl-${launchKind}`, undefined, launchKind, {
          materializeDefaultHome: true
        })
        if (launchKind === 'pi') {
          piDir = result?.sourceAgentDir
        } else if (launchKind === 'omp') {
          ompDir = result?.statusExtensionPath
        } else {
          kimchiDir = result?.sourceAgentDir
        }
      }
    }
    const promptConfigDirs = [opencodeDir, opencode2Dir].filter(
      (dir): dir is string => typeof dir === 'string'
    )
    if (promptConfigDirs.length === 0) {
      promptConfigDirs.push(
        resolveOpenCodeSourceConfigDir(
          Object.fromEntries(
            Object.entries(env).flatMap(([key, value]) =>
              typeof value === 'string' ? [[key, value]] : []
            )
          ),
          env.SHELL
        ) ?? resolveOpenCodeConfigDirectory(env, env.HOME)
      )
    }
    const promptInstallResults = promptConfigDirs.map((dir) =>
      pluginOverlay.installOpenCodeStartupPromptPlugin(env, dir)
    )
    const startupPromptInstalled = promptInstallResults.every(Boolean)
    const claude = isGuestClaudeSideloadRefused(env)
      ? null
      : pluginOverlay.claudeAgentView.materialize(
          env[WSL_HOOK_RELAY_INSTANCE_ENV] ?? 'wsl-claude',
          env.CLAUDE_CONFIG_DIR
        )
    return {
      installed: {
        opencodeStartupPrompt: startupPromptInstalled,
        opencode: pluginOverlay.hasOpenCodeSource(),
        opencode2: pluginOverlay.hasOpenCode2Source(),
        pi: pluginOverlay.hasPiSource('pi'),
        omp: pluginOverlay.hasPiSource('omp'),
        primeAgent: pluginOverlay.hasPiSource('prime-agent'),
        kimchi: pluginOverlay.hasPiSource('kimchi')
      },
      overlayDirs: {
        ...(claude ? { claudeAgentView: claude.pluginDir, claudeConfig: claude.configDir } : {}),
        ...(opencodeDir ? { opencode: opencodeDir } : {}),
        ...(opencode2Dir ? { opencode2: opencode2Dir } : {}),
        ...(piDir ? { pi: piDir } : {}),
        ...(ompDir ? { omp: ompDir } : {}),
        ...(kimchiDir ? { kimchi: kimchiDir } : {})
      }
    }
  }
}
