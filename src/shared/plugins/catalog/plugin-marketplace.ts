import { z } from 'zod'
import { yieldToEventLoop } from '../../concurrency/event-loop-yield'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { isAllowedPluginGitUrl } from '../installation/plugin-install-lockfile'
import { parsePluginGitUrl } from '../installation/plugin-git-url'
import { isQualifiedPluginKey } from '../manifest/plugin-manifest'
import { pluginCatalogReleaseSchema } from './plugin-catalog-release'
import { pluginFieldDoc, PLUGIN_MANIFEST_V2_SINCE } from '../manifest/plugin-schema-field-docs'
import {
  isPluginRepositoryPath,
  PLUGIN_REPOSITORY_PATH_RE
} from '../installation/plugin-path-safety'
import { isReservedPluginPublisher } from './plugin-publisher-reservation'

const NEXT = PLUGIN_MANIFEST_V2_SINCE

// Why frozen: v1 entries are strict, so shipped clients reject any new field. New catalogs live
// in orca-catalog.json (plugin-catalog.ts); this file is generated from it for old clients.
export const PLUGIN_MARKETPLACE_FILENAME = 'orca-marketplace.json'
export const PLUGIN_MARKETPLACE_ENTRY_LIMIT = 2_048
export const PLUGIN_MARKETPLACE_CATEGORY_LIMIT = 16

export const OFFICIAL_PLUGIN_PUBLISHER = 'stablyai'
const OFFICIAL_PLUGIN_ID_PREFIX = 'orca-'
export const OFFICIAL_MARKETPLACE_OWNER = 'stablyai'
const OFFICIAL_MARKETPLACE_REPOSITORY = 'orca-plugins'

// Why: skill contributions are not supported, so a plugin declaring one fails to install.
// Shared catalogs this build does not control still list such packs; hide them so users never
// reach a dead install.
const UNSUPPORTED_MARKETPLACE_CATEGORIES: readonly string[] = ['skills']

export function isMarketplaceListingSupported(categories: readonly string[]): boolean {
  return !categories.some((category) => UNSUPPORTED_MARKETPLACE_CATEGORIES.includes(category))
}

const marketplaceOwnerSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/, 'invalid marketplace owner')

export const marketplaceCategorySchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'categories must be lowercase slugs')

const gitSourceFields = {
  kind: z.literal('git').meta(pluginFieldDoc('Source kind. Only `git` is supported.', NEXT)),
  url: z
    .string()
    .trim()
    .min(1)
    .max(32 * 1024)
    .refine(isAllowedPluginGitUrl, 'git URL must use HTTPS or SSH')
    .meta(
      pluginFieldDoc('HTTPS or SSH URL of the plugin repository.', NEXT, [
        'https://github.com/acme/orca-gleam-syntax.git'
      ])
    ),
  // Why: marketplace installs must first resolve a named ref to an exact
  // commit; an omitted remote default would make the listing irreproducible.
  ref: z
    .string()
    .trim()
    .min(1)
    .max(4_096)
    .meta(
      pluginFieldDoc(
        'Branch or tag the author publishes from. Each release pins an exact commit.',
        NEXT,
        ['main']
      )
    )
}

export const pluginMarketplaceGitSourceSchema = z.strictObject(gitSourceFields)

// Why v2 only: the frozen v1 file cannot carry it, and an old client would install the repository root.
const catalogGitSourceFields = {
  ...gitSourceFields,
  path: z
    .string()
    .max(1_024)
    .regex(PLUGIN_REPOSITORY_PATH_RE, 'must be a relative directory using / without . or ..')
    .refine(
      (path) => !PLUGIN_REPOSITORY_PATH_RE.test(path) || isPluginRepositoryPath(path),
      'path segment is a Windows reserved device name'
    )
    .optional()
    .meta(
      pluginFieldDoc(
        'Directory inside the repository that holds `orca-plugin.json`, so one repository can publish many plugins. Use `/` separators, with no leading `/`, `.` or `..`. Omit when the plugin is the repository root.',
        NEXT,
        ['plugins/gleam-syntax']
      )
    )
}

// Why strip-unknown in v2: a later optional source field must not make older clients drop the entry.
export const catalogV2GitSourceSchema = z
  .object(catalogGitSourceFields)
  .meta({ id: 'CatalogGitSource', description: 'Where the plugin source lives.' })

// Why regex then refine: the regex is the published `pattern`; the refine adds length and
// reserved-name rules without reporting a bad key twice.
const QUALIFIED_PLUGIN_KEY_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.[a-z0-9]+(?:-[a-z0-9]+)*$/

