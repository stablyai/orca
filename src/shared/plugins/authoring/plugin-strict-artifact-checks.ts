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
import { PLUGIN_FILE_BYTE_ORDER_MARK_ERROR } from '../installation/plugin-file-validation'
import { normalizePluginManifestEntryPath } from '../installation/plugin-path-safety'
import type { PluginManifest } from '../manifest/plugin-manifest'
import { formatPluginSchemaIssues } from '../manifest/plugin-schema-issues'
import { withoutByteOrderMark } from '../../text/byte-order-mark'
import { errorMessage } from '../../errors/error-message'

/** Reads a plugin file by its manifest path (always `/`); null when it does not exist. */
export type PluginArtifactTextReader = (manifestPath: string) => string | null

const THEME_POINTS = ['themes', 'terminalThemes', 'iconThemes'] as const

function themeAssetErrors(
  read: PluginArtifactTextReader,
  path: string,
  kind: 'icon' | 'background'
): string[] {
  try {
    const contents = read(path)
    if (contents === null) {
      return [`${path}: file not found`]
    }
    return kind === 'icon' && !isPlausiblePluginIconSvg(contents)
      ? [`${path}: not an SVG image`]
      : []
  } catch {
    return [`${path}: could not read file`]
  }
}

function themeFileErrors(
  read: PluginArtifactTextReader,
  point: (typeof THEME_POINTS)[number],
  path: string
): string[] {
  let text: string | null = null
  try {
    text = read(path)
    if (text === null) {
      return ['file not found']
    }
    if (point === 'terminalThemes') {
      parsePluginTerminalThemeArtifact(text, 'strict')
      return []
    }
    if (point === 'iconThemes') {
      const icons = parsePluginIconThemeArtifact(text, 'strict')
      const paths = new Set(pluginIconThemeIconRefs(icons))
      return [...paths].flatMap((icon) => themeAssetErrors(read, icon, 'icon'))
    }
    const { background } = parsePluginAppThemeArtifact(text, 'strict')
    return [background?.path, background?.videoPath].flatMap((image) =>
      image ? themeAssetErrors(read, image, 'background') : []
    )
  } catch (error) {
    return [text === null ? 'could not read file' : detail(error, text)]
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
  const readTheme = (path: string) => read(normalizePluginManifestEntryPath(path))
  const themeErrors = THEME_POINTS.flatMap((point) =>
    c[point].flatMap((contribution) =>
      themeFileErrors(readTheme, point, contribution.path).map(
        (error) => `contributes.${point} "${contribution.id}" (${contribution.path}): ${error}`
      )
    )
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
  return [...themeErrors, ...packErrors, ...syntaxErrors, ...vmRecipeErrors]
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
