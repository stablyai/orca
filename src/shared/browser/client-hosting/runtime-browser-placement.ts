export type RuntimeBrowserServerPlacement = Readonly<{ kind: 'server' }>

export type RuntimeBrowserClientPlacement = Readonly<{
  kind: 'client'
  browserHostClientId: string
  browserHostGeneration: number
  pageHostGeneration: number
}>

/** Host id of a page restored after a restart: placed nowhere until the desktop that hosted it returns. */
export const RESTORED_BROWSER_CLIENT_HOST_ID = 'restored-client-host'

export type RuntimeBrowserPlacement = RuntimeBrowserServerPlacement | RuntimeBrowserClientPlacement

export function sameRuntimeBrowserPlacement(
  left: RuntimeBrowserPlacement,
  right: RuntimeBrowserPlacement
): boolean {
  return (
    left.kind === right.kind &&
    (left.kind === 'server' ||
      (right.kind === 'client' &&
        left.browserHostClientId === right.browserHostClientId &&
        left.browserHostGeneration === right.browserHostGeneration &&
        left.pageHostGeneration === right.pageHostGeneration))
  )
}