export const marketplaceEntryFields = {
  /** Canonical `<publisher>.<id>` install identity; the manifest must carry the same `id`. */
  id: z
    .string()
    .regex(QUALIFIED_PLUGIN_KEY_RE, 'invalid qualified plugin key')
    .refine(
      (key) => !QUALIFIED_PLUGIN_KEY_RE.test(key) || isQualifiedPluginKey(key),
      'invalid qualified plugin key'
    )
    .meta(
      pluginFieldDoc(
        "`<publisher>.<id>`: the publisher is the repository owner, lowercased (Orca installs under this key, whatever the manifest's deprecated `publisher` says), and the id is the manifest's `id`. Each half is at most 64 characters, and the reserved names `constructor` and `prototype` are refused.",
        NEXT,
        ['acme.gleam-syntax']
      )
    ),
  source: pluginMarketplaceGitSourceSchema,
  description: safePluginDisplayText(z.string().min(1).max(4_096))
    .optional()
    .meta(pluginFieldDoc('Listing text shown in the marketplace.', NEXT)),
  categories: z
    .array(marketplaceCategorySchema)
    .max(PLUGIN_MARKETPLACE_CATEGORY_LIMIT)
    .default([])
    .meta({
      ...pluginFieldDoc('Lowercase slugs used to filter the marketplace, each listed once.', NEXT, [
        ['themes']
      ]),
      uniqueItems: true
    })
}

function rejectDuplicateCategories(
  entry: { categories: string[] },
  context: z.RefinementCtx
): void {
  const seen = new Set<string>()
  for (const [index, category] of entry.categories.entries()) {
    if (seen.has(category)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['categories', index],
        message: `duplicate category: ${category}`
      })
    }
    seen.add(category)
  }
}

function rejectDuplicatePluginIds(
  marketplace: { plugins: { id: string }[] },
  context: z.RefinementCtx
): void {
  const seen = new Set<string>()
  for (const [index, plugin] of marketplace.plugins.entries()) {
    if (seen.has(plugin.id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['plugins', index, 'id'],
        message: `duplicate plugin id: ${plugin.id}`
      })
    }
    seen.add(plugin.id)
  }
}

const pluginMarketplaceEntrySchema = z
  .strictObject(marketplaceEntryFields)
  .superRefine(rejectDuplicateCategories)

/** Normalized entry held in memory and in the snapshot cache, from either catalog file. */
const pluginMarketplaceListingEntrySchema = z
  .strictObject({
    ...marketplaceEntryFields,
    source: z.strictObject(catalogGitSourceFields),
    releases: z.array(pluginCatalogReleaseSchema).min(1).optional()
  })
  .superRefine(rejectDuplicateCategories)

export const marketplaceHeaderFields = {
  name: safePluginDisplayText(z.string().min(1).max(256)).meta(
    pluginFieldDoc('Catalog display name.', NEXT, ['Orca Plugins'])
  ),
  owner: marketplaceOwnerSchema.meta(
    pluginFieldDoc('Account that publishes the catalog.', NEXT, ['stablyai'])
  )
}

export const pluginMarketplaceSchema = z
  .strictObject({
    ...marketplaceHeaderFields,
    plugins: z.array(pluginMarketplaceEntrySchema).max(PLUGIN_MARKETPLACE_ENTRY_LIMIT)
  })
  .superRefine(rejectDuplicatePluginIds)

export const pluginMarketplaceListingSchema = z
  .strictObject({
    ...marketplaceHeaderFields,
    plugins: z.array(pluginMarketplaceListingEntrySchema).max(PLUGIN_MARKETPLACE_ENTRY_LIMIT)
  })
  .superRefine(rejectDuplicatePluginIds)

export type PluginMarketplace = z.infer<typeof pluginMarketplaceListingSchema>
export type PluginMarketplaceV1 = z.infer<typeof pluginMarketplaceSchema>
export type PluginMarketplaceEntry = z.infer<typeof pluginMarketplaceListingEntrySchema>
export type PluginMarketplaceGitSource = z.infer<typeof pluginMarketplaceGitSourceSchema>
export type PluginCatalogGitSource = z.infer<typeof catalogV2GitSourceSchema>

export type AsyncCatalogParseOptions = {
  sliceBudgetMs?: number
}

export type AsyncCatalogParseResult<T> =
  | { success: true; data: T }
  | { success: false; error: z.ZodError }

const VALIDATION_SLICE_BUDGET_MS = 8
const VALIDATION_SLICE_CHECK_INTERVAL = 8

