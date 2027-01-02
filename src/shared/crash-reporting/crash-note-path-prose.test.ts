import { expect, it } from 'vitest'
import { sanitizeCrashReportNotes } from './crash-note-path-prose'
import { sanitizeCrashReportString } from './crash-report-redaction'
import { formatUncapturedCrashReportText } from './crash-reporting'

it('keeps CJK prose after paths in notes while hiding extensionless filenames', () => {
  for (const [notes, expected] of [
    [
      '打开/Users/demo/project/app，点击保存后窗口就卡死。',
      '打开[redacted-path]，点击保存后窗口就卡死。'
    ],
    [
      '/Users/ada/project/appを開いて、保存を押すと固まります。',
      '[redacted-path]、保存を押すと固まります。'
    ],
    ['（C:/Users/ada/app）を開いて、固まる', '（[redacted-path]）を開いて、固まる'],
    ['打开（/Users/ada/app）。', '打开（[redacted-path]）。'],
    ['（见/Users/ada/1）客户名单）后卡死。', '（见[redacted-path]）后卡死。'],
    ['（见/Users/ada/合同，终稿）点击。', '（见[redacted-path]）点击。'],
    ['/Users/ada/合同，终稿.pdf，点击后卡死', '[redacted-path]，点击后卡死'],
    [
      '~/app，点击保存。 /Users/ada/app，随后退出。',
      '[redacted-path]，点击保存。 [redacted-path]，随后退出。'
    ],
    ['忘记密码。\n打开/Users/ada/app，点击保存。', '忘记密码。\n打开[redacted-path]，点击保存。'],
    ['打开/Users/ada/app，点击保存。 忘记密码。', '打开[redacted-path]，点击保存。 忘记密码。'],
    ['打开 /Users/ada/auth/login.ts，点击保存。', '打开 [redacted-path]，点击保存。'],
    ['打开 /Users/ada/合同，终稿 x', '打开 [redacted-path] x'],
    ['打开 /Users/ada/1.合同，终稿 x', '打开 [redacted-path] x'],
    ['打开 /Users/ada/发票.2024，张伟 x', '打开 [redacted-path] x'],
    ['打开 /Users/ada/v1.x合同，终稿 x', '打开 [redacted-path] x'],
    ['打开 /Users/ada/1）客户名单 x', '打开 [redacted-path] x'],
    ['（说明 /Users/ada/1）client_list x', '（说明 [redacted-path] x'],
    ['打开 /Users/ada/report，draft v2.pdf', '打开 [redacted-path] v2.pdf'],
    ['打开 /Users/ada/archive，part1.001 x', '打开 [redacted-path] x']
  ]) {
    const out = sanitizeCrashReportNotes(notes, 4_000)
    expect(out, notes).toBe(expected)
    expect(sanitizeCrashReportNotes(out, 4_000), notes).toBe(expected)
  }

  const report = formatUncapturedCrashReportText(
    {
      reportSource: 'help_menu',
      createdAt: '2027-01-01T00:00:00.000Z',
      appVersion: '0.0.0',
      platform: 'darwin',
      osRelease: '0',
      arch: 'arm64',
      electronVersion: '0',
      chromeVersion: '0'
    },
    '打开/Users/demo/project/app，点击保存后窗口就卡死。'
  )
  expect(report).toContain('  打开[redacted-path]，点击保存后窗口就卡死。')
  expect(sanitizeCrashReportString('打开/Users/demo/project/app，点击保存后窗口就卡死。')).toBe(
    '打开[redacted-path]'
  )
})

it('preserves monotonicity against quote closers, delimiters, URLs, and marker spoofing', () => {
  for (const [notes, expected] of [
    [
      '密码：「ab /Users/ada/app」 /tmp/b，myVal99 "/tmp/c"」/tmp/d，token:\n"a b c"',
      '密码=[redacted][redacted-path]\n"a b c"'
    ],
    ['「/Users/ada/report，草稿 x」', '「[redacted-path] x」'],
    ['打开 /Users/ada/app，点击（保存」后）', '打开 [redacted-path]'],
    [
      '打开 /Users/ada/a.png，password: demo-not-real x',
      '打开 [redacted-path],password=[redacted] x'
    ],
    ['打开 https://alice:p!/a/b，k9X2mP@internal x', '打开 https://alice:p![redacted-path] x'],
    ['打开\ue001/Users/ada/app，点击保存。', '打开\ue001[redacted-path]']
  ]) {
    expect(sanitizeCrashReportNotes(notes, 4_000), notes).toBe(expected)
  }
})

it('blocks secret lines, glued secrets, apostrophe brackets, profiles, and escapes', () => {
  for (const [notes, expected] of [
    ['password (prod): e.g. /Users/ada/app，密123 x', 'password (prod): e.g. [redacted-path] x'],
    ['密码【主】：e.g. /Users/ada/app，密123 x', '密码【主】：e.g. [redacted-path] x'],
    ['密码是！/Users/ada/app，密123 x', '密码是！[redacted-path] x'],
    [
      'password is "hello\\" world. /Users/ada/app，密123"',
      'password is "hello\\" world. [redacted-path]"'
    ],
    [
      'password is "hello.\nworld.\n/Users/ada/app，密123"',
      'password is "hello.\nworld.\n[redacted-path]"'
    ],
    [
      'password is ＂hello.\nworld.\n/Users/ada/app，密123＂',
      'password is ＂hello.\nworld.\n[redacted-path]'
    ],
    [
      '打开 /tmp/a/password\\"：foo= /Users/ada/app，密123 x',
      '打开 [redacted-path]"：foo= [redacted-path] x'
    ],
    ['\\pwd\\": /Users/ada/app，密123 x', '\\pwd\\": [redacted-path] x'],
    ['DB_PASS=/Users/ada/app，demo123 x', 'DB_PASS=[redacted-path] x'],
    ['憑證：/Users/ada/app，密123 x', '憑證：[redacted-path] x'],
    ['pwd:\nFOO=\n/Users/ada/app，密123 x', 'pwd:\nFOO=\n[redacted-path] x'],
    ['pwd="hello.\n/Users/ada/app，密123"', 'pwd="hello.\n[redacted-path]"'],
    ['打开 /Users/ada/file.password，demo123 x', '打开 [redacted-path] x'],
    ['打开 /Users/ada/app，密码ａｂｃ１２３ x', '打开 [redacted-path] x'],
    ['打开 /Users/ada/app、トークン：54321で失敗', '打开 [redacted-path]'],
    ['打开 /Users/ada/file.😀，点击保存。', '打开 [redacted-path]，点击保存。'],
    ['（打开 /Users/ada/（Bob’s）客户名单。', '（打开 [redacted-path]。'],
    ['（打开 /Users/ada/（Chris’）客户名单。', '（打开 [redacted-path]。'],
    ['打开 C:\\사용자\\김철수，박영희。', '打开 [redacted-path]'],
    ['打开 C:\\Benutzer\\Max，点击保存。', '打开 [redacted-path]'],
    ['打开 file:///Users/ada/app，点击保存。', '打开 [redacted-path]'],
    ['打开 \\\\corp\\finance，点击保存。', '打开 [redacted-path]'],
    ['打开 //wsl.localhost\\Ubuntu，点击保存。', '打开 [redacted-path]'],
    ['打开 /tmp/a&#47;Users&#47;张三，点击。', '打开 [redacted-path]'],
    ['打开 /tmp/a%25u002fUsers%25u002f张三，点击。', '打开 [redacted-path]']
  ]) {
    expect(sanitizeCrashReportNotes(notes, 4_000), notes).toBe(expected)
  }
})
