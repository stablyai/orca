import { describe, expect, it } from 'vitest'
import {
  HIDDEN_HOST_PATHS_DETAIL,
  sanitizeCreateWarningDetail
} from './create-warning-detail-redaction'

const worktreePath = '/home/u/ws/feature'
const diag = 'arch: arm64, platform: darwin 25.5.0, orca: 1.2.3'
const daemonDiag = '(orca: 1.2.3, arch: arm64, platform: darwin 25.5.0)'
const issue = 'If this persists, please file an issue.'
const sanitized = (text: string) => sanitizeCreateWarningDetail(text, worktreePath)

describe('sanitizeCreateWarningDetail', () => {
  it('shows path-free host English, without credentials, stack frames, or the worktree root', () => {
    const detail = sanitized(
      [
        'spawn failed in /home/u/ws/feature/src with token ghp_0123456789abcdefghijklmnopqrstuvwxyzAB',
        '    at spawn (node:internal/child_process:420:11)',
        'Authorization: Bearer abc.def.ghi',
        'line three',
        'line four'
      ].join('\n')
    )
    expect(detail).toContain('feature/src')
    expect(detail).not.toContain('/home/u/ws')
    expect(detail).not.toContain('ghp_0123')
    expect(detail).not.toContain('abc.def.ghi')
    expect(detail).not.toContain('at spawn')
    expect(detail).not.toContain('line four')
    for (const safe of ['Permission denied', 'Terminal exited with code 1', "Can't open the pty"]) {
      expect(sanitized(safe)).toBe(safe)
    }
    expect(sanitized('ratio and/or 3/4')).toBe('ratio and/or 3/4')
    expect(
      sanitizeCreateWarningDetail(
        'C:\\Users\\u\\ws\\x failed; C:/Users/u/ws/x too',
        'C:\\Users\\u\\ws\\x\\'
      )
    ).toBe('x failed; x too')
    expect(
      sanitizeCreateWarningDetail(
        'cd /home/u/ws/feature failed',
        `${worktreePath}${'/'.repeat(5000)}`
      )
    ).toBe('cd feature failed')
    const bounded = Array.from(sanitized('z'.repeat(2000)))
    expect(bounded).toHaveLength(1024)
    expect(bounded.at(-1)).toBe('…')
  })

  it('hides any other line that holds a path start, quote, backtick, or bracket', () => {
    for (const text of [
      'cannot open /Users/alice/a, retrying',
      'cannot open ~/secret',
      // A path may start at the root with a space after its slash.
      'cannot open / Private Folder',
      'ratio 1 / 2',
      'cannot open ~\\secret',
      'cannot open C:\\Users\\alice\\project',
      'cannot open \\\\server\\share',
      'cannot open "My Repo"',
      "cannot open 'x'",
      'cannot open `x`',
      'exited (signal 9)',
      'cd [a](b)+.$ failed',
      `Shell "/Users/alice/private" Internal/zsh" is not executable.`,
      'Working directory "/Users/alice/My "Odd" Repo" does not exist.'
    ]) {
      expect(sanitized(text)).toBe(HIDDEN_HOST_PATHS_DETAIL)
    }
  })

  it('names the worktree by its folder only where its last segment ends', () => {
    expect(sanitized('cannot open /home/u/ws/feature/src/a.ts')).toBe(
      'cannot open feature/src/a.ts'
    )
    expect(sanitized('cd /home/u/ws/feature.')).toBe('cd feature.')
    // A sibling sharing the root's name as a prefix stays a host path.
    expect(sanitized('cannot open /home/u/ws/feature-old/secret.txt')).toBe(
      HIDDEN_HOST_PATHS_DETAIL
    )
    expect(sanitized('Working directory "/home/u/ws/feature-old" is not a directory.')).toBe(
      'Working directory "…" is not a directory.'
    )
  })

  it('judges each line on its own and joins them only after', () => {
    // A Windows path never runs on into the next line, and that line cannot rescue it.
    const windows = sanitized('cannot open C:\\Users\\alice\\project\nAccess denied')
    expect(windows).toBe(HIDDEN_HOST_PATHS_DETAIL)
    expect(windows).not.toContain('alice')
    // A context line before a producer's line leaves that line's envelope readable.
    expect(
      sanitized(
        `Spawn failed\nFailed to spawn shell "/bin/zsh": posix_spawnp failed. (shell: /bin/zsh, cwd: /x, ${diag}). ${issue}`
      )
    ).toBe(
      `Spawn failed Failed to spawn shell "…": posix_spawnp failed. (shell: …, cwd: …, ${diag}). ${issue}`
    )
    expect(
      sanitized(
        'Spawn failed\nDaemon failed to spawn shell "/bin/zsh" with cwd "/Users/alice/team" Private Folder": permission denied'
      )
    ).toBe(HIDDEN_HOST_PATHS_DETAIL)
  })

  it('masks every path in the local shell spawn failure, apostrophes, commas, parentheses and keys included', () => {
    // local-pty-executable-spawn's shape when every shell fails.
    expect(
      sanitized(
        `Failed to spawn shell "/Users/O'Brien/bin/zsh": posix_spawnp failed. (shell: /Users/O'Brien/bin/zsh, cwd: /Users/O'Brien/My Repo, Private (old)/hooks, ${diag}). ${issue}`
      )
    ).toBe(`Failed to spawn shell "…": posix_spawnp failed. (shell: …, cwd: …, ${diag}). ${issue}`)
    // The worktree's own path keeps its folder name.
    expect(
      sanitized(
        `Failed to spawn shell "/bin/zsh": posix_spawnp failed. (shell: /bin/zsh, cwd: /home/u/ws/feature/pkg, ${diag}). ${issue}`
      )
    ).toBe(
      `Failed to spawn shell "…": posix_spawnp failed. (shell: …, cwd: feature/pkg, ${diag}). ${issue}`
    )
    expect(
      sanitizeCreateWarningDetail(
        `Failed to spawn shell "C:\\Program Files (x86)\\Git\\bin\\bash.exe": error code 2 (shell: C:\\Program Files (x86)\\Git\\bin\\bash.exe, cwd: \\\\server\\share\\My Repo, arch: x64, platform: win32 10.0, orca: 1.2.3). ${issue}`,
        'C:\\Users\\u\\ws\\x'
      )
    ).toBe(
      `Failed to spawn shell "…": error code 2 (shell: …, cwd: …, arch: x64, platform: win32 10.0, orca: 1.2.3). ${issue}`
    )
    expect(
      sanitized(
        `Failed to spawn shell "/bin/zsh": posix_spawnp failed. (shell: /bin/zsh, cwd: /Users/alice/Project, arch: Confidential, ${diag}). ${issue}`
      )
    ).toBe(HIDDEN_HOST_PATHS_DETAIL)
  })

  it('masks working-directory and daemon failures by their whole fixed structure', () => {
    const missing = (cwd: string) =>
      `Working directory "${cwd}" does not exist. It may have been deleted or is on an unmounted volume (cwd: ${cwd}, ${diag}).`
    const masked = `Working directory "…" does not exist. It may have been deleted or is on an unmounted volume (cwd: …, ${diag}).`
    expect(sanitized(missing("/Users/O'Brien/a (old), b"))).toBe(masked)
    expect(sanitized(missing('/Users/alice/My "Odd" Repo'))).toBe(masked)
    expect(sanitized(missing('/Users/alice/Project, arch: Confidential'))).toBe(masked)
    expect(sanitized('Working directory "/Users/alice/My "Odd" Repo" is not a directory.')).toBe(
      'Working directory "…" is not a directory.'
    )
    expect(sanitized(`Working directory validation for "/Users/O'Brien/a "b"" was canceled.`)).toBe(
      'Working directory validation for "…" was canceled.'
    )
    // formatPtySpawnError's shape.
    expect(
      sanitized(
        `Daemon failed to spawn shell "C:\\Program Files\\PowerShell\\7\\pwsh.exe" with cwd "D:\\Repo, Old (2)": error code 2 ${daemonDiag}`
      )
    ).toBe(`Daemon failed to spawn shell "…" with cwd "…": error code 2 ${daemonDiag}`)
    // formatMissingDaemonPathError quotes its path in apostrophes, which the path may hold.
    for (const [target, step, key] of [
      ['working directory', 'daemon_cwd', 'cwd'],
      ['node-pty install', 'posix_spawn', 'helper']
    ]) {
      const head = `Daemon's ${target} is gone (worktree deleted?). Restart Orca. node-pty: ${step} failed: ENOENT (errno 2, No such file or directory) - ${key}='`
      expect(sanitized(`${head}/Users/O'Brien/my repo' ${daemonDiag}`)).toBe(
        `${head}…' ${daemonDiag}`
      )
    }
  })

  it('hides a producer line whose raw path forges or breaks its fixed structure', () => {
    for (const text of [
      // A local shell path forging its own diagnostic echo.
      `Failed to spawn shell "/tmp/x": Internal (shell: /tmp/x, cwd: /dummy/zsh": posix_spawnp failed. (shell: /tmp/x": Internal (shell: /tmp/x, cwd: /dummy/zsh, cwd: /real, ${diag}). ${issue}`,
      `Failed to spawn shell "/Users/a": b/zsh": posix_spawnp failed. (shell: /Users/a": b/zsh, cwd: /x, ${diag}). ${issue}`,
      `Failed to spawn shell "/bin/zsh": cannot read /etc/x (shell: /bin/zsh, cwd: /x, ${diag}). ${issue}`,
      'Failed to spawn shell "/Users/a/zsh failed',
      // A daemon path holding a quote or the wrapper's terminator, or an unknown tail.
      `Daemon failed to spawn shell "/bin/zsh" with cwd "/Users/alice/team" Private Folder": permission denied ${daemonDiag}`,
      `Daemon failed to spawn shell "/bin/zsh" with cwd "/Users/alice/a": b": posix_spawnp failed ${daemonDiag}`,
      'Daemon failed to spawn shell "/bin/zsh" with cwd "/x": posix_spawnp failed',
      // A working-directory echo that differs, or a cut-short tail.
      `Working directory "/Users/alice/a" does not exist. It may have been deleted or is on an unmounted volume (cwd: /Users/alice/b, ${diag}).`,
      'Working directory "/Users/alice/a" does not exist.',
      "Daemon's working directory is gone. - cwd='/Users/alice/x",
      'first line\nspawn failed (cwd: /Users/a'
    ]) {
      expect(sanitized(text)).toBe(HIDDEN_HOST_PATHS_DETAIL)
    }
  })
})
