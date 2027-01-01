export const CORE_PLUGIN_IPC_CHANNELS = [
  'plugins:list',
  'plugins:takeRequiredPluginFailures',
  'plugins:getInstalledManifest',
  'plugins:listLanguagePacks',
  'plugins:listThemes',
  'plugins:listTerminalThemes',
  'plugins:listIconThemes',
  'plugins:loadIconTheme',
  'plugins:listSyntaxes',
  'plugins:loadSyntax',
  'plugins:consent',
  'plugins:setEnabled',
  'plugins:readPanelEntry',
  'plugins:readCustomEditorEntry',
  'plugins:openPanelPush',
  'plugins:closePanelPush',
  'plugins:statusBarState',
  'plugins:panelBadgeState',
  'plugins:editorSaveHook',
  'plugins:getSettings',
  'plugins:setSetting',
  'plugins:readNewFileTemplate',
  'plugins:panelImage',
  'plugins:resolveGitSource',
  'plugins:install',
  'plugins:remove',
  'plugins:panelAction',
  'plugins:panelState',
  'plugins:invokeCommand',
  'plugins:getLogs',
  'plugins:refresh'
] as const

export const CATALOG_CHANNELS = [
  'plugins:suggestForFileType',
  'plugins:listMarketplaces',
  'plugins:addMarketplace',
  'plugins:removeMarketplace',
  'plugins:refreshMarketplaces',
  'plugins:listMarketplacePlugins',
  'plugins:previewMarketplacePlugin',
  'plugins:installMarketplacePlugin',
  'plugins:previewMarketplaceUpdate',
  'plugins:getRollbackVersion',
  'plugins:rollbackMarketplacePlugin'
] as const

export const PLUGIN_MARKETPLACE_IPC_CHANNELS = [
  ...CATALOG_CHANNELS,
  'plugins:getAutoUpdateState',
  'plugins:takeUpdateReviewNotices',
  'plugins:getInstallCounts'
] as const

export const BACKEND_PLUGIN_IPC_INVOKE_CHANNELS = [
  ...CORE_PLUGIN_IPC_CHANNELS,
  ...PLUGIN_MARKETPLACE_IPC_CHANNELS
] as const

export const BACKEND_PLUGIN_HOST_SEND_CHANNELS = [
  'plugins:changed',
  'plugins:installCountsChanged',
  'plugins:autoUpdateChanged',
  'plugins:panelPush',
  'plugins:statusBarChanged',
  'plugins:panelBadgesChanged'
] as const

export const BACKEND_PLUGIN_WRITES = [
  'plugins:consent',
  'plugins:setEnabled',
  'plugins:install',
  'plugins:remove',
  'plugins:installMarketplacePlugin',
  'plugins:rollbackMarketplacePlugin',
  'plugins:setSetting',
  'plugins:addMarketplace',
  'plugins:removeMarketplace'
] as const satisfies readonly (typeof BACKEND_PLUGIN_IPC_INVOKE_CHANNELS)[number][]
