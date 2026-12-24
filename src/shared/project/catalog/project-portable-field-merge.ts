import type { Project, ProjectConfig } from '../project-types'
import { mergeCatalogUpdatedAt } from '../host-setup/project-host-setup-projection'

function pickNewerPortableField<T>(
  baseValue: T | undefined,
  overlayValue: T | undefined,
  baseConfigUpdatedAt: number,
  overlayConfigUpdatedAt: number
): T | undefined {
  if (baseValue === undefined) {
    return overlayValue
  }
  if (overlayValue === undefined) {
    return baseValue
  }
  return overlayConfigUpdatedAt >= baseConfigUpdatedAt ? overlayValue : baseValue
}

function mergeProjectConfigFieldWise(
  base: ProjectConfig | undefined,
  overlay: ProjectConfig | undefined,
  baseAt: number,
  overlayAt: number
): ProjectConfig | undefined {
  if (!base) {
    return overlay
  }
  if (!overlay) {
    return base
  }
  const merged: ProjectConfig = {}
  const mcpServers = pickNewerPortableField(base.mcpServers, overlay.mcpServers, baseAt, overlayAt)
  const disabledSkills = pickNewerPortableField(
    base.disabledSkills,
    overlay.disabledSkills,
    baseAt,
    overlayAt
  )
  const agentDefaults = pickNewerPortableField(
    base.agentDefaults,
    overlay.agentDefaults,
    baseAt,
    overlayAt
  )
  const instructionsPath = pickNewerPortableField(
    base.instructionsPath,
    overlay.instructionsPath,
    baseAt,
    overlayAt
  )
  const envVars = pickNewerPortableField(base.envVars, overlay.envVars, baseAt, overlayAt)
  const secretDeclarations = pickNewerPortableField(
    base.secretDeclarations,
    overlay.secretDeclarations,
    baseAt,
    overlayAt
  )
  const secretConnectors = pickNewerPortableField(
    base.secretConnectors,
    overlay.secretConnectors,
    baseAt,
    overlayAt
  )
  if (mcpServers !== undefined) {
    merged.mcpServers = mcpServers
  }
  if (disabledSkills !== undefined) {
    merged.disabledSkills = disabledSkills
  }
  if (agentDefaults !== undefined) {
    merged.agentDefaults = agentDefaults
  }
  if (instructionsPath !== undefined) {
    merged.instructionsPath = instructionsPath
  }
  if (envVars !== undefined) {
    merged.envVars = envVars
  }
  if (secretDeclarations !== undefined) {
    merged.secretDeclarations = secretDeclarations
  }
  if (secretConnectors !== undefined) {
    merged.secretConnectors = secretConnectors
  }
  return Object.keys(merged).length > 0 ? merged : undefined
}

function mergeProjectMembersPreservingHostBindings(
  baseMembers: Project['members'],
  overlayMembers: Project['members'],
  baseAt: number,
  overlayAt: number
): Project['members'] {
  const winning = pickNewerPortableField(baseMembers, overlayMembers, baseAt, overlayAt)
  if (!winning) {
    return winning
  }
  const fallback = winning === overlayMembers ? baseMembers : overlayMembers
  if (!fallback || fallback.length === 0) {
    return winning
  }
  const fallbackById = new Map(
    fallback
      .filter((member) => member.sourcePath && member.sourceHostId)
      .map((member) => [member.id, member] as const)
  )
  if (fallbackById.size === 0) {
    return winning
  }
  return winning.map((member) => {
    if (member.sourcePath || member.sourceHostId) {
      return member
    }
    const prior = fallbackById.get(member.id)
    return prior
      ? { ...member, sourcePath: prior.sourcePath, sourceHostId: prior.sourceHostId }
      : member
  })
}

/** Tags that a host omits carry no tag-edit evidence, so they never win and never lend their timestamp. */
function mergeProjectTags(
  base: Project,
  overlay: Project
): { tags: string[]; at: number } | undefined {
  const baseTags =
    base.tags === undefined
      ? undefined
      : { tags: base.tags, at: base.tagsUpdatedAt ?? base.configUpdatedAt ?? 0 }
  const overlayTags =
    overlay.tags === undefined
      ? undefined
      : { tags: overlay.tags, at: overlay.tagsUpdatedAt ?? overlay.configUpdatedAt ?? 0 }
  if (baseTags === undefined) {
    return overlayTags
  }
  if (overlayTags === undefined) {
    return baseTags
  }
  return overlayTags.at >= baseTags.at ? overlayTags : baseTags
}

/** Merge user-authored portable fields by `configUpdatedAt` so stale hosts never clobber newer edits. */
export function applyPortableProjectFieldMerge(
  target: Project,
  base: Project,
  overlay: Project
): void {
  const baseAt = base.configUpdatedAt ?? 0
  const overlayAt = overlay.configUpdatedAt ?? 0
  const configUpdatedAt = mergeCatalogUpdatedAt(baseAt, overlayAt)
  const members = mergeProjectMembersPreservingHostBindings(
    base.members,
    overlay.members,
    baseAt,
    overlayAt
  )
  const config = mergeProjectConfigFieldWise(base.config, overlay.config, baseAt, overlayAt)
  const cloudTarget = pickNewerPortableField(
    base.cloudTarget,
    overlay.cloudTarget,
    baseAt,
    overlayAt
  )
  const shortCode = pickNewerPortableField(base.shortCode, overlay.shortCode, baseAt, overlayAt)
  const tags = mergeProjectTags(base, overlay)
  const isStandalone =
    base.isStandalone === true || overlay.isStandalone === true ? true : undefined

  if (members === undefined) {
    delete target.members
  } else {
    target.members = members
  }
  if (config === undefined) {
    delete target.config
  } else {
    target.config = config
  }
  if (cloudTarget === undefined) {
    delete target.cloudTarget
  } else {
    target.cloudTarget = cloudTarget
  }
  if (shortCode === undefined) {
    delete target.shortCode
  } else {
    target.shortCode = shortCode
  }
  if (tags === undefined) {
    delete target.tags
    delete target.tagsUpdatedAt
  } else {
    target.tags = tags.tags
    // Why: pin the retained tags to their own edit time so the merged record's newer configUpdatedAt cannot promote them later.
    target.tagsUpdatedAt = tags.at
  }
  if (isStandalone === undefined) {
    delete target.isStandalone
  } else {
    target.isStandalone = isStandalone
  }
  if (configUpdatedAt > 0) {
    target.configUpdatedAt = configUpdatedAt
  } else {
    delete target.configUpdatedAt
  }
}
