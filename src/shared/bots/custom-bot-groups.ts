export type CustomBotViewMode = 'all' | 'departments' | 'projects' | 'rooms'

export type CustomBotDepartment = {
  id: string
  name: string
  botIds: string[]
  collapsed: boolean
}

export type CustomBotProject = {
  id: string
  name: string
  note: string
  archived: boolean
  botIds: string[]
  collapsed: boolean
}

export type CustomBotGroupsConfig = {
  schemaVersion: 1
  updatedAt: number
  sortMode: 'custom' | 'recent'
  pinnedBotIds: string[]
  authorizedBotIds: string[]
  customAvatars: Record<string, string>
  departments: CustomBotDepartment[]
  projects: CustomBotProject[]
}

export type CustomBotGroupsReadResult = {
  config: CustomBotGroupsConfig
  configPath: string
}

export type CustomBotGroupsApi = {
  read: () => Promise<CustomBotGroupsReadResult>
  save: (config: CustomBotGroupsConfig) => Promise<CustomBotGroupsReadResult>
  onChanged: (callback: (payload: CustomBotGroupsReadResult) => void) => () => void
}

export function createDefaultCustomBotGroupsConfig(): CustomBotGroupsConfig {
  return {
    schemaVersion: 1,
    updatedAt: Date.now(),
    sortMode: 'custom',
    pinnedBotIds: [],
    authorizedBotIds: [],
    customAvatars: {},
    departments: [],
    projects: []
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function dedupeStrings(list: unknown): string[] {
  if (!Array.isArray(list)) {
    return []
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    if (typeof item === 'string') {
      const trimmed = item.trim()
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed)
        out.push(trimmed)
      }
    }
  }
  return out
}

function sanitizeGroupId(raw: unknown, prefix: string, index: number): string {
  if (typeof raw === 'string' && /^[a-zA-Z0-9_-]{2,64}$/.test(raw.trim())) {
    return raw.trim()
  }
  return `${prefix}_${Date.now().toString(36)}_${index}`
}

export function sanitizeCustomBotGroupsConfig(raw: unknown): CustomBotGroupsConfig {
  const base = createDefaultCustomBotGroupsConfig()
  if (!isPlainRecord(raw)) {
    return base
  }

  const sortMode = raw.sortMode === 'recent' ? 'recent' : 'custom'
  const pinnedBotIds = dedupeStrings(raw.pinnedBotIds)
  const authorizedBotIds = dedupeStrings(raw.authorizedBotIds)

  const customAvatars: Record<string, string> = {}
  if (isPlainRecord(raw.customAvatars)) {
    for (const [key, value] of Object.entries(raw.customAvatars)) {
      if (typeof value === 'string' && value.trim()) {
        customAvatars[key] = value.trim()
      }
    }
  }

  const seenDeptIds = new Set<string>()
  const departments: CustomBotDepartment[] = []
  if (Array.isArray(raw.departments)) {
    raw.departments.forEach((item, index) => {
      if (!isPlainRecord(item)) {
        return
      }
      const name = typeof item.name === 'string' ? item.name.trim() : ''
      if (!name) {
        return
      }
      let id = sanitizeGroupId(item.id, 'dept', index)
      while (seenDeptIds.has(id)) {
        id = `${id}_${index}`
      }
      seenDeptIds.add(id)
      departments.push({
        id,
        name: name.slice(0, 60),
        botIds: dedupeStrings(item.botIds),
        collapsed: Boolean(item.collapsed)
      })
    })
  }

  const seenProjIds = new Set<string>()
  const projects: CustomBotProject[] = []
  if (Array.isArray(raw.projects)) {
    raw.projects.forEach((item, index) => {
      if (!isPlainRecord(item)) {
        return
      }
      const name = typeof item.name === 'string' ? item.name.trim() : ''
      if (!name) {
        return
      }
      let id = sanitizeGroupId(item.id, 'proj', index)
      while (seenProjIds.has(id)) {
        id = `${id}_${index}`
      }
      seenProjIds.add(id)
      projects.push({
        id,
        name: name.slice(0, 60),
        note: typeof item.note === 'string' ? item.note.trim().slice(0, 160) : '',
        archived: Boolean(item.archived),
        botIds: dedupeStrings(item.botIds),
        collapsed: Boolean(item.collapsed)
      })
    })
  }

  return {
    schemaVersion: 1,
    updatedAt:
      typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : Date.now(),
    sortMode,
    pinnedBotIds,
    authorizedBotIds,
    customAvatars,
    departments,
    projects
  }
}

export type GroupableBotEntryLike = {
  kind: 'bot' | 'group'
  id: string
  bot?: { id: string; name: string }
}

export type CustomBotSectionKind = 'pinned' | 'department' | 'project'

export type CustomBotSection<TEntry extends GroupableBotEntryLike> = {
  key: string
  kind: CustomBotSectionKind
  groupId?: string
  title: string
  note?: string
  collapsed: boolean
  entries: TEntry[]
}

function matchesBotToken(bot: { id: string; name: string }, token: string): boolean {
  return bot.id === token || bot.name === token
}

function resolveBotsForTokens<TEntry extends GroupableBotEntryLike>(
  tokens: readonly string[],
  botEntries: readonly TEntry[]
): TEntry[] {
  const matched: TEntry[] = []
  const seen = new Set<string>()
  for (const token of tokens) {
    const found = botEntries.find((entry) => entry.bot && matchesBotToken(entry.bot, token))
    if (found && !seen.has(found.id)) {
      seen.add(found.id)
      matched.push(found)
    }
  }
  return matched
}

export function buildGroupedBotSections<TEntry extends GroupableBotEntryLike>(
  entries: readonly TEntry[],
  config: CustomBotGroupsConfig,
  viewMode: 'departments' | 'projects',
  localCollapsedKeys: ReadonlySet<string> = new Set()
): CustomBotSection<TEntry>[] {
  const botEntries = entries.filter((entry) => entry.kind === 'bot' && entry.bot !== undefined)
  const sections: CustomBotSection<TEntry>[] = []

  const pinnedEntries = resolveBotsForTokens(config.pinnedBotIds, botEntries)
  if (pinnedEntries.length > 0) {
    sections.push({
      key: 'pinned',
      kind: 'pinned',
      title: '',
      collapsed: localCollapsedKeys.has('pinned'),
      entries: pinnedEntries
    })
  }

  if (viewMode === 'departments') {
    for (const dept of config.departments) {
      const members = resolveBotsForTokens(dept.botIds, botEntries)
      sections.push({
        key: `dept:${dept.id}`,
        kind: 'department',
        groupId: dept.id,
        title: dept.name,
        collapsed: dept.collapsed,
        entries: members
      })
    }
  } else {
    for (const project of config.projects) {
      if (project.archived) {
        continue
      }
      const members = resolveBotsForTokens(project.botIds, botEntries)
      sections.push({
        key: `proj:${project.id}`,
        kind: 'project',
        groupId: project.id,
        title: project.name,
        note: project.note || undefined,
        collapsed: project.collapsed,
        entries: members
      })
    }
  }

  return sections
}
