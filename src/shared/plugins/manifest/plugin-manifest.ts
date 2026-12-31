import { z } from 'zod'
import { lazyZodSchema, unwrapLazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  safePluginDisplayText,
  UNSAFE_PLUGIN_DISPLAY_TEXT_MESSAGE,
  unsafePluginDisplayTextPaths
} from './plugin-display-text'
import { pluginCapabilitySchema } from '../capabilities/plugin-capabilities'
import { orcaEngineRangeSchema } from './plugin-manifest-engine-range'
import {
  pluginContributesFields,
  pluginReservedContributesFields,
  pluginSwitchedContributesFields
} from '../contributions/plugin-contribution-points'
import { pluginIdSchema, pluginRelativePathSchema } from './plugin-manifest-fields'
import { pluginManifestDetailFields } from '../catalog/plugin-detail-fields'
import { PLUGIN_ICON_RULE_TEXT, pluginManifestImageFields } from '../images/plugin-image-fields'
import { validatePluginManifestContributions } from './plugin-manifest-contribution-validation'
import { validatePluginEngineFloor } from './plugin-engine-floor'
import {
  validateOmittedPublisherFloor,
  validateSourceModuleEntryFloor,
  validatePluginManifestV2Rules
} from './plugin-manifest-v2-rules'
import { upgradePluginManifestV1Names } from './plugin-manifest-v1-names'
import {
  pluginPanelIconEngineFloorError,
  withDrawablePluginPanelIcons
} from './plugin-panel-icon-fallback'
import { pluginPanelWhenHiddenWarnings } from './plugin-panel-when-hidden'
import { formatPluginSchemaIssues } from './plugin-schema-issues'
import { pluginApiMajorSchema } from '../workers/plugin-host-api-major'
import {
  pluginFieldDoc,
  pluginPathFieldDoc,
  PLUGIN_DERIVED_PUBLISHER_SINCE,
  PLUGIN_MANIFEST_V2_SINCE,
  PLUGIN_SCHEMA_SINCE_V1,
  PLUGIN_SOURCE_MODULES_SINCE
} from './plugin-schema-field-docs'
import {
  pluginExecutionProfileSchema,
  validatePluginExecutionProfile
} from '../contributions/plugin-execution-profile'

/**
 * Plugin manifest v1 and v2 (`orca-plugin.json` at the plugin root). The
 * `contributes` key names deliberately mirror common Electron-ecosystem
 * manifest conventions so future adapters stay cheap.
 *
 * Lives in `shared` so the desktop app, the headless `orca serve` runtime,
 * the relay, and the CLI validate manifests identically (SSH/remote parity).
 */

const SEMVER_RE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export { satisfiesOrcaEngineRange } from './plugin-manifest-engine-range'

const V1 = PLUGIN_SCHEMA_SINCE_V1
const NEXT = PLUGIN_MANIFEST_V2_SINCE

function createAuthorFields() {
  return {
    name: safePluginDisplayText(z.string().min(1).max(256)).meta(
      pluginFieldDoc('Author or organization name.', V1, ['Acme'])
    ),
    url: z
      .string()
      .max(2048)
      .optional()
      .meta(pluginFieldDoc('Author homepage.', V1, ['https://example.com']))
  }
}
let cachedAuthorFields: ReturnType<typeof createAuthorFields> | undefined
const authorFields = () => (cachedAuthorFields ??= createAuthorFields())
const authorDoc = pluginFieldDoc('Who maintains the plugin.', V1)

function createEnginesFields() {
  return {
    orca: unwrapLazyZodSchema(orcaEngineRangeSchema).meta(
      pluginFieldDoc(
        `Oldest Orca release this plugin runs on, as \`>=x.y.z\`. Raise it to the newest "Since" of any field you use; a format 2 manifest needs at least \`>=${NEXT}\`, because older Orca cannot read format 2.`,
        V1,
        [`>=${NEXT}`]
      )
    )
  }
}
let cachedEnginesFields: ReturnType<typeof createEnginesFields> | undefined
const enginesFields = () => (cachedEnginesFields ??= createEnginesFields())
const enginesDoc = pluginFieldDoc(
  'Host versions this plugin supports. Older hosts refuse to load it.',
  V1
)

