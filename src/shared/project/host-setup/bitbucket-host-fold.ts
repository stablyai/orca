import { normalizeBitbucketRemoteHost } from '../../git/remotes/git-remote-host-alias'
import { GIT_REMOTE_PROJECT_ID_PREFIX } from './project-host-setup-projection'

/** A remote key saved while ssh.bitbucket.org kept its own host, in today's bitbucket.org form. */
export function foldBitbucketSshRemoteKey(key: string): string {
  const slash = key.indexOf('/')
  if (slash <= 0) {
    return key
  }
  const host = normalizeBitbucketRemoteHost(key.slice(0, slash))
  return host === 'bitbucket.org' ? `${host}${key.slice(slash)}` : key
}

export function foldBitbucketSshProjectId(projectId: string): string {
  if (!projectId.startsWith(GIT_REMOTE_PROJECT_ID_PREFIX)) {
    return projectId
  }
  const key = projectId.slice(GIT_REMOTE_PROJECT_ID_PREFIX.length)
  return `${GIT_REMOTE_PROJECT_ID_PREFIX}${foldBitbucketSshRemoteKey(key)}`
}

/** Secret bindings saved under a git:ssh.bitbucket.org project follow it to git:bitbucket.org. A
 * binding already saved there under the same name wins; the older one is left as saved. */
export function foldBitbucketSshBindings<T extends { projectId: string; name: string }>(
  bindings: T[]
): T[] {
  // Why: the file is read unvalidated, and a throw here would read it as empty and drop every binding.
  const folded = bindings.map((entry) =>
    typeof entry.projectId === 'string'
      ? foldBitbucketSshProjectId(entry.projectId)
      : entry.projectId
  )
  if (folded.every((projectId, index) => projectId === bindings[index].projectId)) {
    return bindings
  }
  const taken = new Set(bindings.map((entry) => `${entry.projectId}\0${entry.name}`))
  return bindings.map((entry, index) => {
    const key = `${folded[index]}\0${entry.name}`
    if (folded[index] === entry.projectId || taken.has(key)) {
      return entry
    }
    taken.add(key)
    return { ...entry, projectId: folded[index] }
  })
}
