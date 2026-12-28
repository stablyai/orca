import { z } from 'zod'
import { yieldToEventLoop } from '../../concurrency/event-loop-yield'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginCatalogReleaseSchema, type PluginCatalogRelease } from './plugin-catalog-release'
import { pluginCatalogImagesSchema, type PluginCatalogImages } from '../images/plugin-image-fields'
import { satisfiesOrcaEngineRange } from '../manifest/plugin-manifest-engine-range'
import {
  catalogV2GitSourceSchema,
  deepFreeze,
  isValidatedPluginMarketplace,
  marketplaceCategorySchema,
  marketplaceEntryFields,
  marketplaceHeaderFields,
  PLUGIN_MARKETPLACE_CATEGORY_LIMIT,
  PLUGIN_MARKETPLACE_ENTRY_LIMIT,
  type AsyncCatalogParseOptions,
  type AsyncCatalogParseResult,
  type PluginMarketplace,
  type PluginMarketplaceEntry
} from './plugin-marketplace'
import {
  pluginFieldDoc,
  PLUGIN_DERIVED_PUBLISHER_SINCE,
  PLUGIN_MANIFEST_V2_SINCE
} from '../manifest/plugin-schema-field-docs'

/**
 * The plugin catalog (`orca-catalog.json`). The name never changes; `catalogVersion` does, and
 * only for a change older clients cannot ignore. Everything below is tolerant by design: a
 * catalog only lists, and installing re-checks the exact bytes, so an older client keeps
 * whatever it can understand instead of losing the whole catalog. CI and `validate` are the
 * strict checks.
 */
export const PLUGIN_CATALOG_FILENAME = 'orca-catalog.json'
export const PLUGIN_CATALOG_VERSION = 2
export const PLUGIN_CATALOG_RELEASE_LIMIT = 32

const NEXT = PLUGIN_MANIFEST_V2_SINCE

/** Keeps each valid item once, in order, up to `limit`; invalid items are dropped. */
function tolerantList<Item extends z.ZodType>(item: Item, limit: number) {
  return z
    .array(item.optional().catch(undefined))
    .transform((items) =>
      [...new Set(items)]
        .filter((value): value is NonNullable<z.output<Item>> => value !== undefined)
        .slice(0, limit)
    )
}

export const pluginCatalogEntrySchema = lazyZodSchema(() =>
  z
    .object({
      id: marketplaceEntryFields.id,
      source: catalogV2GitSourceSchema,
      ownerId: z
        .number()
        .int()
        .positive()
        .max(Number.MAX_SAFE_INTEGER)
        .optional()
        .catch(undefined)
        .meta(
          pluginFieldDoc(
            "GitHub's numeric id of the repository owner, recorded the first time the plugin was listed. Names can be renamed or re-registered; this id cannot. Informational: Orca does not read it yet, and older Orca ignores it.",
            PLUGIN_DERIVED_PUBLISHER_SINCE,
            [1_234_567]
          )
        ),
      description: safePluginDisplayText(z.string().min(1).max(4_096))
        .optional()
        .catch(undefined)
        .meta(pluginFieldDoc('Listing text shown in the catalog.', NEXT)),
      categories: tolerantList(marketplaceCategorySchema, PLUGIN_MARKETPLACE_CATEGORY_LIMIT)
        .default([])
        .meta({
          ...pluginFieldDoc(
            `Lowercase slugs used to filter the catalog, each listed once. At most ${PLUGIN_MARKETPLACE_CATEGORY_LIMIT}; extras are ignored.`,
            NEXT,
            [['themes']]
          ),
          uniqueItems: true,
          maxItems: PLUGIN_MARKETPLACE_CATEGORY_LIMIT
        }),
      releases: z
        .array(pluginCatalogReleaseSchema.optional().catch(undefined))
        .transform((releases) =>
          releases.filter((release) => release !== undefined).slice(0, PLUGIN_CATALOG_RELEASE_LIMIT)
        )
        .refine((releases) => releases.length > 0, 'needs at least one release this Orca can read')
        .meta({
          ...pluginFieldDoc(
            `Installable releases, newest first. Orca installs the first one whose \`minimumOrca\` it meets, so keep older releases listed when you raise \`engines.orca\`. At most ${PLUGIN_CATALOG_RELEASE_LIMIT}.`,
            NEXT
          ),
          minItems: 1,
          maxItems: PLUGIN_CATALOG_RELEASE_LIMIT
        })
    })
    .meta({ id: 'CatalogEntry', description: 'One installable plugin.' })
)