// Why one field set: v1 and v2 differ only in the version, `execution`, `$schema`, and strictness.
function createPluginManifestCommonFields() {
  const relativePath = unwrapLazyZodSchema(pluginRelativePathSchema)
  return {
    id: unwrapLazyZodSchema(pluginIdSchema).meta(
      pluginFieldDoc(
        'Plugin id, kebab-case. The install identity is `<publisher>.<id>`, where Orca derives the publisher from the repository owner. The reserved names `constructor` and `prototype` are refused.',
        V1,
        ['gleam-syntax']
      )
    ),
    name: safePluginDisplayText(z.string().min(1).max(256)).meta(
      pluginFieldDoc('Display name.', V1, ['Gleam'])
    ),
    version: z
      .string()
      .regex(SEMVER_RE, 'must be semver')
      .meta(pluginFieldDoc('Plugin version, semver.', V1, ['1.2.0'])),
    description: safePluginDisplayText(z.string().max(4096))
      .optional()
      .meta(pluginFieldDoc('One or two sentences shown in the plugin list.', V1)),
    repository: z
      .string()
      .max(2048)
      .optional()
      .meta(
        pluginFieldDoc('Source repository URL.', V1, ['https://github.com/acme/orca-gleam-syntax'])
      ),
    ...pluginManifestDetailFields(),
    icon: relativePath
      .optional()
      .meta(
        pluginPathFieldDoc(
          `Square image shown beside the plugin name. ${PLUGIN_ICON_RULE_TEXT}`,
          V1,
          ['assets/icon.png']
        )
      ),
    main: relativePath
      .optional()
      .meta(
        pluginPathFieldDoc(
          `Node entry run in an out-of-process plugin worker: a \`.js\`/\`.mjs\` module, or a \`.ts\`/\`.mts\` module that Orca transpiles when it loads (needs \`engines.orca\` \`>=${PLUGIN_SOURCE_MODULES_SINCE}\`). Requires the \`trusted-worker\` execution profile, and is required by it, by \`contributes.events\`, by \`contributes.hooks\` and by any command without an \`action\`.`,
          V1,
          ['dist/main.mjs']
        )
      ),
    contributes: z
      .object({
        ...pluginContributesFields(),
        ...pluginSwitchedContributesFields(),
        ...pluginReservedContributesFields()
      })
      .strict()
      // Why prefault: runs `{}` through the schema, so every family's own default applies.
      .prefault({})
      .meta(pluginFieldDoc('What the plugin adds to Orca. Every point defaults to empty.', V1)),
    capabilities: z
      .array(unwrapLazyZodSchema(pluginCapabilitySchema))
      .max(32)
      .default([])
      .meta(pluginFieldDoc('Host APIs the plugin asks the user to grant. At most 32.', V1))
  }
}
let cachedCommonFields: ReturnType<typeof createPluginManifestCommonFields> | undefined
const pluginManifestCommonFields = () => (cachedCommonFields ??= createPluginManifestCommonFields())

const pluginApiDoc = 'Major version of the plugin host API this plugin targets.'

const pluginManifestV1Object = lazyZodSchema(() => {
  const {
    id,
    name,
    version,
    description,
    repository,
    license,
    homepage,
    icon,
    main,
    contributes,
    capabilities
  } = pluginManifestCommonFields()
  return z.object({
    manifestVersion: z.literal(1),
    id,
    // Why both ids: bare-id global uniqueness is unverifiable without a registry.
    publisher: unwrapLazyZodSchema(pluginIdSchema).meta(
      pluginFieldDoc(
        "Publisher slug, kebab-case. Must be the GitHub or GitLab user or organization that owns the repository (`acme` for `github.com/acme/gleam-syntax`), or the official and community catalogs reject the listing. The reserved names `constructor` and `prototype` are refused. The publishers `stablyai`, `official`, `anthropic`, `openai`, `github` and any starting `orca` (any case), and ids starting `orca-`, install only from Orca's official catalog.",
        V1,
        ['acme']
      )
    ),
    name,
    version,
    description,
    author: z.object(authorFields()).optional().meta(authorDoc),
    repository,
    license,
    homepage,
    icon,
    engines: z.object(enginesFields()).meta(enginesDoc),
    main,
    contributes,
    capabilities,
    pluginApi: unwrapLazyZodSchema(pluginApiMajorSchema).meta(pluginFieldDoc(pluginApiDoc, V1))
  })
})

