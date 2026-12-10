export type StashRequest =
  | { action: 'list' }
  | { action: 'save'; message: string; includeUntracked: boolean }
  | { action: 'apply'; oid: string }

export type StashEntry = { oid: string; label: string }
export type StashResult = { entries?: StashEntry[]; output?: string }

export async function runStash(
  request: StashRequest,
  git: (args: string[]) => Promise<string>
): Promise<StashResult> {
  switch (request.action) {
    case 'list': {
      const fields = (await git(['stash', 'list', '-z', '--format=%H%x00%gd: %gs'])).split('\0')
      const entries: StashEntry[] = []
      for (let i = 0; i + 1 < fields.length; i += 2) {
        entries.push({ oid: fields[i], label: fields[i + 1] })
      }
      return { entries }
    }
    case 'save': {
      const args = ['stash', 'push']
      if (request.includeUntracked === true) {
        args.push('--include-untracked')
      }
      if (request.message.trim()) {
        args.push('--message', request.message.trim())
      }
      return { output: await git(args) }
    }
    case 'apply':
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(request.oid)) {
        throw new Error('Invalid stash ID')
      }
      return { output: await git(['stash', 'apply', request.oid]) }
  }
  throw new Error('Unknown stash action')
}
