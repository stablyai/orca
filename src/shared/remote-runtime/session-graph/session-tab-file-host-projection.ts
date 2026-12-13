import type { RuntimeMobileSessionTabsResult } from './runtime-session-contracts'
import { withoutSessionTabs } from './session-tabs-without'

/** A desktop's tab on a file or page of one of its servers is for its phone, which reaches that server
 *  through the desktop. Another runtime would route it here, and in a pairing cycle it is that runtime's
 *  own tab coming back to it (#33424, #36386). */
export function projectSessionTabFileHosts(
  payload: RuntimeMobileSessionTabsResult,
  clientKind: 'mobile' | 'runtime' | undefined
): RuntimeMobileSessionTabsResult {
  const hosted = new Set(
    payload.tabs.filter((tab) => 'hostRuntimeEnvironmentId' in tab).map((tab) => tab.id)
  )
  if (hosted.size === 0) {
    return payload
  }
  const stripped = {
    ...payload,
    tabs: payload.tabs.map((tab) => {
      if (!('hostRuntimeEnvironmentId' in tab)) {
        return tab
      }
      const { hostRuntimeEnvironmentId: _host, ...served } = tab
      return served
    })
  }
  if (clientKind !== 'runtime') {
    return stripped
  }
  // A relayed WSL host's page plays and loads here; its row is the host's, but only this desktop knows
  // its sound and load error.
  const sound: NonNullable<RuntimeMobileSessionTabsResult['hostedBrowserSound']> = {}
  const loadErrors: NonNullable<RuntimeMobileSessionTabsResult['hostedBrowserLoadErrors']> = {}
  for (const tab of payload.tabs) {
    if (tab.type !== 'browser' || !tab.browserPageId || !hosted.has(tab.id)) {
      continue
    }
    if (tab.audible || tab.audioMuted) {
      sound[tab.browserPageId] = {
        ...(tab.audible ? { audible: true as const } : {}),
        ...(tab.audioMuted ? { audioMuted: true as const } : {})
      }
    }
    if (tab.loadError) {
      loadErrors[tab.browserPageId] = tab.loadError
    }
  }
  return {
    ...withoutSessionTabs(stripped, hosted),
    ...(Object.keys(sound).length > 0 ? { hostedBrowserSound: sound } : {}),
    ...(Object.keys(loadErrors).length > 0 ? { hostedBrowserLoadErrors: loadErrors } : {})
  }
}
