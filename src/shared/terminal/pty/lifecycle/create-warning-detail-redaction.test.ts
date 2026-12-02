import { describe, expect, it } from 'vitest'
import {
  HIDDEN_HOST_PATHS_DETAIL,
  sanitizeCreateWarningDetail
} from './create-warning-detail-redaction'

const worktreePath = '/home/u/ws/feature'
const diag = 'arch: arm64, platform: darwin 25.5.0, orca: 1.2.3'

describe('sanitizeCreateWarningDetail', () => {
  it('drops credentials, stack frames and the worktree path, matching the path literally', () => {
    const detail = sanitizeCreateWarningDetail(
      [
        'spawn failed in /home/u/ws/feature/src with token ghp_0123456789abcdefghijklmnopqrstuvwxyzAB',
        '    at spawn (node:internal/child_process:420:11)',
        'Authorization: Bearer abc.def.ghi',
        'line three',
        'line four'
      ].join('\n'),
      worktreePath
    )
    expect(detail).not.toContain('/home/u/ws')
    expect(detail).toContain('feature/src')
    expect(detail).not.toContain('ghp_0123')
    expect(detail).not.toContain('abc.def.ghi')
    expect(detail).not.toContain('at spawn')
    expect(detail).not.toContain('line four')

    expect(
      sanitizeCreateWarningDetail(
        'C:\\Users\\u\\ws\\x failed; C:/Users/u/ws/x too',
        'C:\\Users\\u\\ws\\x\\'
      )
    ).toBe('x failed; x too')
    const metaPath = '/tmp/[a](b)+.$'
    expect(sanitizeCreateWarningDetail(`cd ${metaPath} failed`, metaPath)).toBe(
      'cd [a](b)+.$ failed'
    )
    expect(sanitizeCreateWarningDetail('cd /home/u/ws/feature failed', `${worktreePath}/`)).toBe(
      'cd feature failed'
    )
    const bounded = Array.from(sanitizeCreateWarningDetail('z'.repeat(2000), worktreePath))
    expect(bounded).toHaveLength(1024)
    expect(bounded.at(-1)).toBe('…')
    expect(sanitizeCreateWarningDetail('ratio 1 / 2 and/or 3/4', worktreePath)).toBe(
      'ratio 1 / 2 and/or 3/4'
    )
  })

  it('masks every path in the local shell spawn failure, apostrophes, commas and parentheses included', () => {
    // local-pty-executable-spawn's shape when every shell fails.
    expect(
      sanitizeCreateWarningDetail(
        `Failed to spawn shell "/Users/O'Brien/bin/zsh": posix_spawnp failed. (shell: /Users/O'Brien/bin/zsh, cwd: /Users/O'Brien/My Repo, Private (old)/hooks, ${diag}). If this persists, please file an issue.`,
        worktreePath
      )
    ).toBe(
      `Failed to spawn shell "…": posix_spawnp failed. (shell: …, cwd: …, ${diag}). If this persists, please file an issue.`
    )
    // The worktree's own path keeps its folder name.
    expect(
      sanitizeCreateWarningDetail(
        `Failed to spawn shell "/bin/zsh": posix_spawnp failed. (shell: /bin/zsh, cwd: /home/u/ws/feature/pkg, ${diag}).`,
        worktreePath
      )
    ).toBe(`Failed to spawn shell "…": posix_spawnp failed. (shell: …, cwd: feature/pkg, ${diag}).`)
    expect(
      sanitizeCreateWarningDetail(
        'Failed to spawn shell "C:\\Program Files (x86)\\Git\\bin\\bash.exe": error code 2 (shell: C:\\Program Files (x86)\\Git\\bin\\bash.exe, cwd: \\\\server\\share\\My Repo, arch: x64, platform: win32 10.0, orca: 1.2.3).',
        'C:\\Users\\u\\ws\\x'
      )
    ).toBe(
      'Failed to spawn shell "…": error code 2 (shell: …, cwd: …, arch: x64, platform: win32 10.0, orca: 1.2.3).'
    )
  })

  it("masks the missing working directory and the daemon's spawn failure", () => {
    // working-directory/validation's shape.
    expect(
      sanitizeCreateWarningDetail(
        `Working directory "/Users/O'Brien/a (old), b" does not exist. It may have been deleted or is on an unmounted volume (cwd: /Users/O'Brien/a (old), b, ${diag}).`,
        worktreePath
      )
    ).toBe(
      `Working directory "…" does not exist. It may have been deleted or is on an unmounted volume (cwd: …, ${diag}).`
    )
    // formatPtySpawnError's shape, with a quote inside a path.
    expect(
      sanitizeCreateWarningDetail(
        'Daemon failed to spawn shell "C:\\Program Files\\Odd "7"\\pwsh.exe" with cwd "D:\\Repo, Old (2)": error code 2 (orca: 1.2.3, arch: x64, platform: win32 10.0)',
        worktreePath
      )
    ).toBe(
      'Daemon failed to spawn shell "…" with cwd "…": error code 2 (orca: 1.2.3, arch: x64, platform: win32 10.0)'
    )
    expect(
      sanitizeCreateWarningDetail('cannot read `/etc/orca/hooks` or [/var/x]', worktreePath)
    ).toBe('cannot read `…` or […]')
  })

  it('hides the whole detail when a path cannot be told apart from the text around it', () => {
    expect(sanitizeCreateWarningDetail('spawn failed (cwd: /Users/a, b)', worktreePath)).toBe(
      HIDDEN_HOST_PATHS_DETAIL
    )
    expect(
      sanitizeCreateWarningDetail('Failed to spawn shell "/Users/a/zsh failed', worktreePath)
    ).toBe(HIDDEN_HOST_PATHS_DETAIL)
    expect(
      sanitizeCreateWarningDetail('first line\nspawn failed (cwd: /Users/a', worktreePath)
    ).toBe(HIDDEN_HOST_PATHS_DETAIL)
  })

  it('reads each producer envelope by its fixed parts, whatever its raw paths hold', () => {
    const missing = (cwd: string) =>
      `Working directory "${cwd}" does not exist. It may have been deleted or is on an unmounted volume (cwd: ${cwd}, ${diag}).`
    const masked = `Working directory "…" does not exist. It may have been deleted or is on an unmounted volume (cwd: …, ${diag}).`
    // A cwd holding a later key, or quotes of its own.
    expect(
      sanitizeCreateWarningDetail(missing('/Users/alice/Project, arch: Confidential'), worktreePath)
    ).toBe(masked)
    expect(sanitizeCreateWarningDetail(missing('/Users/alice/My "Odd" Repo'), worktreePath)).toBe(
      masked
    )
    expect(
      sanitizeCreateWarningDetail(
        'Working directory "/Users/alice/My "Odd" Repo" is not a directory.',
        worktreePath
      )
    ).toBe('Working directory "…" is not a directory.')
    expect(
      sanitizeCreateWarningDetail(
        `Working directory validation for "/Users/O'Brien/a "b"" was canceled.`,
        worktreePath
      )
    ).toBe('Working directory validation for "…" was canceled.')
    expect(
      sanitizeCreateWarningDetail(
        `Failed to spawn shell "/bin/zsh": posix_spawnp failed. (shell: /bin/zsh, cwd: /Users/alice/Project, arch: Confidential, ${diag}). If this persists, please file an issue.`,
        worktreePath
      )
    ).toBe(
      `Failed to spawn shell "…": posix_spawnp failed. (shell: …, cwd: …, ${diag}). If this persists, please file an issue.`
    )
    // formatMissingDaemonPathError quotes its path in apostrophes, which the path may hold.
    for (const [kind, step] of [
      ['cwd', 'daemon_cwd'],
      ['helper', 'posix_spawn']
    ]) {
      expect(
        sanitizeCreateWarningDetail(
          `Daemon's working directory is gone (worktree deleted?). Restart Orca. node-pty: ${step} failed: ENOENT (errno 2, No such file or directory) - ${kind}='/Users/O'Brien/my repo' (orca: 1.2.3, arch: arm64, platform: darwin 25.5.0)`,
          worktreePath
        )
      ).toBe(
        `Daemon's working directory is gone (worktree deleted?). Restart Orca. node-pty: ${step} failed: ENOENT (errno 2, No such file or directory) - ${kind}='…' (orca: 1.2.3, arch: arm64, platform: darwin 25.5.0)`
      )
    }
  })

  it('hides the detail when a raw path holds its envelope terminator or leaves a delimiter open', () => {
    for (const text of [
      // The daemon's cwd, or the local shell, holding the wrapper's own terminator.
      'Daemon failed to spawn shell "/bin/zsh" with cwd "/Users/alice/a": b": posix_spawnp failed (orca: 1.2.3, arch: arm64, platform: darwin 25.5.0)',
      'Daemon failed to spawn shell "/opt/x" with cwd "y/zsh" with cwd "/Users/alice": posix_spawnp failed',
      `Failed to spawn shell "/Users/a": b/zsh": posix_spawnp failed. (shell: /Users/a": b/zsh, cwd: /x, ${diag}).`,
      `Working directory "/Users/alice/a" does not exist. It may have been deleted or is on an unmounted volume (cwd: /Users/alice/b, ${diag}).`,
      `Daemon's working directory is gone. - cwd='/Users/alice/x`,
      // Free text: a cwd field holding a later key, an unclosed or glued quote, an open parenthesis,
      // a comma or a lone apostrophe inside a bare path, and a Windows path that may run past its comma.
      `spawn failed (cwd: /Users/alice/Project, arch: Confidential, ${diag})`,
      'cannot open "/Users/alice/My Repo',
      'cannot open "/Users/alice/My "Odd" Repo" now',
      'cannot open /Users/alice/a(b c',
      'cannot open /Users/alice/a,b c',
      "cannot open /Users/O' Brien/x",
      'cannot open C:\\Users\\alice\\a, b\\c'
    ]) {
      expect(sanitizeCreateWarningDetail(text, worktreePath)).toBe(HIDDEN_HOST_PATHS_DETAIL)
    }
    expect(sanitizeCreateWarningDetail('cannot open /Users/alice/a, retrying', worktreePath)).toBe(
      'cannot open …, retrying'
    )
    // A path's own trailing dots stay as punctuation, the path itself masked.
    expect(sanitizeCreateWarningDetail(`cd /${'.'.repeat(5000)}x failed.`, worktreePath)).toBe(
      'cd … failed.'
    )
  })
})
