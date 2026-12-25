import { isLoopbackAddress } from '../network/loopback-address'
import { isLoopbackBrowserUrl } from '../browser/navigation/loopback-browser-url'

export type BitbucketBuild = {
  id: string
  name: string
  state: 'SUCCESSFUL' | 'FAILED' | 'ERROR' | 'STOPPED' | 'INPROGRESS' | 'PENDING' | 'UNKNOWN'
  url: string | null
}

export type BitbucketBuilds = {
  values: BitbucketBuild[]
  complete: boolean
  readState?: 'unavailable'
}

export function bitbucketBuildWebUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048) {
    return null
  }
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') &&
      !url.username &&
      !url.password &&
      !isLoopbackBrowserUrl(url.href) &&
      !isLoopbackAddress(url.hostname)
      ? url.href
      : null
  } catch {
    return null
  }
}
