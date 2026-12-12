// Why: the protected-translation prefix is deliberately broad so a consent
// surface added tomorrow is covered the day it lands — the lesson from
// PluginConsentProvenance. That breadth also catches copy that carries no
// security meaning at all: section titles, empty states, search affordances,
// and the local development form. A language pack that cannot translate
// "Refresh" leaves the plugins pane half-translated in every locale.
//
// This list is the narrow exception, and it is a list of exact paths rather
// than a pattern on purpose: anything new stays protected until someone
// deliberately adds it here, so the fail-safe survives.
//
// A path belongs here only if rewriting it cannot mislead the person deciding
// whether to trust a plugin. That rules out, and this list therefore omits:
//
//   - trust badges and status — verified, unverified, bundled, required by
//     your team, installed, blocked, running;
//   - what a plugin adds, can reach or does, and plugin policy — consent and
//     capability copy, code-running contribution types, auto-update, the
//     development-folder rules, the alpha notice. Swapping any of these for
//     reassuring text is the attack;
//   - failure and trust-event copy. Every `*Failed`, crash, stale or
//     "changed while you were here" string stays protected, so the boundary is
//     a rule rather than a judgement call per message;
//   - controls that install, enable, update, review, remove, roll back, run,
//     create files or change settings, even when the change is reversible;
//   - provenance and identity — source labels such as Bundled with Orca, Local
//     folder and Git URL, the repository, plugin ID and content hash;
//   - version requirements, the language switch and its Switch back escape
//     hatch, and a language pack's own coverage;
//   - category names, which a pack could swap to disguise what a plugin is;
//   - any string whose placeholder names what an action targets, since a pack
//     may drop the placeholder.
const TRANSLATABLE_PLUGIN_CHROME = new Set([
  // Plugins pane frame: headings and list states, no claims about behavior.
  'auto.components.settings.PluginsSettingsSection.title',
  'auto.components.settings.PluginsSettingsSection.systemLabel',
  'auto.components.settings.PluginsSettingsSection.install',
  'auto.components.settings.PluginsSettingsSection.loading',
  'auto.components.settings.PluginsSettingsSection.empty',
  'auto.components.settings.PluginsSettingsSection.emptyTitle',
  'auto.components.settings.PluginsSettingsSection.noInstalledResults',
  'auto.components.settings.PluginsSettingsSection.noInstalledResultsTitle',
  // Marketplace browser chrome: refresh, search, and empty states.
  'auto.components.settings.PluginMarketplaceBrowser.manageSources',
  'auto.components.settings.PluginMarketplaceBrowser.addSource',
  'auto.components.settings.PluginMarketplaceBrowser.refresh',
  'auto.components.settings.PluginMarketplaceBrowser.refreshing',
  'auto.components.settings.PluginMarketplaceBrowser.loading',
  'auto.components.settings.PluginMarketplaceBrowser.tryAgain',
  'auto.components.settings.PluginMarketplaceBrowser.clearSearch',
  'auto.components.settings.PluginMarketplaceBrowser.empty',
  'auto.components.settings.PluginMarketplaceBrowser.emptyTitle',
  'auto.components.settings.PluginMarketplaceBrowser.noInstalled',
  'auto.components.settings.PluginMarketplaceBrowser.noInstalledTitle',
  'auto.components.settings.PluginMarketplaceBrowser.noResults',
  'auto.components.settings.PluginMarketplaceBrowser.noResultsTitle',
  'auto.components.settings.PluginMarketplaceBrowser.noSourcesTitle',
  // Local development form: field labels and validation, desktop-only paths.
  'auto.components.settings.PluginDevelopmentSection.title',
  'auto.components.settings.PluginDevelopmentSection.add',
  'auto.components.settings.PluginDevelopmentSection.remove',
  'auto.components.settings.PluginDevelopmentSection.pathLabel',
  'auto.components.settings.PluginDevelopmentSection.pathRequired',
  'auto.components.settings.PluginDevelopmentSection.placeholder',
  // Plugin list frame: tabs, filters, counts and empty states.
  'auto.components.settings.PluginManager.allInstalledTitle',
  'auto.components.settings.PluginManager.browseAll',
  'auto.components.settings.PluginManager.catalogLoading',
  'auto.components.settings.PluginManager.noResultsTitle',
  'auto.components.settings.PluginManager.noneInstalledTitle',
  'auto.components.settings.PluginManager.resultCount',
  'auto.components.settings.PluginManager.resultCountOne',
  'auto.components.settings.PluginManager.showInstalled',
  'auto.components.settings.PluginManager.shownOf',
  'auto.components.settings.PluginManager.sources',
  'auto.components.settings.PluginManager.updatesTitle',
  'auto.components.settings.PluginFilterPopover.catalog',
  'auto.components.settings.PluginFilterPopover.catalogLabel',
  'auto.components.settings.PluginFilterPopover.clear',
  'auto.components.settings.PluginFilterPopover.kind',
  'auto.components.settings.PluginListEmptyStates.clearBoth',
  'auto.components.settings.PluginListEmptyStates.noFilterMatches',
  // Menus that only open a protected dialog or page.
  'auto.components.settings.PluginAddMenu.add',
  'auto.components.settings.PluginAddMenu.sources',
  'auto.components.settings.PluginSettingsMenu.label',
  'auto.components.settings.PluginSettingsMenu.development',
  'auto.components.settings.PluginDevelopmentSection.dialogTitle',
  'auto.components.settings.PluginManagerRows.details',
  // Plugin page frame and descriptive metadata.
  'auto.components.settings.PluginDetailPage.back',
  'auto.components.settings.PluginDetailPage.backToPlugin',
  'auto.components.settings.PluginDetailPage.info',
  'auto.components.settings.PluginDetailPage.version',
  'auto.components.settings.PluginDetailPage.latest',
  'auto.components.settings.PluginDetailPage.categories',
  'auto.components.settings.PluginDetailInfo.installs',
  'auto.components.settings.PluginDetailInfo.license',
  'auto.components.settings.PluginDetailInfo.previous',
  'auto.components.settings.PluginDetailInfo.updated',
  'auto.components.settings.PluginDetailInfo.whatsNew',
  'auto.components.settings.PluginPageHero.screenshots',
  'auto.components.settings.PluginPageHero.openScreenshot',
  'auto.components.settings.PluginPageHero.position',
  'auto.components.settings.PluginPageHero.previous',
  'auto.components.settings.PluginPageHero.next',
  'auto.components.settings.PluginSettingsSection.title',
  // Content-only contribution types: none of them runs code.
  'auto.components.settings.PluginDetailSections.typeAppTheme',
  'auto.components.settings.PluginDetailSections.typeIconTheme',
  'auto.components.settings.PluginDetailSections.typeLanguagePack',
  'auto.components.settings.PluginDetailSections.typeSyntax',
  'auto.components.settings.PluginDetailSections.typeTerminalTheme',
  'auto.components.settings.PluginDetailSections.changeShortcuts',
  'auto.components.settings.pluginContributions.dark',
  'auto.components.settings.pluginContributions.light',
  'auto.components.settings.pluginContributions.font',
  'auto.components.settings.PluginContributionActionSyntax.openExtension',
  'auto.components.settings.PluginContributionActionSyntax.openFilename',
  // Logs viewer.
  'auto.components.settings.PluginDetailSections.logs',
  'auto.components.settings.PluginDetailSections.copyLogs',
  'auto.components.settings.PluginSettingsRow.viewLogs',
  'auto.components.settings.PluginSettingsRow.loadingLogs',
  'auto.components.settings.PluginSettingsRow.noLogs',
  'auto.components.settings.PluginSettingsRow.logCount',
  'auto.components.settings.PluginContributionActionCommand.seeLogs',
  // Settings-search index entries: they route to a pane, they do not assert.
  'auto.components.settings.plugins.search.title',
  'auto.components.settings.plugins.search.description',
  'auto.components.settings.plugins.search.install',
  'auto.components.settings.plugins.search.permissions',
  'auto.components.settings.plugins.search.logs',
  'auto.components.settings.plugins.search.development',
  'auto.components.settings.plugins.search.aliases'
])

/** True when a protected-prefix path is plugin chrome a language pack may translate. */
export function translatablePluginChrome(path: string): boolean {
  return TRANSLATABLE_PLUGIN_CHROME.has(path)
}

// Every proper dotted ancestor of an exempt path, so the walker can ask in O(1) whether exempt
// chrome sits below a protected container.
const TRANSLATABLE_PLUGIN_CHROME_CONTAINERS: ReadonlySet<string> = new Set(
  [...TRANSLATABLE_PLUGIN_CHROME].flatMap((path) =>
    path
      .split('.')
      .slice(0, -1)
      .map((_, index, segments) => segments.slice(0, index + 1).join('.'))
  )
)

/** Walk protected containers only when exempt chrome exists below; independently validate every descendant leaf’s full path. */
export function translatablePluginChromeContainer(path: string): boolean {
  return TRANSLATABLE_PLUGIN_CHROME_CONTAINERS.has(path)
}

/** The exempt paths, for tests that check the list against the English catalog. */
export function translatablePluginChromePaths(): string[] {
  return [...TRANSLATABLE_PLUGIN_CHROME]
}
