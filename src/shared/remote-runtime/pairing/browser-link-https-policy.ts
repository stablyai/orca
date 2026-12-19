import { classifyRemotePairingHostname } from './remote-pairing-address'

export type BrowserLinkUnavailableReason = 'https_only_required'

export const BROWSER_LINK_HTTPS_ONLY_GUIDANCE =
  'Browser link withheld because HTTPS-only browser links are required and this endpoint is plain HTTP outside loopback. ' +
  'Configure an HTTPS endpoint (a wss:// custom address or reverse proxy) or use an authenticated tunnel that terminates on loopback, such as an SSH port-forward. ' +
  'The access link still works for Orca clients.'

// Loopback stays allowed so local browser use and loopback-terminating tunnels keep working.
export function isBrowserLinkAllowedForEndpoint(endpoint: string, httpsOnly: boolean): boolean {
  if (!httpsOnly) {
    return true
  }
  try {
    const url = new URL(endpoint)
    if (url.protocol === 'wss:' || url.protocol === 'https:') {
      return true
    }
    return classifyRemotePairingHostname(url.hostname) === 'loopback'
  } catch {
    return false
  }
}
