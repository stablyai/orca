import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isCatalogObject } from '../../i18n/i18n-catalog-object'
import {
  checkPluginLanguagePackForAuthoring,
  isProtectedPluginTranslationPath,
  parsePluginLanguagePackArtifact,
  validatePluginLanguagePackCatalog
} from '../artifacts/plugin-language-pack-artifact'
import {
  isUsablePluginLanguagePack,
  pluginLanguagePackCoverage,
  translatableCatalogPaths
} from './plugin-language-pack-coverage'
import { isProtectedCopyPath, protectedCopyKeys } from './plugin-protected-copy'
import { translatablePluginChromePaths } from './plugin-translatable-chrome'
import { englishSourceLookup } from './plugin-translation-string-policy'

const ROOT = 'auto.components.settings.'

const EXPECTED_CHROME: Record<string, string[]> = {
  PluginsSettingsSection: [
    'title',
    'systemLabel',
    'install',
    'loading',
    'empty',
    'emptyTitle',
    'noInstalledResults',
    'noInstalledResultsTitle'
  ],
  PluginMarketplaceBrowser: [
    'manageSources',
    'addSource',
    'refresh',
    'refreshing',
    'loading',
    'tryAgain',
    'clearSearch',
    'empty',
    'emptyTitle',
    'noInstalled',
    'noInstalledTitle',
    'noResults',
    'noResultsTitle',
    'noSourcesTitle'
  ],
  PluginDevelopmentSection: [
    'title',
    'add',
    'remove',
    'pathLabel',
    'pathRequired',
    'placeholder',
    'dialogTitle'
  ],
  PluginManager: [
    'allInstalledTitle',
    'browseAll',
    'catalogLoading',
    'noResultsTitle',
    'noneInstalledTitle',
    'resultCount',
    'resultCountOne',
    'showInstalled',
    'shownOf',
    'sources',
    'updatesTitle'
  ],
  PluginFilterPopover: ['catalog', 'catalogLabel', 'clear', 'kind'],
  PluginListEmptyStates: ['clearBoth', 'noFilterMatches'],
  PluginAddMenu: ['add', 'sources'],
  PluginSettingsMenu: ['label', 'development'],
  PluginManagerRows: ['details'],
  PluginDetailPage: ['back', 'backToPlugin', 'info', 'version', 'latest', 'categories'],
  PluginDetailInfo: ['installs', 'license', 'previous', 'updated', 'whatsNew'],
  PluginPageHero: ['screenshots', 'openScreenshot', 'position', 'previous', 'next'],
  PluginSettingsSection: ['title'],
  PluginDetailSections: [
    'typeAppTheme',
    'typeIconTheme',
    'typeLanguagePack',
    'typeSyntax',
    'typeTerminalTheme',
    'changeShortcuts',
    'logs'
  ],
  pluginContributions: ['dark', 'light', 'font'],
  PluginSettingsRow: ['viewLogs', 'loadingLogs', 'noLogs', 'logCount'],
  PluginContributionActionCommand: ['seeLogs'],
  'plugins.search': [
    'title',
    'description',
    'install',
    'permissions',
    'logs',
    'development',
    'aliases'
  ]
}
const EXPECTED_PATHS = Object.entries(EXPECTED_CHROME).flatMap(([namespace, keys]) =>
  keys.map((key) => `${ROOT}${namespace}.${key}`)
)

