import { z } from 'zod'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { isAllowedPluginGitUrl } from '../installation/plugin-install-lockfile'
import { isQualifiedPluginKey } from '../manifest/plugin-manifest'
import { pluginCatalogReleaseSchema } from './plugin-catalog-release'
import { pluginFieldDoc, PLUGIN_MANIFEST_V2_SINCE } from '../manifest/plugin-schema-field-docs'
import {
  isPluginRepositoryPath,
  PLUGIN_REPOSITORY_PATH_RE
} from '../installation/plugin-path-safety'
import { isReservedPluginPublisher } from './plugin-publisher-reservation'
import { isSameGitRepository, parseGitRepositoryIdentity } from './plugin-git-repository-identity'

const NEXT = PLUGIN_MANIFEST_V2_SINCE

// Why frozen: v1 entries are strict, so shipped clients reject any new field. New catalogs live
// in orca-catalog.json (plugin-catalog.ts); this file is generated from it for old clients.
export const PLUGIN_MARKETPLACE_FILENAME = 'orca-marketplace.json'
export const PLUGIN_MARKETPLACE_ENTRY_LIMIT = 2_048
export const PLUGIN_MARKETPLACE_CATEGORY_LIMIT = 16

export const OFFICIAL_PLUGIN_PUBLISHER = 'stablyai'
export const OFFICIAL_PLUGIN_ID_PREFIX = 'orca-'
export const OFFICIAL_MARKETPLACE_OWNER = 'stablyai'
export const OFFICIAL_MARKETPLACE_REPOSITORY = 'orca-plugins'

// Why: skill contributions are not supported, so a plugin declaring one fails to install.
// Shared catalogs this build does not control still list such packs; hide them so users never
// reach a dead install.
export const UNSUPPORTED_MARKETPLACE_CATEGORIES: readonly string[] = ['skills']

export function isMarketplaceListingSupported(categories: readonly string[]): boolean {
  return !categories.some((category) => UNSUPPORTED_MARKETPLACE_CATEGORIES.includes(category))
}

export const marketplaceOwnerSchema = z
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

export const pluginMarketplaceEntrySchema = z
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

/** Host-derived trust metadata. Marketplace JSON cannot self-award either bit. */
export const pluginMarketplaceTrustMetadataSchema = z
  .strictObject({
    official: z.boolean(),
    bundled: z.boolean()
  })
  .refine((metadata) => !metadata.bundled || metadata.official, {
    message: 'bundled plugins must be official',
    path: ['bundled']
  })

export type PluginMarketplace = z.infer<typeof pluginMarketplaceListingSchema>
export type PluginMarketplaceEntry = z.infer<typeof pluginMarketplaceListingEntrySchema>
export type PluginMarketplaceGitSource = z.infer<typeof pluginMarketplaceGitSourceSchema>
export type PluginCatalogGitSource = z.infer<typeof catalogV2GitSourceSchema>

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

/** Short form of a catalog ref: `refs/heads/main` reads as `main`, so respelled branches dedupe. */
export function normalizeMarketplaceSourceRef(ref: string): string {
  return ref.trim().replace(/^refs\/(?:heads|tags)\//, '')
}

/** Same catalog source: one repository at one branch/tag, however the URL or ref is spelled. */
export function isSameMarketplaceSource(
  left: PluginMarketplaceGitSource,
  right: PluginMarketplaceGitSource
): boolean {
  return (
    isSameGitRepository(left.url, right.url) &&
    normalizeMarketplaceSourceRef(left.ref) === normalizeMarketplaceSourceRef(right.ref)
  )
}

export {
  gitRepositoryOwnerLabel,
  isSameGitRepository,
  isSamePluginSource,
  parseGitRepositoryIdentity,
  pluginSourceLabel
} from './plugin-git-repository-identity'

export function isOfficialOrganizationGitSource(url: string): boolean {
  const source = parseGitRepositoryIdentity(url)
  return source?.host === 'github.com' && source.owner.toLowerCase() === OFFICIAL_PLUGIN_PUBLISHER
}

export function isOfficialMarketplaceGitSource(url: string): boolean {
  const source = parseGitRepositoryIdentity(url)
  return (
    source?.host === 'github.com' &&
    source.owner.toLowerCase() === OFFICIAL_MARKETPLACE_OWNER &&
    source.repository.toLowerCase() === OFFICIAL_MARKETPLACE_REPOSITORY
  )
}
