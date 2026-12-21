import { expect, it } from 'vitest'
import { loadGitHistoryFromExecutor } from './git-history-execution'
import { createRealGitHistoryFixture } from './git-history-real-git.test-fixture'

it('reads author names and commit messages as UTF-8 when i18n.logOutputEncoding is non-UTF-8', async () => {
  const { root: directory, git, cleanup } = await createRealGitHistoryFixture('orca-history-utf8-')

  try {
    await git(['init', '--quiet'], directory)
    const body = '修复登录问题\n\n支持中文编码'
    await git(
      ['fast-import', '--quiet'],
      directory,
      [
        'commit refs/heads/main',
        'committer 张伟 <zhangwei@example.test> 946684800 +0000',
        `data ${Buffer.byteLength(body, 'utf8')}`,
        body,
        ''
      ].join('\n')
    )
    await git(['symbolic-ref', 'HEAD', 'refs/heads/main'], directory)
    await git(['config', 'i18n.logOutputEncoding', 'GBK'], directory)

    const page = await loadGitHistoryFromExecutor(git, directory)

    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({
      author: '张伟',
      subject: '修复登录问题',
      message: body
    })
  } finally {
    await cleanup()
  }
})