// Dropped during review, or kept protected by rule R1–R7 (trust status, behavior claims,
// failures, lifecycle actions, provenance, version requirements, language escape).
const BLOCKED = [
  'PluginInUseAction.use',
  'PluginInUseAction.useName',
  'PluginInUseAction.inUse',
  'PluginInUseAction.inUseDark',
  'PluginInUseAction.inUseLight',
  'PluginFilterPopover.agents',
  'PluginFilterPopover.codeLanguages',
  'PluginFilterPopover.commands',
  'PluginFilterPopover.editors',
  'PluginFilterPopover.games',
  'PluginFilterPopover.icons',
  'PluginFilterPopover.integrations',
  'PluginFilterPopover.remoteVms',
  'PluginFilterPopover.themes',
  'PluginFilterPopover.translations',
  'PluginContributionActionPanel.open',
  'PluginContributionActionPanel.openName',
  'PluginManager.refreshLabel',
  'PluginManager.retry',
  'PluginsSettingsSection.alpha',
  'PluginsSettingsSection.fileTypeSuggestionsLabel',
  'pluginContributions.statusBar',
  'PluginManagerRows.viewError',
  'PluginManagerRows.copyId',
  'PluginManagerRows.copied',
  'PluginListEmptyStates.pageGone',
  'PluginSettingsRow.moreActions',
  'PluginContributionActionCommand.needsWorkspace',
  'PluginContributionActionPanel.needsWorkspace',
  'PluginContributionActionNewFile.create',
  'PluginSettingsSection.reset',
  'PluginSettingsSection.resetSetting',
  'PluginThemeUseNow.label',
  'PluginThemeUseNow.useForLight',
  'PluginThemeUseNow.useForDark',
  'PluginThemeUseNow.assignedLight',
  'PluginThemeUseNow.assignedDark',
  'pluginContributions.newFileMenu',
  'PluginDetailSections.copyLogs',
  'PluginContributionActionSyntax.openExtension',
  'PluginContributionActionSyntax.openFilename',
  'PluginManager.verified',
  'PluginManager.unverified',
  'PluginManagerRows.bundledWithOrca',
  'PluginManagerRows.requiredByTeam',
  'PluginChips.devUnverified',
  'PluginStatus.blocked',
  'PluginConsentDialog.capability.terminalRun',
  'PluginDetailSections.typeWorker',
  'PluginDetailSections.noAccessReach',
  'PluginSettingsMenu.autoUpdateLabel',
  'PluginDevelopmentSection.reviewHelp',
  'PluginsAlphaNotice.body',
  'PluginManager.catalogFailedTitle',
  'PluginManager.sourceStaleTitle',
  'PluginManagerRows.copyFailed',
  'PluginDetailPage.stoppedTitle',
  'pluginInstallAction.mismatch',
  'PluginManagerRows.remove',
  'PluginManagerRows.rollbackTo',
  'PluginManagerRows.installName',
  'PluginInstallConsent.install',
  'PluginConsentDialog.enable',
  'PluginContributionActionCommand.run',
  'PluginDetailPage.bundled',
  'PluginDetailPage.localFolder',
  'PluginDetailPage.gitUrl',
  'PluginDetailPage.repository',
  'PluginDetailPage.pluginId',
  'PluginManagerRows.copyContentHash',
  'PluginAuthor.gitClaim',
  'PluginDetailPage.needsOrcaTitle',
  'PluginDetailPage.requires',
  'PluginContributionActionLanguage.switchBack',
  'pluginThemeApply.switchBack',
  'pluginContributions.languageCoverage'
].map((key) => `${ROOT}${key}`)

const english: Record<string, unknown> = JSON.parse(
  readFileSync(resolve('src/renderer/src/i18n/locales/en.json'), 'utf8')
)

function englishText(path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>((node, key) => (isCatalogObject(node) ? node[key] : undefined), english)
}

function catalogWith(entries: Record<string, string>): Record<string, unknown> {
  const catalog: Record<string, unknown> = {}
  for (const [path, text] of Object.entries(entries)) {
    const segments = path.split('.')
    let node = catalog
    for (const segment of segments.slice(0, -1)) {
      const child: Record<string, unknown> = isCatalogObject(node[segment]) ? node[segment] : {}
      node[segment] = child
      node = child
    }
    node[segments.at(-1)!] = text
  }
  return catalog
}

function leafPaths(catalog: Record<string, unknown>, prefix = ''): string[] {
  return Object.entries(catalog).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof value === 'string') {
      return value ? [path] : []
    }
    return isCatalogObject(value) ? leafPaths(value, path) : []
  })
}

/** The shortest plugin-namespace prefix that is neither exempt nor above exempt chrome: where the walk stops. */
function firstBlockedPath(path: string): string {
  const segments = path.split('.')
  for (let length = ROOT.split('.').length; length < segments.length; length += 1) {
    const prefix = segments.slice(0, length).join('.')
    if (
      !EXPECTED_PATHS.includes(prefix) &&
      !EXPECTED_PATHS.some((exempt) => exempt.startsWith(`${prefix}.`))
    ) {
      return prefix
    }
  }
  return path
}

