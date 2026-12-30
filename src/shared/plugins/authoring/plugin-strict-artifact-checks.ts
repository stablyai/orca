import { z } from 'zod'
import {
  isPlausiblePluginIconSvg,
  parsePluginIconThemeArtifact,
  pluginIconThemeIconRefs
} from '../artifacts/plugin-icon-theme-artifact'
import { checkPluginLanguagePackForAuthoring } from '../artifacts/plugin-language-pack-artifact'
import type { EnglishSourceLookup } from '../languages/plugin-translation-string-policy'
import {
  parsePluginGrammarArtifact,
  parsePluginLanguageConfiguration
} from '../artifacts/plugin-syntax-artifact'
import { parsePluginTerminalThemeArtifact } from '../artifacts/plugin-terminal-theme-artifact'
import { parsePluginAppThemeArtifact } from '../artifacts/plugin-theme-artifact'
import {
  PLUGIN_MOTION_ARTIFACT_PRESET_LIMIT,
  parsePluginMotionArtifact
} from '../artifacts/plugin-motion-preset-artifact'
import { PLUGIN_FILE_BYTE_ORDER_MARK_ERROR } from '../installation/plugin-file-validation'
import type { PluginManifest } from '../manifest/plugin-manifest'
import { formatPluginSchemaIssues } from '../manifest/plugin-schema-issues'
import { withoutByteOrderMark } from '../../text/byte-order-mark'
import { errorMessage } from '../../errors/error-message'

/** Reads a plugin file by its manifest path (always `/`); null when it does not exist. */
export type PluginArtifactTextReader = (manifestPath: string) => string | null

const THEME_POINTS = ['themes', 'terminalThemes', 'iconThemes'] as const
const THEME_PARSERS: Record<(typeof THEME_POINTS)[number], (raw: string) => unknown> = {
  themes: (raw) => parsePluginAppThemeArtifact(raw, 'strict'),
  terminalThemes: (raw) => parsePluginTerminalThemeArtifact(raw, 'strict'),
  iconThemes: (raw) => parsePluginIconThemeArtifact(raw, 'strict')
}

// Why: Orca drops an icon theme whose SVG is missing or not an SVG only once a user picks it.
function iconSvgErrors(read: PluginArtifactTextReader, themeText: string | null): string[] {
  if (themeText === null) {
    return []
  }
  let artifact: ReturnType<typeof parsePluginIconThemeArtifact>
  try {
    artifact = parsePluginIconThemeArtifact(themeText, 'strict')
  } catch {
    return []
  }
  const paths = new Set(pluginIconThemeIconRefs(artifact))
  return [...paths].flatMap((path) => {
    const svg = read(path)
    if (svg === null) {
      return [`${path}: file not found`]
    }
    return isPlausiblePluginIconSvg(svg) ? [] : [`${path}: not an SVG image`]
  })
}

// Why: Orca skips a missing background image silently at runtime, so authors hear about it here.
function themeBackgroundErrors(read: PluginArtifactTextReader, themeText: string | null): string[] {
  if (themeText === null) {
    return []
  }
  try {
    const background = parsePluginAppThemeArtifact(themeText, 'strict').background
    return [background?.path, background?.videoPath].flatMap((path) =>
      path !== undefined && read(path) === null ? [`${path}: file not found`] : []
    )
  } catch {
    return []
  }
}

function detail(error: unknown, text: string | null): string {
  if (error instanceof z.ZodError) {
    let input: unknown = null
    try {
      input = text === null ? null : JSON.parse(text)
    } catch {
      input = null
    }
    return formatPluginSchemaIssues(error.issues, input)
  }
  return errorMessage(error)
}

function check(read: PluginArtifactTextReader, path: string, parse: (text: string) => void) {
  const text = read(path)
  if (text === null) {
    return 'file not found'
  }
  try {
    parse(text)
    return null
  } catch (error) {
    return detail(error, text)
  }
}

/**
 * Author-time checks of every content artifact, strictly. Why: Orca skips unknown theme tokens,
 * icon slots and unsafe syntax settings at load, so authors would only learn about a typo here.
 * Protected language-pack copy is a warning instead (see strictPluginArtifactWarnings).
 */
