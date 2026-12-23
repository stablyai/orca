import {
  normalizeWorkspaceAttachmentOrigins,
  mergeWorkspaceAttachmentOrigins
} from './workspace-attachment-origins'
import type { WorkspaceAttachment, WorkspaceLinkedItem } from '../worktree/types'
import {
  getTaskSourceCacheScope,
  normalizeStoredTaskSourceContext
} from '../work-items/task-source-context'
import { normalizeWorkspaceLinkedItem } from './workspace-linked-item'
import { getProvenWorkspaceReferenceIdentity } from './workspace-reference-identity'
import { isWorkspaceLinkedItemSourceContextMatch } from './workspace-linked-item-source-context'

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const ATTACHMENT_PROVIDERS = new Set<string>([
  'github',
  'gitlab',
  'linear',
  'jira',
  'bitbucket',
  'azure-devops',
  'gitea',
  'plugin'
])

const isAttachmentProvider = (value: unknown): value is WorkspaceAttachment['provider'] =>
  typeof value === 'string' && ATTACHMENT_PROVIDERS.has(value)

export function normalizeWorkspaceAttachment(value: unknown): WorkspaceAttachment | null {
  if (!isRecord(value)) {
    return null
  }
  const raw = value
  const provider = raw.provider
  const type = raw.type
  if (
    !isAttachmentProvider(provider) ||
    (type !== 'issue' && type !== 'pr' && type !== 'mr') ||
    ((provider === 'linear' || provider === 'jira') && type !== 'issue') ||
    (type === 'mr' && provider !== 'gitlab' && provider !== 'plugin') ||
    typeof raw.number !== 'number' ||
    !Number.isSafeInteger(raw.number) ||
    raw.number < 0
  ) {
    return null
  }
  const identifier =
    nonEmpty(raw.identifier) ?? nonEmpty(raw.linearIdentifier) ?? nonEmpty(raw.jiraIdentifier)
  if (
    raw.number === 0 &&
    (!identifier || (provider !== 'linear' && provider !== 'jira' && provider !== 'plugin'))
  ) {
    return null
  }
  if (raw.url !== undefined) {
    try {
      const url = new URL(String(raw.url))
      if (typeof raw.url !== 'string' || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
        return null
      }
    } catch {
      return null
    }
  }
  const pick = <K extends keyof WorkspaceAttachment>(key: K) => {
    const val = nonEmpty(raw[key])
    return val ? { [key]: val } : {}
  }
  const item: WorkspaceAttachment = {
    provider,
    type,
    number: raw.number,
    ...(identifier ? { identifier } : {}),
    ...pick('title'),
    ...pick('url'),
    ...(raw.origins !== undefined
      ? { origins: normalizeWorkspaceAttachmentOrigins(raw.origins) }
      : {}),
    ...pick('repoId'),
    ...(provider === 'plugin'
      ? { ...pick('pluginKey'), ...pick('sourceId'), ...pick('providerLabel') }
      : {}),
    ...pick('linearIdentifier'),
    ...pick('jiraIdentifier'),
    ...pick('linearWorkspaceId'),
    ...pick('linearOrganizationUrlKey')
  }
  const context = normalizeStoredTaskSourceContext(raw.taskSourceContext)
  const linkedItem = normalizeWorkspaceLinkedItem({
    ...item,
    title: item.title ?? identifier ?? String(item.number),
    jiraIdentifier: item.jiraIdentifier ?? (provider === 'jira' ? identifier : undefined)
  })
  if (
    context &&
    context.provider === provider &&
    (provider !== 'jira' ||
      (linkedItem && isWorkspaceLinkedItemSourceContextMatch(linkedItem, context)))
  ) {
    item.taskSourceContext = context
  }
  return item
}

function attachmentIdentity(item: WorkspaceAttachment): string {
  if (item.provider === 'plugin') {
    return JSON.stringify([
      item.provider,
      item.pluginKey ?? '',
      item.sourceId ?? '',
      item.type,
      item.identifier ?? item.number
    ])
  }
  return JSON.stringify([
    item.provider,
    item.type,
    item.provider === 'linear' || item.provider === 'jira'
      ? (item.identifier ?? item.linearIdentifier ?? item.jiraIdentifier ?? item.number)
      : item.number
  ])
}

export function getWorkspaceAttachmentKey(item: WorkspaceAttachment): string {
  return JSON.stringify([
    attachmentIdentity(item),
    item.taskSourceContext ? getTaskSourceCacheScope(item.taskSourceContext) : '',
    item.repoId ?? '',
    item.linearWorkspaceId ?? '',
    item.linearOrganizationUrlKey ?? '',
    getWorkspaceAttachmentUrlScope(item)
  ])
}

export function getWorkspaceAttachmentUrlScope(item: WorkspaceAttachment): string {
  if (!item.url) {
    return ''
  }
  try {
    const url = new URL(item.url)
    return (
      url.origin +
      url.pathname
        .replace(
          /\/(?:pull|pulls|issues|merge_requests|pull-requests|pullrequest|browse|issue|-\/work_items)\/[^/]+(?:\/.*)?$/,
          ''
        )
        .replace(/\/-$/, '')
    )
  } catch {
    return ''
  }
}

/** One entry per proven external reference and source context; local repo IDs never split it. */
export function getWorkspaceAttachmentDedupeKey(item: WorkspaceAttachment): string {
  const reference = getProvenWorkspaceReferenceIdentity(item)
  return reference
    ? JSON.stringify([
        reference,
        item.taskSourceContext ? getTaskSourceCacheScope(item.taskSourceContext) : ''
      ])
    : getWorkspaceAttachmentKey(item)
}

