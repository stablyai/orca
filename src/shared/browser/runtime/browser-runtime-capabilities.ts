export const BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY = 'browser.google-cookie-clear.v1' as const
// Older hosts clear only Default's cookies (browser.profileClearDefaultCookies), so Settings can't clear another profile's there.
export const BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY = 'browser.profile-cookie-clear.v1' as const
// Advertise only with an available offscreen backend so remote-owned pages cannot fall back to local desktop tabs.
export const BROWSER_HEADLESS_RUNTIME_CAPABILITY = 'browser.headless.v1' as const
export const BROWSER_IDENTITY_RUNTIME_CAPABILITY = 'browser.identity.v1' as const
export const BROWSER_SCREENCAST_RUNTIME_CAPABILITY = 'browser.screencast.v1' as const
export const BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY = 'browser.certificate-trust.v1' as const
// The element picker for streamed pages; only hosts that render pages can run it.
// v2: captureSelection requires selectionId and pickedPresent exists; v1 peers lack both, so neither side offers Grab to them.
export const BROWSER_GRAB_RUNTIME_CAPABILITY = 'browser.grab.v2' as const
// Hosts without this capability (including v1.4.287 lacking browser.grab.navigate) hide DOM stepping controls on streamed panes.
export const BROWSER_GRAB_NAVIGATE_RUNTIME_CAPABILITY = 'browser.grab.navigate.v1' as const
// Older hosts drop tabCreate.page; trust preallocated IDs only when advertised.
export const BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY =
  'browser.tab-create-known-id.v1' as const
export const BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY = 'browser.clientHost.v1' as const
// A client without browser.clientHost.v1 that lists those pages as rows naming their desktop; older phones get them hidden, since they would try to stream them.
export const BROWSER_CLIENT_PAGE_ROWS_CLIENT_CAPABILITY = 'browser.clientHost.rows.v1' as const
export const BROWSER_CLIENT_PAGE_METADATA_RUNTIME_CAPABILITY =
  'browser.clientHost.pageMetadata.v1' as const
export const BROWSER_CLIENT_AUTOMATION_RUNTIME_CAPABILITY =
  'browser.clientHost.automation.v1' as const
// Why: without it a client-placed browser.upload would resolve remote paths on the desktop filesystem, so uploads fail closed instead.
export const BROWSER_CLIENT_FILE_CHANNEL_RUNTIME_CAPABILITY =
  'browser.clientHost.fileChannel.v1' as const
// Older hosts' browser.tabSetProfile can't switch a client-hosted page, so desktops hide its Profile submenu without this.
export const BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY =
  'browser.clientHost.profileSwitch.v1' as const
export const BROWSER_NETWORK_TUNNEL_RUNTIME_CAPABILITY = 'network.browserTunnel.v1' as const
export const BROWSER_NETWORK_EXECUTION_HOSTS_RUNTIME_CAPABILITY =
  'network.browserTunnel.executionHosts.v1' as const
// Larger stream windows bounded by connection-level credit; the host echoes it on ready to opt in.
export const BROWSER_NETWORK_TUNNEL_WINDOW_V2_CAPABILITY =
  'network.browserTunnel.window.v2' as const

// Older hosts drop expectUrl and would act unguarded, so the CLI refuses the flag without this.
export const BROWSER_EXPECT_URL_RUNTIME_CAPABILITY = 'browser.expect-url.v1' as const
// Older hosts check expectUrl only before mouseClick's press, not before its release.
export const BROWSER_MOUSE_CLICK_EXPECT_URL_CAPABILITY =
  'browser.mouse-click-expect-url.v1' as const

export function requiredBrowserExpectUrlCapability(method: string): string {
  return method === 'browserMouseClick' || method === 'browser.mouseClick'
    ? BROWSER_MOUSE_CLICK_EXPECT_URL_CAPABILITY
    : BROWSER_EXPECT_URL_RUNTIME_CAPABILITY
}

// Older hosts publish server tabs with canGoBack/canGoForward hardcoded false, so clients keep both arrows enabled without this.
export const BROWSER_TAB_HISTORY_STATE_RUNTIME_CAPABILITY = 'browser.tab-history-state.v1' as const

