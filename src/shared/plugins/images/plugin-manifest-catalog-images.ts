import { z } from 'zod'
import { pluginRelativePathSchema } from '../manifest/plugin-manifest-fields'
import { readPluginImageHeader, type PluginImageInfo } from './plugin-image-format'
import {
  PLUGIN_IMAGE_RULES,
  pluginImageRuleError,
  pluginManifestImageFields,
  type PluginCatalogImages,
  type PluginImageKind
} from './plugin-image-fields'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Why loose: only the image fields matter here; full manifest checks run at install.
const manifestImagesSchema = lazyZodSchema(() =>
  z.object({
    name: z.string().optional(),
    icon: pluginRelativePathSchema.optional(),
    ...pluginManifestImageFields
  })
)

type CatalogImage = NonNullable<PluginCatalogImages['cover']>

/** Reads one repository file; null when missing or larger than `maxBytes`. */
export type PluginRepositoryFileReader = (
  path: string,
  maxBytes: number
) => Promise<Uint8Array | null>

/** One image a manifest names, with its path in the catalog repository. */
export type ManifestImageReference = {
  kind: Extract<PluginImageKind, 'icon' | 'cover' | 'screenshot'>
  path: string
  alt: string
}

/** The icon, cover and screenshots a manifest names, in that order, without reading them; null
 *  when the manifest's image fields do not parse. `prefix` is the plugin's directory. */
export function manifestImageReferences(
  manifest: unknown,
  prefix: string | undefined
): ManifestImageReference[] | null {
  const parsed = manifestImagesSchema.safeParse(manifest)
  if (!parsed.success) {
    return null
  }
  const { name, icon, cover, screenshots } = parsed.data
  const at = (relative: string): string => (prefix ? `${prefix}/${relative}` : relative)
  return [
    ...(icon ? [{ kind: 'icon' as const, path: at(icon), alt: name ?? 'Plugin icon' }] : []),
    ...(cover ? [{ kind: 'cover' as const, path: at(cover.path), alt: cover.alt }] : []),
    ...(screenshots ?? []).map((shot) => ({
      kind: 'screenshot' as const,
      path: at(shot.path),
      alt: shot.alt
    }))
  ]
}

/**
 * The catalog `images` for a plugin whose files live in the catalog repository, built from the
 * manifest's icon, cover and screenshots. `prefix` is the plugin's directory in that repository.
 * Images that are missing or break the image rules are left out.
 */
export async function catalogImagesFromManifest(input: {
  manifest: unknown
  prefix: string | undefined
  read: PluginRepositoryFileReader
  sha256: (bytes: Uint8Array) => string
  readHeader?: (bytes: Uint8Array) => PluginImageInfo | string
  maxTotalBytes?: number
}): Promise<PluginCatalogImages | null> {
  const references = manifestImageReferences(input.manifest, input.prefix)
  if (!references) {
    return null
  }
  let remaining = input.maxTotalBytes ?? Number.POSITIVE_INFINITY
  const seen = new Set<string>()
  const image = async ({
    kind,
    path,
    alt
  }: ManifestImageReference): Promise<CatalogImage | null> => {
    const maxBytes = Math.min(PLUGIN_IMAGE_RULES[kind].maxBytes, remaining)
    if (maxBytes <= 0) {
      return null
    }
    const bytes = await input.read(path, maxBytes).catch(() => null)
    const info = bytes ? (input.readHeader ?? readPluginImageHeader)(bytes) : 'missing'
    if (!bytes || typeof info === 'string' || pluginImageRuleError(kind, info, bytes.byteLength)) {
      return null
    }
    const sha256 = input.sha256(bytes)
    if (!seen.has(sha256)) {
      seen.add(sha256)
      remaining = Math.max(0, remaining - bytes.byteLength)
    }
    return { path, alt, sha256, width: info.width, height: info.height }
  }
  let iconImage: CatalogImage | null = null
  let coverImage: CatalogImage | null = null
  const shots: CatalogImage[] = []
  for (const reference of references) {
    const found = await image(reference)
    if (reference.kind === 'icon') {
      iconImage = found
    } else if (reference.kind === 'cover') {
      coverImage = found
    } else if (found) {
      shots.push(found)
    }
  }
  const images: PluginCatalogImages = {
    ...(iconImage ? { icon: iconImage } : {}),
    ...(coverImage ? { cover: coverImage } : {}),
    ...(shots.length ? { screenshots: shots } : {})
  }
  return Object.keys(images).length ? images : null
}
