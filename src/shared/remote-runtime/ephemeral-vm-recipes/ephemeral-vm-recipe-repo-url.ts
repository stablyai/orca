import { stripCredentialsFromMessage } from '../../git/remotes/git-remote-error'
import type { OrcaVmRecipe } from '../../workspace-setup/orca-yaml-hook-types'

export function getPinnedRecipeRepoUrl(remoteUrl: string | undefined): string | undefined {
  if (!remoteUrl || /[\s?#\\]/.test(remoteUrl)) {
    return undefined
  }
  if (/^(?:[a-z0-9._-]+@)?[a-z0-9.-]+:[^/:][^:]*$/i.test(remoteUrl)) {
    return remoteUrl
  }
  try {
    const url = new URL(remoteUrl)
    if (!url.hostname || !url.pathname.slice(1) || !['https:', 'ssh:'].includes(url.protocol)) {
      return undefined
    }
    url.password = ''
    if (url.protocol === 'https:') {
      url.username = ''
    }
    return url.href
  } catch {
    return undefined
  }
}

export function getProvisionedRootRecipeRepoUrl(
  checkoutMode: OrcaVmRecipe['checkoutMode'],
  remoteUrl: string | undefined
): string | undefined {
  if (checkoutMode !== 'provisioned-root' || !remoteUrl) {
    return undefined
  }
  return stripCredentialsFromMessage(remoteUrl)
}