const catalogVersionSchema = lazyZodSchema(() =>
  z
    .literal(PLUGIN_CATALOG_VERSION)
    .meta(
      pluginFieldDoc(
        'Catalog format. Raised only for a change older Orca cannot ignore; a newer Orca reads this one.',
        NEXT
      )
    )
)

/** The catalog as authors write it; the published JSON Schema is generated from it. */
export const pluginCatalogDocumentSchema = lazyZodSchema(() =>
  z.object({
    $schema: z
      .string()
      .max(2048)
      .optional()
      .meta(pluginFieldDoc('JSON Schema URL for editor completion. Ignored by Orca.', NEXT)),
    catalogVersion: catalogVersionSchema,
    ...marketplaceHeaderFields,
    plugins: z
      .array(pluginCatalogEntrySchema)
      .max(PLUGIN_MARKETPLACE_ENTRY_LIMIT)
      .meta(
        pluginFieldDoc(
          `Listed plugins, at most ${PLUGIN_MARKETPLACE_ENTRY_LIMIT}. Each \`id\` should appear once; Orca keeps the first. An entry this Orca cannot read is skipped, never fatal.`,
          NEXT
        )
      )
  })
)

const VALIDATION_SLICE_BUDGET_MS = 8
const VALIDATION_SLICE_CHECK_INTERVAL = 8

export const pluginCatalogHeaderSchema = lazyZodSchema(() =>
  pluginCatalogDocumentSchema.omit({ $schema: true }).extend({ plugins: z.array(z.unknown()) })
)

type PluginCatalogEntry = Omit<z.output<typeof pluginCatalogEntrySchema>, 'ownerId'>

function rawPluginId(entry: unknown): string | undefined {
  const id = typeof entry === 'object' && entry !== null && 'id' in entry ? entry.id : undefined
  return typeof id === 'string' ? id : undefined
}

function parseTolerantCatalogEntry(
  raw: unknown,
  seen: Set<string>
): PluginCatalogEntry | undefined {
  const id = rawPluginId(raw)
  if (id === undefined || seen.has(id) || seen.size >= PLUGIN_MARKETPLACE_ENTRY_LIMIT) {
    return undefined
  }
  const parsed = pluginCatalogEntrySchema.safeParse(raw)
  if (!parsed.success) {
    return undefined
  }
  seen.add(id)
  // Why dropped: listings are cached in a strict shape that older Orca reads back after a downgrade.
  const { ownerId: _ownerId, ...entry } = parsed.data
  return entry
}

/** Runtime parse of the same document: entries parse one by one, so one bad or newer entry
 *  never hides the rest; duplicates keep the first; the list is trimmed to the limit. */
export const pluginCatalogSchema = lazyZodSchema(() =>
  pluginCatalogHeaderSchema.transform((catalog) => {
    const seen = new Set<string>()
    const plugins: PluginCatalogEntry[] = []
    for (const raw of catalog.plugins) {
      if (seen.size >= PLUGIN_MARKETPLACE_ENTRY_LIMIT) {
        break
      }
      const entry = parseTolerantCatalogEntry(raw, seen)
      if (entry) {
        plugins.push(entry)
      }
    }
    return { ...catalog, plugins }
  })
)

// Tracks deeply frozen v2 catalog listings and image-updated validated listings.
const validatedPluginCatalogListings = new WeakSet<object>()

