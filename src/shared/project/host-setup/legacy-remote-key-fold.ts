import { normalizeBitbucketRemoteHost } from '../../git/remotes/git-remote-host-alias'
import { unwrapBracketedScpHost } from '../../git/remotes/git-remote-identity'
import {
  getGitRemoteProviderIdentity,
  getProjectIdForProviderIdentity,
  GIT_REMOTE_PROJECT_ID_PREFIX
} from './project-host-setup-projection'

/** A saved remote key in today's form: ssh.bitbucket.org once kept its own host, and a bracketed SCP
 * host was once split at its first colon. */
export function foldLegacyRemoteKey(key: string): string {
  const slash = key.indexOf('/')
  if (slash <= 0) {
    return key
  }
  if (key.startsWith('[')) {
    // Only today's IPv6 keys have a colon before the first slash; in legacy keys that slash was the colon.
    if (key.slice(0, slash).includes(':')) {
      return key
    }
    const [, host, path] = /^(\[[^\]\s]+\]):\/*(.+)$/.exec(key.replace('/', ':')) ?? []
    return host && path
      ? `${normalizeBitbucketRemoteHost(unwrapBracketedScpHost(host))}/${path}`
      : key
  }
  const host = normalizeBitbucketRemoteHost(key.slice(0, slash))
  return host === 'bitbucket.org' ? `${host}${key.slice(slash)}` : key
}

export function foldLegacyRemoteProjectId(projectId: string): string {
  if (!projectId.startsWith(GIT_REMOTE_PROJECT_ID_PREFIX)) {
    return projectId
  }
  const key = projectId.slice(GIT_REMOTE_PROJECT_ID_PREFIX.length)
  const canonicalKey = foldLegacyRemoteKey(key)
  if (canonicalKey === key) {
    return projectId
  }
  // A bracketed GitHub host was once unrecognized, so its unwrapped key can now name a GitHub project.
  const provider = getGitRemoteProviderIdentity({
    gitRemoteIdentity: { canonicalKey, remoteName: 'origin', remoteUrl: '' }
  })
  return provider
    ? getProjectIdForProviderIdentity(provider)
    : `${GIT_REMOTE_PROJECT_ID_PREFIX}${canonicalKey}`
}
