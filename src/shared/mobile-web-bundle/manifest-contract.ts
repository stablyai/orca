import * as z from 'zod'
import { sha256 } from '../hashing/sha256'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** A reader that sees another value must reject rather than guess at the shape. */
export const MOBILE_WEB_BUNDLE_SCHEMA_VERSION = 1 as const

/** Page build number: shells require their minimum and wall older desktops, and check it before using a newer page feature. 2: opens a shell's `open` target in-document. 3: also hands an `open` for the session on top its pane, and reports which session it shows. 4: draws a desktop's This-device browser tabs as rows. 6: consumes and clears `openIntent`. 7: uses task-relative file paths. 8: acknowledges guarded panes by intent. 9: New workspace starts bot chats too. 10: page scripts run on Huawei Chromium 92. */
export const MOBILE_WEB_PAGE_VERSION = 10

/** The only stable-named asset, and the only one that references the content-addressed names. */
export const MOBILE_WEB_BUNDLE_ENTRYPOINT = 'index.html'

// Permanent host-memory ceilings, independent of per-phase build budgets in the build verifier.
export const MOBILE_WEB_BUNDLE_MAX_ASSETS = 1024
/** Phones released before `app` existed refuse a manifest whose `assets` lists more, so builds keep that list within it. */
export const MOBILE_WEB_BUNDLE_RELEASED_SHELL_MAX_ASSETS = 256
export const MOBILE_WEB_BUNDLE_MAX_TOTAL_BYTES = 32 * 1024 * 1024
export const MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES = 10 * 1024 * 1024
export const MOBILE_WEB_BUNDLE_MAX_ROUTES = 64
export const MOBILE_WEB_BUNDLE_MAX_ROUTE_GRANTS = 16
// What a route's two lists can grant together; released shells cap each list alone, never the pair.
export const MOBILE_WEB_BUNDLE_MAX_GRANTED_ROUTE_GRANTS = 2 * MOBILE_WEB_BUNDLE_MAX_ROUTE_GRANTS
export const MOBILE_WEB_BUNDLE_MAX_CATALOGS = 32
export const MOBILE_WEB_BUNDLE_MAX_SIGNATURES = 8

