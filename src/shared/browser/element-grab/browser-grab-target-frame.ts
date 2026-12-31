import type { BrowserGrabPayload } from './browser-grab-types'

/** The embedded page an element is in, such as `iframe#preview`: its selector counts only there. */
export function browserGrabTargetFrame({ target }: BrowserGrabPayload): string | undefined {
  return target.fullPath?.split(' → ').slice(0, -1).join(' → ') || undefined
}