export function strictPluginArtifactErrors(
  manifest: PluginManifest,
  read: PluginArtifactTextReader,
  // Why optional: the packaged CLI ships no English catalog, so it checks only source-free rules.
  english?: EnglishSourceLookup
): string[] {
  const c = manifest.contributes
  const themeErrors = THEME_POINTS.flatMap((point) =>
    c[point].flatMap((contribution) => {
      const error = check(read, contribution.path, THEME_PARSERS[point])
      return error
        ? [`contributes.${point} "${contribution.id}" (${contribution.path}): ${error}`]
        : []
    })
  )
  const packErrors = c.languagePacks.flatMap((pack) => {
    const error = check(read, pack.path, (text) => {
      const parsed = checkPluginLanguagePackForAuthoring(text, english)
      if (!parsed.ok) {
        throw new Error(parsed.error)
      }
    })
    return error ? [`contributes.languagePacks "${pack.locale}" (${pack.path}): ${error}`] : []
  })
  // Why collect across files: Orca combines a plugin's motion files under one 16-preset limit and
  // refuses duplicate preset ids only when it reconciles the plugin, so authoring checks both too.
  const motionPresetErrors: string[] = []
  const motionPresetPaths = new Map<string, string[]>()
  let motionPresetCount = 0
  for (const contribution of c.motionPresets) {
    const text = read(contribution.path)
    if (text === null) {
      motionPresetErrors.push(
        `contributes.motionPresets "${contribution.id}" (${contribution.path}): file not found`
      )
      continue
    }
    let parsed: ReturnType<typeof parsePluginMotionArtifact>
    try {
      parsed = parsePluginMotionArtifact(text, 'strict')
    } catch (error) {
      motionPresetErrors.push(
        `contributes.motionPresets "${contribution.id}" (${contribution.path}): ${detail(error, text)}`
      )
      continue
    }
    motionPresetCount += parsed.presets.length
    for (const preset of parsed.presets) {
      const paths = motionPresetPaths.get(preset.id) ?? []
      paths.push(contribution.path)
      motionPresetPaths.set(preset.id, paths)
    }
  }
  for (const [id, paths] of motionPresetPaths) {
    if (paths.length > 1) {
      motionPresetErrors.push(
        `contributes.motionPresets: duplicate preset id "${id}" in ${paths.join(', ')}`
      )
    }
  }
  if (motionPresetCount > PLUGIN_MOTION_ARTIFACT_PRESET_LIMIT) {
    motionPresetErrors.push(
      `contributes.motionPresets: a plugin may publish at most ${PLUGIN_MOTION_ARTIFACT_PRESET_LIMIT} motion presets (found ${motionPresetCount})`
    )
  }
  const syntaxErrors = c.syntaxes.flatMap((syntax) => {
    const grammar = check(read, syntax.path, (text) =>
      parsePluginGrammarArtifact(text, syntax.scopeName)
    )
    const configuration = syntax.configuration
      ? check(read, syntax.configuration, (text) =>
          parsePluginLanguageConfiguration(text, 'strict')
        )
      : null
    return [
      ...(grammar ? [`contributes.syntaxes "${syntax.id}" (${syntax.path}): ${grammar}`] : []),
      ...(configuration
        ? [`contributes.syntaxes "${syntax.id}" (${syntax.configuration}): ${configuration}`]
        : [])
    ]
  })
  // Why BOM only: validatePluginInstallContent already parses recipes through the BOM-tolerant reader.
  const vmRecipeErrors = c.vmRecipes.flatMap((recipe) => {
    const text = read(recipe.path)
    return text !== null && withoutByteOrderMark(text) !== text
      ? [`contributes.vmRecipes (${recipe.path}): ${PLUGIN_FILE_BYTE_ORDER_MARK_ERROR}`]
      : []
  })
  const svgErrors = c.iconThemes.flatMap((theme) =>
    iconSvgErrors(read, read(theme.path)).map(
      (error) => `contributes.iconThemes "${theme.id}" (${theme.path}): ${error}`
    )
  )
  const backgroundErrors = c.themes.flatMap((theme) =>
    themeBackgroundErrors(read, read(theme.path)).map(
      (error) => `contributes.themes "${theme.id}" (${theme.path}): ${error}`
    )
  )
  return [
    ...themeErrors,
    ...svgErrors,
    ...backgroundErrors,
    ...motionPresetErrors,
    ...packErrors,
    ...syntaxErrors,
    ...vmRecipeErrors
  ]
}

/** Problems Orca handles safely at load but authors should know about; never block a release. */
export function strictPluginArtifactWarnings(
  manifest: PluginManifest,
  read: PluginArtifactTextReader
): string[] {
  return manifest.contributes.languagePacks.flatMap((pack) => {
    const text = read(pack.path)
    const parsed = text === null ? null : checkPluginLanguagePackForAuthoring(text)
    if (!parsed?.ok || parsed.ignoredProtectedStrings === 0) {
      return []
    }
    const count = parsed.ignoredProtectedStrings
    return [
      `contributes.languagePacks "${pack.locale}" (${pack.path}): ${count} protected ${count === 1 ? 'string is' : 'strings are'} ignored; Orca always shows its own text for security dialogs`
    ]
  })
}