// Why strict: v2 declares its execution profile, so unknown keys must not smuggle in behavior.
export const pluginManifestV2Object = lazyZodSchema(() => {
  const {
    id,
    name,
    version,
    description,
    repository,
    license,
    homepage,
    icon,
    main,
    contributes,
    capabilities
  } = pluginManifestCommonFields()
  return z
    .object({
      $schema: z
        .string()
        .max(2048)
        .optional()
        .meta(pluginFieldDoc('JSON Schema URL for editor completion. Ignored by Orca.', NEXT)),
      manifestVersion: z
        .literal(2)
        .meta(pluginFieldDoc('Manifest format. Use 2 for new plugins.', NEXT)),
      execution: unwrapLazyZodSchema(pluginExecutionProfileSchema).meta(
        pluginFieldDoc(
          'Most authority the plugin needs, least first: `data` (themes, syntaxes, translations), `declarative` (commands, shortcuts, recipes), `sandboxed-ui` (panels), `trusted-worker` (`main`, events and hooks). Contributions beyond it fail validation.',
          NEXT,
          ['data']
        )
      ),
      id,
      // Why optional: Orca derives the publisher (plugin-publisher-derivation.ts), so a value is ignored.
      publisher: unwrapLazyZodSchema(pluginIdSchema)
        .optional()
        .meta({
          deprecated: true,
          ...pluginFieldDoc(
            `Deprecated: leave it out. Orca derives the publisher from where the plugin comes from, the way a Go module is named by its repository path: the repository owner for the official and community catalogs and for Git URL installs (\`acme\` for \`github.com/acme/gleam-syntax\`), and \`local\` for a folder. A value here is ignored for catalog and Git installs. Leaving it out needs \`engines.orca\` of at least \`>=${PLUGIN_DERIVED_PUBLISHER_SINCE}\`, because older Orca requires it; if you keep it for older Orca, it must equal the repository owner. Reserved owners (\`stablyai\`, \`official\`, \`anthropic\`, \`openai\`, \`github\` and any starting \`orca\`) and ids starting \`orca-\` install only from Orca's official catalog.`,
            V1,
            ['acme']
          )
        }),
      name,
      version,
      description,
      // Why strict here too: format 2 refuses unknown keys at every level; format 1 never did.
      author: z.strictObject(authorFields()).optional().meta(authorDoc),
      repository,
      license,
      homepage,
      icon,
      engines: z.strictObject(enginesFields()).meta(enginesDoc),
      main,
      contributes,
      capabilities,
      ...pluginManifestImageFields(),
      // Why optional: only code calls the host API, so data and declarative plugins leave it out.
      pluginApi: unwrapLazyZodSchema(pluginApiMajorSchema)
        .optional()
        .meta(
          pluginFieldDoc(
            `${pluginApiDoc} Optional (defaults to 1), and refused on \`data\` and \`declarative\` plugins, which never call it.`,
            V1
          )
        )
    })
    .strict()
})