export function normalizeWorkspaceAttachments(value: unknown): WorkspaceAttachment[] {
  if (!Array.isArray(value)) {
    return []
  }
  const items = new Map<string, WorkspaceAttachment>()
  for (const raw of value) {
    const item = normalizeWorkspaceAttachment(raw)
    if (!item) {
      continue
    }
    const key = getWorkspaceAttachmentDedupeKey(item)
    const previous = items.get(key)
    items.set(key, {
      ...previous,
      ...item,
      // Choose conflicting repoId independently of input order because the later collapse pass compares it.
      ...(previous?.repoId && item.repoId && previous.repoId < item.repoId
        ? { repoId: previous.repoId }
        : {}),
      ...(previous?.origins || item.origins
        ? { origins: mergeWorkspaceAttachmentOrigins(previous?.origins, item.origins) }
        : {})
    })
  }
  const normalized = [...items.values()]
  const groups = new Map<string, WorkspaceAttachment[]>()
  for (const item of normalized) {
    const identity = attachmentIdentity(item)
    const group = groups.get(identity)
    if (group) {
      group.push(item)
    } else {
      groups.set(identity, [item])
    }
  }
  const retained = new Set<WorkspaceAttachment>()
  for (const group of groups.values()) {
    for (const item of group.length === 1 ? group : collapseAttachmentIdentityGroup(group)) {
      retained.add(item)
    }
  }
  return normalized.filter((item) => retained.has(item))
}

function collapseAttachmentIdentityGroup(normalized: WorkspaceAttachment[]): WorkspaceAttachment[] {
  while (true) {
    const absorbers = new Map<WorkspaceAttachment, WorkspaceAttachment>()
    for (const item of normalized) {
      const richer = normalized.filter(
        (candidate) => candidate !== item && absorbsWorkspaceAttachment(candidate, item)
      )
      if (richer.length === 1) {
        absorbers.set(item, richer[0])
      }
    }
    // Mutual absorbers would erase each other, so keep every member of a cycle.
    const cyclic = [...absorbers.keys()].filter((item) => absorberChain(absorbers, item).cyclic)
    for (const item of cyclic) {
      absorbers.delete(item)
    }
    if (absorbers.size === 0) {
      return normalized
    }
    // Fold chain tails first so absorbed data reaches the final survivor, nearer links winning.
    const removed = [...absorbers]
      .map(([candidate, enriched]) => ({
        candidate,
        enriched,
        depth: absorberChain(absorbers, candidate).depth
      }))
      .sort((a, b) => b.depth - a.depth)
    for (const { candidate, enriched } of removed) {
      Object.assign(enriched, {
        ...candidate,
        ...enriched,
        ...(candidate.origins || enriched.origins
          ? { origins: mergeWorkspaceAttachmentOrigins(candidate.origins, enriched.origins) }
          : {})
      })
    }
    normalized = normalized.filter((item) => !absorbers.has(item))
  }
}

function absorberChain(
  absorbers: Map<WorkspaceAttachment, WorkspaceAttachment>,
  item: WorkspaceAttachment
): { depth: number; cyclic: boolean } {
  const seen = new Set<WorkspaceAttachment>([item])
  let current = absorbers.get(item)
  let depth = 1
  while (current && absorbers.has(current)) {
    if (seen.has(current)) {
      return { depth, cyclic: current === item }
    }
    seen.add(current)
    current = absorbers.get(current)
    depth++
  }
  return { depth, cyclic: false }
}

function absorbsWorkspaceAttachment(rich: WorkspaceAttachment, item: WorkspaceAttachment): boolean {
  if (matchesWorkspaceAttachmentIdentity(rich, item)) {
    return true
  }
  // A context-less copy of a proven URL belongs to the unique source that owns that URL.
  const reference = item.taskSourceContext ? undefined : getProvenWorkspaceReferenceIdentity(item)
  return reference !== undefined && reference === getProvenWorkspaceReferenceIdentity(rich)
}

export function matchesWorkspaceAttachmentIdentity(
  item: WorkspaceAttachment,
  legacy: WorkspaceAttachment
): boolean {
  if (attachmentIdentity(item) !== attachmentIdentity(legacy)) {
    return false
  }
  if (legacy.taskSourceContext) {
    return getWorkspaceAttachmentKey(item) === getWorkspaceAttachmentKey(legacy)
  }
  if (
    legacy.url &&
    getWorkspaceAttachmentUrlScope(item) !== getWorkspaceAttachmentUrlScope(legacy)
  ) {
    return false
  }
  return (
    (!legacy.repoId || item.repoId === legacy.repoId) &&
    (!legacy.linearWorkspaceId || item.linearWorkspaceId === legacy.linearWorkspaceId) &&
    (!legacy.linearOrganizationUrlKey ||
      item.linearOrganizationUrlKey === legacy.linearOrganizationUrlKey)
  )
}

export function toWorkspaceLinkedItem(
  item: WorkspaceAttachment | undefined
): WorkspaceLinkedItem | null {
  if (!item) {
    return null
  }
  return normalizeWorkspaceLinkedItem({
    ...item,
    linearIdentifier:
      item.linearIdentifier ?? (item.provider === 'linear' ? item.identifier : undefined),
    jiraIdentifier: item.jiraIdentifier ?? (item.provider === 'jira' ? item.identifier : undefined)
  })
}