// Tracks deeply frozen marketplace objects produced by verified async parsers so persistence
// skips redundant full-catalog re-validation without exposing an arbitrary trust marker.
const validatedPluginMarketplaces = new WeakSet<object>()

export function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) {
    return value
  }
  Object.freeze(value)
  for (const child of Array.isArray(value) ? value : Object.values(value)) {
    deepFreeze(child)
  }
  return value
}

export function isValidatedPluginMarketplace(marketplace: unknown): boolean {
  return (
    typeof marketplace === 'object' &&
    marketplace !== null &&
    validatedPluginMarketplaces.has(marketplace)
  )
}

type ContinuationProbeResult<T> = {
  result: z.ZodSafeParseResult<T>
  continued: boolean
  value: T | undefined
}

// Detects whether Zod's superRefine stage would still run on a parsed value (continuable vs aborting issues).
function createContinuationProbe<T>(
  schema: z.ZodType<T>
): (raw: unknown) => ContinuationProbeResult<T> {
  let continued = false
  let value: T | undefined
  const probed = schema.superRefine((parsed) => {
    continued = true
    value = parsed
  })
  return (raw) => {
    continued = false
    value = undefined
    try {
      const result = probed.safeParse(raw)
      return { result, continued, value }
    } finally {
      continued = false
      value = undefined
    }
  }
}

let probeMarketplaceHeader:
  | ((raw: unknown) => ContinuationProbeResult<{ name: string; owner: string; plugins: unknown[] }>)
  | null = null
const probeMarketplaceV1Entry = createContinuationProbe(pluginMarketplaceEntrySchema)
const probeMarketplaceListingEntry = createContinuationProbe(pluginMarketplaceListingEntrySchema)

function getRawPluginsArray(raw: unknown): unknown[] | null {
  return typeof raw === 'object' && raw !== null && 'plugins' in raw && Array.isArray(raw.plugins)
    ? raw.plugins
    : null
}

async function parseMarketplaceWithEntriesAsync<TEntry extends { id: string }>(
  raw: unknown,
  probeEntry: (raw: unknown) => ContinuationProbeResult<TEntry>,
  options?: AsyncCatalogParseOptions
): Promise<AsyncCatalogParseResult<{ name: string; owner: string; plugins: TEntry[] }>> {
  probeMarketplaceHeader ??= createContinuationProbe(
    z.strictObject({
      ...marketplaceHeaderFields,
      plugins: z.array(z.unknown()).max(PLUGIN_MARKETPLACE_ENTRY_LIMIT)
    })
  )
  const header = probeMarketplaceHeader(raw)
  const headerIssues = header.result.success ? [] : header.result.error.issues
  const rawPlugins = header.result.success ? header.result.data.plugins : getRawPluginsArray(raw)
  if (
    rawPlugins === null ||
    headerIssues.some(
      (issue) =>
        (issue.path.length === 0 && issue.code !== 'unrecognized_keys') ||
        issue.path[0] === 'plugins'
    )
  ) {
    return { success: false, error: new z.ZodError(headerIssues) }
  }
  const fieldHeaderIssues: z.core.$ZodIssue[] = []
  const rootUnrecognizedIssues: z.core.$ZodIssue[] = []
  for (const issue of headerIssues) {
    if (issue.path.length === 0) {
      rootUnrecognizedIssues.push(issue)
    } else {
      fieldHeaderIssues.push(issue)
    }
  }
  const sliceBudgetMs = options?.sliceBudgetMs ?? VALIDATION_SLICE_BUDGET_MS
  const plugins: TEntry[] = []
  const entryIssues: z.core.$ZodIssue[] = []
  const duplicateIssues: z.core.$ZodIssue[] = []
  const seenIds = new Set<string>()
  let aborted = !header.continued
  let sliceStart = performance.now()
  for (let index = 0; index < rawPlugins.length; index++) {
    const entry = probeEntry(rawPlugins[index])
    if (!entry.result.success) {
      for (const issue of entry.result.error.issues) {
        entryIssues.push({ ...issue, path: ['plugins', index, ...issue.path] })
      }
      if (!entry.continued) {
        aborted = true
      }
    }
    if (entry.continued && entry.value !== undefined) {
      if (seenIds.has(entry.value.id)) {
        duplicateIssues.push({
          code: 'custom',
          path: ['plugins', index, 'id'],
          message: `duplicate plugin id: ${entry.value.id}`
        })
      } else {
        seenIds.add(entry.value.id)
      }
    }
    if (
      entry.result.success &&
      headerIssues.length === 0 &&
      entryIssues.length === 0 &&
      duplicateIssues.length === 0
    ) {
      plugins.push(deepFreeze(entry.result.data))
    }
    if (
      index + 1 < rawPlugins.length &&
      (index === 0 || (index + 1) % VALIDATION_SLICE_CHECK_INTERVAL === 0) &&
      performance.now() - sliceStart >= sliceBudgetMs
    ) {
      await yieldToEventLoop()
      sliceStart = performance.now()
    }
  }
  const issues = [
    ...fieldHeaderIssues,
    ...entryIssues,
    ...rootUnrecognizedIssues,
    ...(aborted ? [] : duplicateIssues)
  ]
  if (issues.length > 0 || !header.result.success) {
    return { success: false, error: new z.ZodError(issues) }
  }
  Object.freeze(plugins)
  const data = Object.freeze({
    name: header.result.data.name,
    owner: header.result.data.owner,
    plugins
  })
  validatedPluginMarketplaces.add(data)
  return { success: true, data }
}