function buildPluginManifestSchema(enforceEngineFloor: boolean) {
  return lazyZodSchema(() => {
    const v1Object = unwrapLazyZodSchema(pluginManifestV1Object)
    const v2Object = unwrapLazyZodSchema(pluginManifestV2Object)
    return z.preprocess(
      upgradePluginManifestV1Names,
      z.discriminatedUnion('manifestVersion', [
        v1Object.superRefine((manifest, ctx) => {
          validatePluginManifestContributions(manifest, ctx)
          const { chatApps } = manifest.contributes
          // Why only this field: format 1 never had a floor, and manifests of today must keep passing.
          if (enforceEngineFloor && chatApps) {
            const used = { engines: manifest.engines, contributes: { chatApps } }
            validatePluginEngineFloor(v1Object, used, ctx)
          }
        }),
        v2Object.superRefine((manifest, ctx) => {
          validatePluginManifestContributions(manifest, ctx)
          validatePluginExecutionProfile(manifest, ctx)
          validatePluginManifestV2Rules(manifest, ctx)
          if (enforceEngineFloor) {
            validatePluginEngineFloor(v2Object, manifest, ctx)
            validateOmittedPublisherFloor(manifest, ctx)
            validateSourceModuleEntryFloor(manifest, ctx)
          }
        })
      ])
    )
  })
}

/** Authoring schema: also refuses an engines.orca below the newest field it uses. */
export const pluginManifestSchema = buildPluginManifestSchema(true)
// Why no floor at runtime: the floor only lets older hosts say "requires Orca X"; a host that
// parses every field and meets engines.orca runs the plugin fine, so refusing it strands installs.
const hostPluginManifestSchema = buildPluginManifestSchema(false)

/** The manifest file as written; format 2 may leave `publisher` out. */
export type PluginManifest = z.infer<typeof pluginManifestSchema>
/** A manifest whose `publisher` Orca derived from its source (withPluginPublisher). */
export type PluginManifestWithPublisher = PluginManifest & { publisher: string }
export {
  PLUGIN_EVENT_NAMES,
  type PluginEventName
} from '../contributions/plugin-event-contribution'

export const PLUGIN_MANIFEST_FILENAME = 'orca-plugin.json'

/** Canonical install identity: `<publisher>.<id>` (also the install dir name). The publisher
 *  must be the derived one, never the file's own. */
export function qualifiedPluginKey(manifest: { publisher: string; id: string }): string {
  return `${manifest.publisher}.${manifest.id}`
}

type PluginManifestParseResult =
  /** `warnings`: advice that did not stop the load, such as a panel icon shown as `puzzle`. */
  { ok: true; manifest: PluginManifest; warnings?: string[] } | { ok: false; error: string }

function parseWith(schema: typeof pluginManifestSchema, raw: unknown): PluginManifestParseResult {
  const drawable = withDrawablePluginPanelIcons(raw)
  const parsed = unwrapLazyZodSchema(schema).safeParse(drawable.raw)
  if (parsed.success) {
    // Why unique: panels sharing a title and an icon problem would repeat the same line.
    const warnings = [
      ...new Set([
        ...drawable.warnings,
        ...pluginPanelWhenHiddenWarnings(parsed.data.contributes.panels)
      ])
    ]
    return { ok: true, manifest: parsed.data, ...(warnings.length > 0 ? { warnings } : {}) }
  }
  return { ok: false, error: formatPluginSchemaIssues(parsed.error.issues, raw) }
}

/** Strict authoring check (`validate:plugin`, catalog CI, dev folders). */
export function parsePluginManifest(raw: unknown): PluginManifestParseResult {
  const parsed = parseWith(pluginManifestSchema, raw)
  if (!parsed.ok) {
    return parsed
  }
  // Why only here: hosts strip these characters so installed plugins keep loading.
  const unsafe = unsafePluginDisplayTextPaths(raw)
  if (unsafe.length > 0) {
    return {
      ok: false,
      error: unsafe.map((path) => `${path}: ${UNSAFE_PLUGIN_DISPLAY_TEXT_MESSAGE}`).join('; ')
    }
  }
  const iconFloor = pluginPanelIconEngineFloorError(raw)
  return iconFloor ? { ok: false, error: iconFloor } : parsed
}

/** Runtime read for install, discovery and update. Callers must still check engines.orca
 *  against the host, which is what actually gates loading. */
export function parseHostPluginManifest(raw: unknown): PluginManifestParseResult {
  return parseWith(hostPluginManifestSchema, raw)
}

export { isQualifiedPluginKey } from '../frames/plugin-tab-key'