// Older hosts have no browser.zoom, so streamed panes keep zoom chords on Orca's own zoom.
export const BROWSER_PAGE_ZOOM_RUNTIME_CAPABILITY = 'browser.page-zoom.v1' as const

// Older hosts have no browser.siteDisplay or browser.setSiteColorScheme, so streamed panes hide the zoom row, zoom chip and Appearance.
export const BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY = 'browser.site-display.v1' as const
// Older hosts have no browser.setSiteFitWidth, so streamed panes hide Fit to Width.
export const BROWSER_SITE_FIT_WIDTH_RUNTIME_CAPABILITY = 'browser.site-fit-width.v1' as const

// Older hosts have no browser.stop and drop browser.reload's ignoreCache, so streamed panes offer only plain reload.
export const BROWSER_STOP_HARD_RELOAD_RUNTIME_CAPABILITY = 'browser.stop-hard-reload.v1' as const
// Older hosts refuse browser.stop from a phone, so the phone keeps Reload while a page loads.
export const BROWSER_MOBILE_STOP_RUNTIME_CAPABILITY = 'browser.mobile-stop.v1' as const
// Older hosts refuse browser.tabCreate in the Floating Workspace, so the phone hides Browser there.
export const BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY =
  'browser.floating-workspace.v1' as const

// Older hosts have no browser.findInPage, so streamed panes answer Cmd+F with a notice instead of the find bar.
export const BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY = 'browser.find-in-page.v1' as const

// Headless hosts that rebuild a page in place for browser.tabSetProfile; streamed panes show ⋯ › Profile only with this.
export const BROWSER_TAB_PROFILE_SWITCH_RUNTIME_CAPABILITY =
  'browser.tab-profile-switch.v1' as const

// Older hosts publish no audible state and have no browser.setAudioMuted, so streamed tabs never show the speaker.
export const BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY = 'browser.audio-mute.v1' as const

// Older hosts have no browser.dropFiles, so streamed panes refuse files dragged in from the desktop.
export const BROWSER_DROP_FILES_RUNTIME_CAPABILITY = 'browser.drop-files.v1' as const

// Older hosts neither stream page prompts nor relay browser.pagePromptAnswer, so phones don't ask for them without this.
export const BROWSER_PAGE_PROMPTS_RUNTIME_CAPABILITY = 'browser.page-prompts.v1' as const

// Older sidecars don't prompt on agent cookie imports/refreshes; orcad checks this before forwarding.
export const BROWSER_COOKIE_AGENT_APPROVAL_RUNTIME_CAPABILITY =
  'browser.cookie-agent-approval.v1' as const

// Older hosts can't hand a paired desktop their own browsers' cookies, so its import lists only the desktop's browsers.
export const BROWSER_SOURCE_COOKIE_READ_RUNTIME_CAPABILITY =
  'browser.source-cookie-read.v1' as const

// Older sidecars reject streaming on the local Unix socket; orcad checks this before proxying browser.screencast.
export const BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY =
  'browser.screencast.local-stream.v1' as const

// Headless, identity, certificate trust, page zoom, site display, stop/hard reload, find in page, profile switch, audio mute and page prompts are host-conditional, so getStatus adds them itself.
export const BROWSER_RUNTIME_CAPABILITIES = [
  BROWSER_EXPECT_URL_RUNTIME_CAPABILITY,
  BROWSER_MOUSE_CLICK_EXPECT_URL_CAPABILITY,
  BROWSER_TAB_HISTORY_STATE_RUNTIME_CAPABILITY,
  BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_COOKIE_AGENT_APPROVAL_RUNTIME_CAPABILITY,
  BROWSER_SOURCE_COOKIE_READ_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY,
  BROWSER_FLOATING_WORKSPACE_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_PAGE_METADATA_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_AUTOMATION_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_FILE_CHANNEL_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY,
  BROWSER_NETWORK_TUNNEL_RUNTIME_CAPABILITY,
  BROWSER_NETWORK_EXECUTION_HOSTS_RUNTIME_CAPABILITY
] as const
