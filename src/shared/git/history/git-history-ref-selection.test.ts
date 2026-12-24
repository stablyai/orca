import { expect, it } from 'vitest'
import { loadGitHistoryFromExecutor } from './git-history-execution'
import { createRealGitHistoryFixture } from './git-history-real-git.test-fixture'
import { loadGitHistoryRefs } from './git-history-revisions'

it('loads the same Unicode-space branch that Git History lists', async () => {
  const { root, git, cleanup } = await createRealGitHistoryFixture('orca-history-ref-')
  const ref = 'refs/heads/demo\u00a0release'
  try {
    await git(['init', '--quiet'], root)
    await git(
      ['fast-import', '--quiet'],
      root,
      `commit ${ref}\ncommitter Fixture <fixture@example.test> 946684800 +0000\ndata 7\nRelease\n`
    )
    const listed = (await loadGitHistoryRefs(git, root)).map(({ id }) => id)
    expect(listed).toContain(ref)
    const page = await loadGitHistoryFromExecutor(git, root, { refs: [ref] })
    expect(page.resolvedRefs).toEqual([ref])
    expect(page.items.map(({ subject }) => subject)).toEqual(['Release'])
  } finally {
    await cleanup()
  }
})