export function isValidatedPluginListing(marketplace: unknown): boolean {
  return (
    isValidatedPluginMarketplace(marketplace) ||
    (typeof marketplace === 'object' &&
      marketplace !== null &&
      validatedPluginCatalogListings.has(marketplace))
  )
}

/** Cooperative async runtime parse of `orca-catalog.json`, yielding to the event loop across slices. */
export async function parsePluginCatalogAsync(
  raw: unknown,
  options?: AsyncCatalogParseOptions
): Promise<AsyncCatalogParseResult<z.output<typeof pluginCatalogSchema>>> {
  const header = pluginCatalogHeaderSchema.safeParse(raw)
  if (!header.success) {
    return { success: false, error: new z.ZodError(header.error.issues) }
  }
  const sliceBudgetMs = options?.sliceBudgetMs ?? VALIDATION_SLICE_BUDGET_MS
  const seen = new Set<string>()
  const plugins: PluginCatalogEntry[] = []
  let sliceStart = performance.now()
  let schemaWarmed = false
  for (let index = 0; index < header.data.plugins.length; index++) {
    if (seen.size >= PLUGIN_MARKETPLACE_ENTRY_LIMIT) {
      break
    }
    const rawEntry = header.data.plugins[index]
    const id = rawPluginId(rawEntry)
    const willParse = id !== undefined && !seen.has(id)
    if (willParse) {
      const entry = parseTolerantCatalogEntry(rawEntry, seen)
      if (entry) {
        plugins.push(deepFreeze(entry))
      }
    }
    const shouldCheckSlice =
      (!schemaWarmed && willParse) ||
      index === 0 ||
      (index + 1) % VALIDATION_SLICE_CHECK_INTERVAL === 0
    if (willParse) {
      schemaWarmed = true
    }
    if (
      index + 1 < header.data.plugins.length &&
      shouldCheckSlice &&
      performance.now() - sliceStart >= sliceBudgetMs
    ) {
      await yieldToEventLoop()
      sliceStart = performance.now()
    }
  }
  Object.freeze(plugins)
  return { success: true, data: Object.freeze({ ...header.data, plugins }) }
}

/** Parses `orca-catalog.json` directly into a deeply frozen, validated `PluginMarketplace` listing. */
export async function parsePluginCatalogListingAsync(
  raw: unknown,
  options?: AsyncCatalogParseOptions
): Promise<AsyncCatalogParseResult<PluginMarketplace>> {
  const parsed = await parsePluginCatalogAsync(raw, options)
  if (!parsed.success) {
    return parsed
  }
  const { name, owner, plugins } = parsed.data
  const listing = Object.freeze({ name, owner, plugins })
  validatedPluginCatalogListings.add(listing)
  return { success: true, data: listing }
}

function normalizeCatalogImages(images: PluginCatalogImages): PluginCatalogImages | undefined {
  const icon = images.icon
  const cover = images.cover
  const screenshots =
    images.screenshots && images.screenshots.length > 0 ? images.screenshots : undefined
  if (!icon && !cover && !screenshots) {
    return undefined
  }
  return {
    ...(icon ? { icon } : {}),
    ...(cover ? { cover } : {}),
    ...(screenshots ? { screenshots } : {})
  }
}

/** Applies schema-checked `release.images` updates to a marketplace while preserving the validated
 *  trust mark only when the base marketplace was already validated and every updated image passes
 *  `pluginCatalogImagesSchema`. Yields cooperatively across slices to avoid blocking the event loop. */