export const SHA256_PATTERN = /^[a-f0-9]{64}$/
const ASSET_PATH_PATTERN = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/
const WINDOWS_RESERVED_SEGMENT = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
// Canonical lowercase MIME with one charset space: spelling feeds buildId, so variants would give identical bytes multiple ids.
const CONTENT_TYPE_PATTERN = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*(?:; charset=[a-z0-9-]+)?$/
const MAX_ASSET_PATH_LENGTH = 255
const MAX_CONTENT_TYPE_LENGTH = 128
const MAX_DESKTOP_VERSION_LENGTH = 64
const MAX_ROUTE_PATHNAME_LENGTH = 255
const MAX_GRANT_NAME_LENGTH = 64
const UI_LOCALE_PATTERN = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/
/** Rooted, single-slash, no query and no fragment: a phone writes this into its own history. */
const ROUTE_PATHNAME_PATTERN = /^\/(?![/\\])[^?#\s]*$/
/** Plain capabilities or shell verbs native.<domain>.<action>; require at least two native segments to match the shell table and keep verbs grantable per route. */
const GRANT_NAME_PATTERN = /^(?:[a-zA-Z][a-zA-Z0-9]*|native(?:\.[a-z][a-z0-9]*){2,})$/

/** Share grant grammar with bridge init route-grant pairs; desktop and page must validate the same names. */
export const MobileWebBundleGrantNameSchema = lazyZodSchema(() =>
  z.string().min(1).max(MAX_GRANT_NAME_LENGTH).regex(GRANT_NAME_PATTERN)
)

/** Portable bundle-root names: reject traversal and Windows-invalid/device segments. Regex already excludes absolute paths, backslashes, spaces and empty segments. */
function isPortableAssetSegment(segment: string): boolean {
  return (
    segment !== '.' &&
    segment !== '..' &&
    !segment.endsWith('.') &&
    !WINDOWS_RESERVED_SEGMENT.test(segment)
  )
}

export const MobileWebBundleAssetPathSchema = lazyZodSchema(() =>
  z
    .string()
    .max(MAX_ASSET_PATH_LENGTH)
    .regex(ASSET_PATH_PATTERN)
    .refine(
      (path) => path.split('/').every(isPortableAssetSegment),
      'asset path segment must be portable across macOS, Linux, and Windows'
    )
)

export const MobileWebBundleAssetSchema = lazyZodSchema(() =>
  z
    .object({
      path: MobileWebBundleAssetPathSchema,
      sha256: z.string().regex(SHA256_PATTERN),
      byteLength: z.number().int().nonnegative().max(MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES),
      contentType: z.string().min(1).max(MAX_CONTENT_TYPE_LENGTH).regex(CONTENT_TYPE_PATTERN),
      /** Length of the brotli copy at `mobileWebBundleBrotliPath(path)`, present only where it is smaller.
       *  Outside buildId, so phones keep caching and reusing by the raw bytes. */
      brotliByteLength: z
        .number()
        .int()
        .nonnegative()
        .max(MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES)
        .optional(),
      /** A language-catalog chunk: shells that read catalogs from the host skip it; outside buildId. */
      kind: z.literal('catalog').optional()
    })
    .strict()
)

export type MobileWebBundleAsset = z.infer<typeof MobileWebBundleAssetSchema>

/** The build writes each brotli copy next to its asset under this name. */
export function mobileWebBundleBrotliPath(assetPath: string): string {
  return `${assetPath}.br`
}

export const MobileWebBundleCatalogLocaleSchema = lazyZodSchema(() =>
  z.string().max(32).regex(UI_LOCALE_PATTERN)
)

/** A UI-language catalog the host serves on request; phones never download it with the build. */
export const MobileWebBundleCatalogSchema = lazyZodSchema(() =>
  z
    .object({
      locale: MobileWebBundleCatalogLocaleSchema,
      path: MobileWebBundleAssetPathSchema,
      sha256: z.string().regex(SHA256_PATTERN),
      byteLength: z.number().int().nonnegative().max(MOBILE_WEB_BUNDLE_MAX_ASSET_BYTES)
    })
    .strict()
)

export type MobileWebBundleCatalog = z.infer<typeof MobileWebBundleCatalogSchema>

/** The fields buildId hashes; readers with looser optional fields can still recompute it. */
type HashedAsset = Pick<MobileWebBundleAsset, 'path' | 'sha256' | 'byteLength' | 'contentType'>

/** Code-unit order, not `localeCompare`: the sort feeds a content hash, so it must not vary. */
function compareAssetPaths(left: HashedAsset, right: HashedAsset): number {
  if (left.path === right.path) {
    return 0
  }
  return left.path < right.path ? -1 : 1
}

/** Canonical buildId input: path-sorted assets, fixed key order, no whitespace. Sorting here makes the hash independent of caller order. */
export function serializeMobileWebBundleAssets(assets: readonly HashedAsset[]): string {
  return JSON.stringify(
    [...assets].sort(compareAssetPaths).map((asset) => ({
      path: asset.path,
      sha256: asset.sha256,
      byteLength: asset.byteLength,
      contentType: asset.contentType
    }))
  )
}

/** Pure-JS SHA-256 lets phones recompute cached manifest ids; Metro provides no Node core shims. */
export function computeMobileWebBundleId(assets: readonly HashedAsset[]): string {
  const digest = sha256(new TextEncoder().encode(serializeMobileWebBundleAssets(assets)))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Bundle screen with an expo-router pathname pattern, including dynamic segments. Missing required grants selects the native screen.
 * Optional grants enrich a complete screen; only session grants combine both lists. Older desktops omit them and older shells gate required grants alone.
 * Old phone pageRouteSchema is z.looseObject (verified zod 4.4.3), so unknown keys survive. Publish strict bridge pairs via page-route-policy.ts routeViewOf,
 * never forward manifest entries: optional keys would reject the entire strict pair/session. */
export const MobileWebBundleRouteSchema = lazyZodSchema(() =>
  z
    .object({
      pathname: z.string().min(1).max(MAX_ROUTE_PATHNAME_LENGTH).regex(ROUTE_PATHNAME_PATTERN),
      grants: z.array(MobileWebBundleGrantNameSchema).max(MOBILE_WEB_BUNDLE_MAX_ROUTE_GRANTS),
      optionalGrants: z
        .array(MobileWebBundleGrantNameSchema)
        .max(MOBILE_WEB_BUNDLE_MAX_ROUTE_GRANTS)
        .optional(),
      /** The page can draw the wide host area, sidebar included, when `init` says it owns it. */
      canOwnHostArea: z.literal(true).optional(),
      /** This page also renders the narrow host area; legacy ownership remains wide-only. */
      canOwnHostAreaAcrossLayouts: z.literal(true).optional()
    })
    .strict()
)

export type MobileWebBundleRoute = z.infer<typeof MobileWebBundleRouteSchema>

/** The app's own screens (Home, Settings) with the files only they load. A field of their own because released phones refuse an over-long `assets` but ignore this. */
export const MobileWebBundleAppPagesSchema = lazyZodSchema(() =>
  z
    .object({
      assets: z.array(MobileWebBundleAssetSchema).max(MOBILE_WEB_BUNDLE_MAX_ASSETS),
      routes: z.array(MobileWebBundleRouteSchema).max(MOBILE_WEB_BUNDLE_MAX_ROUTES)
    })
    .strict()
)

export type MobileWebBundleAppPages = z.infer<typeof MobileWebBundleAppPagesSchema>

/** An ed25519 signature over `mobileWebPageStatement`; one per key and statement version, so either can change without a gap. */
export const MobileWebBundleSignatureSchema = lazyZodSchema(() =>
  z
    .object({
      version: z.number().int().positive(),
      keyId: z.string().regex(/^[a-z0-9-]{1,64}$/),
      signature: z.string().regex(/^[A-Za-z0-9+/]{86}==$/)
    })
    .strict()
)

/** Every file a build lists, the app pages' own included. */
export function mobileWebBundleAssets<Asset>(manifest: {
  readonly assets: readonly Asset[]
  readonly app?: { readonly assets: readonly Asset[] }
}): Asset[] {
  return manifest.app === undefined
    ? [...manifest.assets]
    : [...manifest.assets, ...manifest.app.assets]
}

function assetListIssue(
  assets: readonly MobileWebBundleAsset[],
  foldedPaths: Set<string>
): string | null {
  let previousPath: string | null = null
  for (const asset of assets) {
    if (previousPath !== null && asset.path <= previousPath) {
      return 'assets must be sorted by path and unique'
    }
    // Case-fold collisions on macOS/Windows would serve one file for two entries, invalidating a hash.
    const folded = asset.path.toLocaleLowerCase('en-US')
    if (foldedPaths.has(folded)) {
      return 'asset paths must not collide when case is folded'
    }
    foldedPaths.add(folded)
    previousPath = asset.path
  }
  return null
}

function validateManifestInvariants(
  manifest: {
    buildId: string
    entrypoint: string
    totalBytes: number
    minCompatibleRuntimeProtocolVersion: number
    runtimeProtocolVersion: number
    assets: readonly MobileWebBundleAsset[]
    app?: MobileWebBundleAppPages
    catalogs?: readonly MobileWebBundleCatalog[]
  },
  context: z.RefinementCtx
): void {
  const catalogLocales = new Set(manifest.catalogs?.map((catalog) => catalog.locale))
  if (catalogLocales.size !== (manifest.catalogs?.length ?? 0)) {
    context.addIssue({
      code: 'custom',
      path: ['catalogs'],
      message: 'catalogs must name each locale once'
    })
    return
  }
  // Return on cheap failures before hashing; zod refines even after the asset-count ceiling fails.
  if (mobileWebBundleAssets(manifest).length > MOBILE_WEB_BUNDLE_MAX_ASSETS) {
    // Each list may be within its own limit.
    context.addIssue({ code: 'custom', path: ['assets'], message: 'too many assets in all' })
    return
  }
  const foldedPaths = new Set<string>()
  const listIssue = [manifest.assets, manifest.app?.assets ?? []]
    .map((assets) => assetListIssue(assets, foldedPaths))
    .find((issue) => issue !== null)
  if (listIssue) {
    context.addIssue({ code: 'custom', path: ['assets'], message: listIssue })
    return
  }
  // Of `assets` alone: it is what a released phone downloads and adds up.
  const summedBytes = manifest.assets.reduce((total, asset) => total + asset.byteLength, 0)
  // Verify declared totals or totalBytes:0 could hide 256 × 10 MiB assets.
  if (summedBytes !== manifest.totalBytes) {
    context.addIssue({
      code: 'custom',
      path: ['totalBytes'],
      message: 'totalBytes must equal the sum of asset byte lengths'
    })
    return
  }
  if (!manifest.assets.some((asset) => asset.path === manifest.entrypoint)) {
    context.addIssue({
      code: 'custom',
      path: ['entrypoint'],
      message: 'entrypoint must be one of the listed assets'
    })
    return
  }
  if (manifest.minCompatibleRuntimeProtocolVersion > manifest.runtimeProtocolVersion) {
    context.addIssue({
      code: 'custom',
      path: ['minCompatibleRuntimeProtocolVersion'],
      message: 'protocol window must not be inverted'
    })
    return
  }
  // Recompute stale ids so changed bytes cannot use an already trusted cache key.
  if (manifest.buildId !== computeMobileWebBundleId(manifest.assets)) {
    context.addIssue({
      code: 'custom',
      path: ['buildId'],
      message: 'buildId must be the content hash of the asset list'
    })
  }
}

/** Strict desktop writer with literal schemaVersion; loose, version-unpinned phone readers allow additive optional fields.
 * Unknown keys may survive loose reads; removals or meaning changes require a schemaVersion bump. */
export const MobileWebBundleManifestSchema = lazyZodSchema(() =>
  z
    .object({
      schemaVersion: z.literal(MOBILE_WEB_BUNDLE_SCHEMA_VERSION),
      buildId: z.string().regex(SHA256_PATTERN),
      /** The app version that produced the bundle; the update wall's only honest age source. */
      desktopVersion: z.string().min(1).max(MAX_DESKTOP_VERSION_LENGTH),
      minCompatibleRuntimeProtocolVersion: z.number().int().nonnegative(),
      runtimeProtocolVersion: z.number().int().nonnegative(),
      /** `MOBILE_WEB_PAGE_VERSION` at build time; absent from a desktop older than the field. */
      pageVersion: z.number().int().nonnegative().optional(),
      entrypoint: z.literal(MOBILE_WEB_BUNDLE_ENTRYPOINT),
      totalBytes: z.number().int().nonnegative().max(MOBILE_WEB_BUNDLE_MAX_TOTAL_BYTES),
      assets: z
        .array(MobileWebBundleAssetSchema)
        .min(1)
        .max(MOBILE_WEB_BUNDLE_RELEASED_SHELL_MAX_ASSETS),
      app: MobileWebBundleAppPagesSchema.optional(),
      /** Added after the build by the release workflow; a build without one never draws the app's own screens. */
      signatures: z
        .array(MobileWebBundleSignatureSchema)
        .max(MOBILE_WEB_BUNDLE_MAX_SIGNATURES)
        .optional(),
      /** Outside buildId’s asset hash; routes derive from the same source tree as the script, so identical assets imply identical routes. */
      routes: z.array(MobileWebBundleRouteSchema).max(MOBILE_WEB_BUNDLE_MAX_ROUTES),
      /** The same catalogs as JSON for `mobileWeb.bundle.localeCatalog`; host-only, outside `assets` and buildId. */
      catalogs: z.array(MobileWebBundleCatalogSchema).max(MOBILE_WEB_BUNDLE_MAX_CATALOGS).optional()
    })
    .strict()
    .superRefine(validateManifestInvariants)
)

export type MobileWebBundleManifest = z.infer<typeof MobileWebBundleManifestSchema>

/** The running host's reader: a newer install updated in place may add schema-v1 fields, which it drops so it serves only what it supports. */
export const InstalledMobileWebBundleManifestSchema = lazyZodSchema(() =>
  z
    .object({
      ...MobileWebBundleManifestSchema.shape,
      assets: z
        .array(z.object(MobileWebBundleAssetSchema.shape))
        .min(1)
        .max(MOBILE_WEB_BUNDLE_MAX_ASSETS),
      app: z
        .object({
          assets: z
            .array(z.object(MobileWebBundleAssetSchema.shape))
            .max(MOBILE_WEB_BUNDLE_MAX_ASSETS),
          routes: z
            .array(z.object(MobileWebBundleRouteSchema.shape))
            .max(MOBILE_WEB_BUNDLE_MAX_ROUTES)
        })
        .optional(),
      signatures: z
        .array(z.object(MobileWebBundleSignatureSchema.shape))
        .max(MOBILE_WEB_BUNDLE_MAX_SIGNATURES)
        .optional(),
      routes: z.array(z.object(MobileWebBundleRouteSchema.shape)).max(MOBILE_WEB_BUNDLE_MAX_ROUTES),
      catalogs: z
        .array(z.object(MobileWebBundleCatalogSchema.shape))
        .max(MOBILE_WEB_BUNDLE_MAX_CATALOGS)
        .optional()
    })
    .superRefine(validateManifestInvariants)
)
