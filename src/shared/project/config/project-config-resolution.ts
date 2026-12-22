import type {
  ProjectAgentDefaults,
  ProjectConfig,
  ProjectConfigSource,
  ProjectMcpServerEntry,
  ProjectMcpServerOverride,
  ProjectSecretDeclaration
} from '../project-config-types'

export type ProjectConfigLayerInputs = {
  builtIn?: ProjectConfig
  orcaYaml?: ProjectConfig
  hostDefaults?: ProjectConfig
  projectOverride?: ProjectConfig
}

export type ResolvedProjectConfigSources = {
  mcpServers: Record<string, ProjectConfigSource>
  disabledSkills: Record<string, ProjectConfigSource>
  agentDefaults: Partial<Record<keyof ProjectAgentDefaults, ProjectConfigSource>>
  agentCwd?: ProjectConfigSource
  instructionsPath?: ProjectConfigSource
  secretDeclarations: Record<string, ProjectConfigSource>
}

export type ResolvedProjectConfig = {
  effective: {
    mcpServers: Record<string, ProjectMcpServerOverride>
    disabledSkills: Record<string, boolean>
    agentDefaults: ProjectAgentDefaults
    agentCwd?: string
    instructionsPath?: string
    secretDeclarations: ProjectSecretDeclaration[]
  }
  sources: ResolvedProjectConfigSources
}

const ORDERED_LAYERS: readonly {
  key: keyof ProjectConfigLayerInputs
  source: ProjectConfigSource
}[] = [
  { key: 'builtIn', source: 'default' },
  { key: 'orcaYaml', source: 'orca.yaml' },
  { key: 'hostDefaults', source: 'host' },
  { key: 'projectOverride', source: 'project' }
]

function mergeMcpEntry(
  base: ProjectMcpServerOverride | undefined,
  entry: ProjectMcpServerEntry
): ProjectMcpServerOverride {
  if (typeof entry === 'boolean') {
    return { ...base, enabled: entry }
  }
  return {
    ...base,
    ...entry,
    ...(entry.args ? { args: [...entry.args] } : {}),
    ...(entry.envVarNames ? { envVarNames: [...entry.envVarNames] } : {})
  }
}

/** Resolve ProjectConfig across the 4-tier inheritance chain (project > host > orca.yaml > default),
 * using sparse per-name merges for collections so project overrides never clobber future host additions. */
export function resolveProjectConfig(inputs: ProjectConfigLayerInputs): ResolvedProjectConfig {
  const mcpServers: Record<string, ProjectMcpServerOverride> = {}
  const mcpServerSources: Record<string, ProjectConfigSource> = {}
  const disabledSkills: Record<string, boolean> = {}
  const disabledSkillSources: Record<string, ProjectConfigSource> = {}
  const agentDefaults: ProjectAgentDefaults = {}
  const agentDefaultSources: Partial<Record<keyof ProjectAgentDefaults, ProjectConfigSource>> = {}
  let agentCwd: string | undefined
  let agentCwdSource: ProjectConfigSource | undefined
  let instructionsPath: string | undefined
  let instructionsPathSource: ProjectConfigSource | undefined
  const secretDeclMap = new Map<string, ProjectSecretDeclaration>()
  const secretDeclSources: Record<string, ProjectConfigSource> = {}

  for (const { key, source } of ORDERED_LAYERS) {
    const layer = inputs[key]
    if (!layer) {
      continue
    }

    if (layer.mcpServers) {
      for (const [name, entry] of Object.entries(layer.mcpServers)) {
        if (entry === undefined) {
          continue
        }
        mcpServers[name] = mergeMcpEntry(mcpServers[name], entry)
        mcpServerSources[name] = source
      }
    }

    if (layer.disabledSkills) {
      for (const [skillName, disabled] of Object.entries(layer.disabledSkills)) {
        if (typeof disabled !== 'boolean') {
          continue
        }
        disabledSkills[skillName] = disabled
        disabledSkillSources[skillName] = source
      }
    }

    if (layer.agentDefaults) {
      const fields: readonly (keyof ProjectAgentDefaults)[] = [
        'agent',
        'model',
        'effort',
        'permissionMode'
      ]
      for (const field of fields) {
        const value = layer.agentDefaults[field]
        if (typeof value === 'string' && value.trim().length > 0) {
          agentDefaults[field] = value.trim()
          agentDefaultSources[field] = source
        }
      }
    }

    if (typeof layer.agentCwd === 'string') {
      const trimmedAgentCwd = layer.agentCwd.trim()
      if (trimmedAgentCwd.length > 0) {
        agentCwd = trimmedAgentCwd
        agentCwdSource = source
      } else {
        agentCwd = undefined
        agentCwdSource = undefined
      }
    }

    if (typeof layer.instructionsPath === 'string' && layer.instructionsPath.trim().length > 0) {
      instructionsPath = layer.instructionsPath.trim()
      instructionsPathSource = source
    }

    if (Array.isArray(layer.secretDeclarations)) {
      for (const decl of layer.secretDeclarations) {
        const name = decl.name.trim()
        if (!name) {
          continue
        }
        const existing = secretDeclMap.get(name)
        secretDeclMap.set(name, {
          ...existing,
          ...decl,
          name
        })
        secretDeclSources[name] = source
      }
    }
  }

  return {
    effective: {
      mcpServers,
      disabledSkills,
      agentDefaults,
      ...(agentCwd ? { agentCwd } : {}),
      ...(instructionsPath ? { instructionsPath } : {}),
      secretDeclarations: [...secretDeclMap.values()]
    },
    sources: {
      mcpServers: mcpServerSources,
      disabledSkills: disabledSkillSources,
      agentDefaults: agentDefaultSources,
      ...(agentCwdSource ? { agentCwd: agentCwdSource } : {}),
      ...(instructionsPathSource ? { instructionsPath: instructionsPathSource } : {}),
      secretDeclarations: secretDeclSources
    }
  }
}