describe('translatable plugin chrome', () => {
  it('is exactly the reviewed set of 90 paths', () => {
    expect(translatablePluginChromePaths().sort()).toEqual([...EXPECTED_PATHS].sort())
    expect(EXPECTED_PATHS).toHaveLength(90)
  })

  it.each(EXPECTED_PATHS)('%s is live English plugin chrome outside protected copy', (path) => {
    expect(typeof englishText(path)).toBe('string')
    expect(isProtectedCopyPath(path)).toBe(false)
    expect(path.startsWith(ROOT) && /^plugin/i.test(path.slice(ROOT.length))).toBe(true)
  })

  it.each(EXPECTED_PATHS)('lets a language pack translate %s', (path) => {
    const parsed = parsePluginLanguagePackArtifact(JSON.stringify(catalogWith({ [path]: 'Ü' })))
    expect(parsed.ok && leafPaths(parsed.catalog)).toEqual([path])
  })

  it.each(BLOCKED)('keeps %s protected', (path) => {
    expect(typeof englishText(path)).toBe('string')
    expect(isProtectedPluginTranslationPath(path)).toBe(true)
    expect(parsePluginLanguagePackArtifact(JSON.stringify(catalogWith({ [path]: 'Ü' })))).toEqual({
      ok: false,
      error: `catalog cannot replace protected security copy at ${firstBlockedPath(path)}`
    })
  })

  it.each([
    // Near-prefixes of exempt paths are not their ancestors.
    `${ROOT}PluginManager.sourcesExtra`,
    `${ROOT}PluginManagerX.details`,
    `${ROOT}PluginManage.details`,
    // An object in place of an exempt leaf does not open a subtree.
    `${ROOT}plugins.search.aliases.extra`,
    `${ROOT}plugins.search.unknown`
  ])('rejects %s', (path) => {
    expect(parsePluginLanguagePackArtifact(JSON.stringify(catalogWith({ [path]: 'Ü' })))).toEqual({
      ok: false,
      error: `catalog cannot replace protected security copy at ${firstBlockedPath(path)}`
    })
  })

  describe('a pack mixing exempt chrome with protected siblings', () => {
    const raw = JSON.stringify(
      catalogWith({
        [`${ROOT}PluginManager.sources`]: 'Quellen…',
        [`${ROOT}PluginManager.verified`]: 'geprüft',
        [`${ROOT}PluginManagerRows.details`]: 'Details',
        [`${ROOT}PluginManagerRows.installName`]: '{{value0}} ansehen',
        [`${ROOT}PluginInUseAction.use`]: 'Nutzen',
        [`${ROOT}PluginInUseAction.useName`]: '{{value0}} nutzen'
      })
    )

    it('rejects strictly at the first protected entry', () => {
      expect(parsePluginLanguagePackArtifact(raw)).toMatchObject({ ok: false })
    })

    it('keeps only the exempt chrome when loading tolerantly', () => {
      const parsed = parsePluginLanguagePackArtifact(raw, 'tolerant')
      expect(parsed.ok && leafPaths(parsed.catalog).sort()).toEqual([
        `${ROOT}PluginManager.sources`,
        `${ROOT}PluginManagerRows.details`
      ])
    })

    it('warns authors about every protected string it ignores', () => {
      expect(checkPluginLanguagePackForAuthoring(raw)).toEqual({
        ok: true,
        ignoredProtectedStrings: 4
      })
    })
  })

  it('keeps exactly the translatable English strings when English is loaded as a pack', () => {
    const parsed = validatePluginLanguagePackCatalog(
      english,
      'tolerant',
      englishSourceLookup(english)
    )
    const kept = new Set(parsed.ok ? leafPaths(parsed.catalog) : [])
    expect(kept).toEqual(translatableCatalogPaths(english))
    expect(kept.has(`${ROOT}PluginManager.sources`)).toBe(true)
    expect(kept.has(`${ROOT}plugins.search.aliases`)).toBe(true)
    expect(kept.has(`${ROOT}PluginManager.verified`)).toBe(false)
    expect(kept.has(`${ROOT}PluginConsentDialog.capability.terminalRun`)).toBe(false)
  })

  it('counts only translatable strings toward the 80% usability threshold', () => {
    const englishPaths = new Set(Array.from({ length: 100 }, (_, index) => `fixture.key${index}`))
    const translated = (count: number): Record<string, unknown> =>
      catalogWith({
        ...Object.fromEntries([...englishPaths].slice(0, count).map((path) => [path, 'Ü'])),
        [`${ROOT}PluginManager.verified`]: 'geprüft'
      })
    const coverage79 = pluginLanguagePackCoverage(translated(79), englishPaths)
    const coverage80 = pluginLanguagePackCoverage(translated(80), englishPaths)
    expect([coverage79, isUsablePluginLanguagePack({ coverage: coverage79 })]).toEqual([79, false])
    expect([coverage80, isUsablePluginLanguagePack({ coverage: coverage80 })]).toEqual([80, true])
  })

  it.each([
    'PluginConsentDialog.capability.terminalRun',
    'PluginConsentDialog.fullAccessWarning',
    'pluginError.installReservedIdentity',
    'PluginInstallDialog.resolvedBranch',
    'PluginStatus.needsReview',
    'pluginContributions.editorReplacesViewer',
    'PluginAuthor.gitClaim',
    'PluginChips.devUnverified',
    'pluginInstallAction.mismatch',
    'PluginContributionActionEvents.detail',
    'PluginCardAction.review',
    'PluginInstallConsent.keepOff',
    'PluginContributionActionLanguage.switchBack',
    'pluginThemeApply.switchBack',
    'pluginTryAction.incompleteLanguage'
  ])('protects %s by its @protected-copy file, not only by its namespace', (key) => {
    expect(protectedCopyKeys().has(`${ROOT}${key}`)).toBe(true)
  })
})