export function parsePluginMarketplaceAsync(
  raw: unknown,
  options?: AsyncCatalogParseOptions
): Promise<AsyncCatalogParseResult<PluginMarketplaceV1>> {
  return parseMarketplaceWithEntriesAsync(raw, probeMarketplaceV1Entry, options)
}

export function parsePluginMarketplaceListingAsync(
  raw: unknown,
  options?: AsyncCatalogParseOptions
): Promise<AsyncCatalogParseResult<PluginMarketplace>> {
  return parseMarketplaceWithEntriesAsync(raw, probeMarketplaceListingEntry, options)
}

export const OFFICIAL_MARKETPLACE_GIT_SOURCE: PluginMarketplaceGitSource = {
  kind: 'git',
  url: 'https://github.com/stablyai/orca-plugins.git',
  ref: 'main'
}

export function splitQualifiedPluginKey(pluginKey: string): {
  publisher: string
  id: string
} | null {
  if (!isQualifiedPluginKey(pluginKey)) {
    return null
  }
  const separator = pluginKey.indexOf('.')
  return {
    publisher: pluginKey.slice(0, separator),
    id: pluginKey.slice(separator + 1)
  }
}

export function isReservedPluginIdentity(pluginKey: string): boolean {
  const identity = splitQualifiedPluginKey(pluginKey)
  return (
    identity !== null &&
    (isReservedPluginPublisher(identity.publisher) ||
      identity.id.startsWith(OFFICIAL_PLUGIN_ID_PREFIX))
  )
}

/** Orca's own publisher; reserved, so only the official catalog and bundled content carry it. */
export function hasOfficialPluginPublisher(pluginKey: string): boolean {
  return splitQualifiedPluginKey(pluginKey)?.publisher === OFFICIAL_PLUGIN_PUBLISHER
}

export {
  gitRepositoryOwnerLabel,
  isSameGitRepository,
  isSamePluginSource,
  parseGitRepositoryIdentity,
  pluginSourceLabel
} from './plugin-git-repository-identity'

function parseOfficialGitHubSource(url: string): { owner: string; repository: string } | null {
  const parsed = parsePluginGitUrl(url)
  if (
    !parsed ||
    parsed.host !== 'github.com' ||
    parsed.rawPath.includes('//') ||
    parsed.segments.length !== 2
  ) {
    return null
  }
  const canonicalAuth =
    (parsed.protocol === 'https' && parsed.username === '') ||
    (parsed.protocol === 'ssh' && parsed.username === 'git')
  const defaultPort = parsed.port === '' || (parsed.protocol === 'ssh' && parsed.port === '22')
  if (!canonicalAuth || !defaultPort) {
    return null
  }
  const repository = parsed.segments[1]!.replace(/\.git$/i, '')
  if (!repository) {
    return null
  }
  return { owner: parsed.segments[0]!, repository }
}

export function isOfficialOrganizationGitSource(url: string): boolean {
  const source = parseOfficialGitHubSource(url)
  return source !== null && source.owner.toLowerCase() === OFFICIAL_PLUGIN_PUBLISHER
}

export function isOfficialMarketplaceGitSource(url: string): boolean {
  const source = parseOfficialGitHubSource(url)
  return (
    source !== null &&
    source.owner.toLowerCase() === OFFICIAL_MARKETPLACE_OWNER &&
    source.repository.toLowerCase() === OFFICIAL_MARKETPLACE_REPOSITORY
  )
}