export async function withValidatedMarketplaceImages(
  marketplace: PluginMarketplace,
  releaseImagesByPlugin: readonly (readonly (PluginCatalogImages | undefined)[] | undefined)[],
  options?: AsyncCatalogParseOptions
): Promise<PluginMarketplace> {
  const validated = isValidatedPluginListing(marketplace)
  const sliceBudgetMs = options?.sliceBudgetMs ?? VALIDATION_SLICE_BUDGET_MS
  let anyPluginChanged = false
  const plugins: PluginMarketplaceEntry[] = []
  let sliceStart = performance.now()
  let processed = 0
  const shouldYield = (hasMore: boolean): boolean => {
    processed++
    return (
      hasMore &&
      (processed === 1 || processed % VALIDATION_SLICE_CHECK_INTERVAL === 0) &&
      performance.now() - sliceStart >= sliceBudgetMs
    )
  }
  const pluginCount = marketplace.plugins.length
  for (let index = 0; index < pluginCount; index++) {
    const entry = marketplace.plugins[index]!
    const nextReleaseImages = releaseImagesByPlugin[index]
    const hasMorePlugins = index + 1 < pluginCount
    if (!entry.releases || entry.releases.length === 0 || !nextReleaseImages) {
      plugins.push(entry)
      if (shouldYield(hasMorePlugins)) {
        await yieldToEventLoop()
        sliceStart = performance.now()
      }
      continue
    }
    let entryChanged = false
    const releases: PluginCatalogRelease[] = []
    const releaseCount = entry.releases.length
    for (let releaseIndex = 0; releaseIndex < releaseCount; releaseIndex++) {
      const release = entry.releases[releaseIndex]!
      const candidate = nextReleaseImages[releaseIndex]
      const hasMoreWork = releaseIndex + 1 < releaseCount || hasMorePlugins
      if (candidate === release.images) {
        releases.push(release)
      } else {
        entryChanged = true
        const { images: _previous, ...rest } = release
        let nextRelease: PluginCatalogRelease = rest
        if (candidate !== undefined) {
          const checked = pluginCatalogImagesSchema.safeParse(candidate)
          const normalized = checked.success ? normalizeCatalogImages(checked.data) : undefined
          if (normalized) {
            nextRelease = { ...rest, images: normalized }
          }
        }
        releases.push(validated ? deepFreeze(nextRelease) : nextRelease)
      }
      if (shouldYield(hasMoreWork)) {
        await yieldToEventLoop()
        sliceStart = performance.now()
      }
    }
    if (entryChanged) {
      anyPluginChanged = true
      if (validated) {
        Object.freeze(releases)
        plugins.push(Object.freeze({ ...entry, releases }))
      } else {
        plugins.push({ ...entry, releases })
      }
    } else {
      plugins.push(entry)
    }
  }
  if (!anyPluginChanged && validated) {
    return marketplace
  }
  if (validated) {
    Object.freeze(plugins)
    const nextMarketplace: PluginMarketplace = Object.freeze({
      name: marketplace.name,
      owner: marketplace.owner,
      plugins
    })
    validatedPluginCatalogListings.add(nextMarketplace)
    return nextMarketplace
  }
  return {
    name: marketplace.name,
    owner: marketplace.owner,
    plugins
  }
}

/** Why before parsing: a newer format may change fields this build would misread, so refuse it
 *  with the fix instead of a list of schema errors. */
export function pluginCatalogVersionError(raw: unknown): string | null {
  const version =
    typeof raw === 'object' && raw !== null && 'catalogVersion' in raw ? raw.catalogVersion : null
  return typeof version === 'number' &&
    Number.isInteger(version) &&
    version > PLUGIN_CATALOG_VERSION
    ? `uses catalog format ${version}; update Orca to browse this catalog`
    : null
}

/** The release this host should offer: the first (newest) it can install, else the one needing
 *  the least newer Orca, so the listing can say "Needs Orca X" with the smallest X. */
export function selectPluginCatalogRelease(
  releases: readonly PluginCatalogRelease[],
  hostVersion: string
): PluginCatalogRelease | undefined {
  const installable = releases.find((release) =>
    satisfiesOrcaEngineRange(hostVersion, `>=${release.minimumOrca}`)
  )
  if (installable) {
    return installable
  }
  return [...releases].sort((a, b) =>
    satisfiesOrcaEngineRange(a.minimumOrca, `>=${b.minimumOrca}`) ? 1 : -1
  )[0]
}
