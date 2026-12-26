import { normalizeBitbucketRemoteHost } from '../../git/remotes/git-remote-host-alias'
import { normalizeGitRemoteUrl } from '../../git/remotes/git-remote-identity'
import { GIT_REMOTE_PROJECT_ID_PREFIX } from './project-host-setup-projection'

/** A saved remote key in today's form: ssh.bitbucket.org once kept its own host, and a bracketed SCP
 * host was once split at its first colon. */
export function foldLegacyRemoteKey(key: string): string {
  if (key.startsWith('[')) {
    // The first slash stands where the SCP colon was.
    return normalizeGitRemoteUrl(key.replace('/', ':')) ?? key
  }
  const slash = key.indexOf('/')
  if (slash <= 0) {
    return key
  }
  const host = normalizeBitbucketRemoteHost(key.slice(0, slash))
  return host === 'bitbucket.org' ? `${host}${key.slice(slash)}` : key
}

export function foldLegacyRemoteProjectId(projectId: string): string {
  if (!projectId.startsWith(GIT_REMOTE_PROJECT_ID_PREFIX)) {
    return projectId
  }
  const key = projectId.slice(GIT_REMOTE_PROJECT_ID_PREFIX.length)
  return `${GIT_REMOTE_PROJECT_ID_PREFIX}${foldLegacyRemoteKey(key)}`
}
