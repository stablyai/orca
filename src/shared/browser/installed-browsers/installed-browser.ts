/** A web browser installed on this computer; `id` is meaningful only to the desktop that detected it. */
export type InstalledBrowser = {
  id: string
  name: string
}

export type InstalledBrowserOpenResult =
  | { ok: true }
  | { ok: false; reason: 'invalid-url' | 'not-installed' | 'launch-failed' }
