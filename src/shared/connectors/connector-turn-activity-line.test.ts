import { describe, expect, it } from 'vitest'
import {
  ACTIVITY_STEP_LEFT_OUT,
  connectorTurnActivityLine,
  connectorTurnActivityStepTitle
} from './connector-turn-activity-line'
import { redactLocalPaths } from './slack-local-paths'

const INVENTED_USER = 'morgan'

describe('connectorTurnActivityLine', () => {
  it.each([
    ['Read', '/Users/morgan/workspace/orca/src/index.ts', 'Reading index.ts'],
    ['Edit', '/home/morgan/workspace/orca/src/app.ts', 'Editing app.ts'],
    ['Read', '/root/scripts/check.sh', 'Reading check.sh'],
    ['Read', '/tmp/build/output.log', 'Reading output.log'],
    ['Read', '/private/var/folders/ab/T/report.pdf', 'Reading report.pdf'],
    ['List', '/Users/morgan', 'Listing ~'],
    ['List', '/home/morgan/', 'Listing ~'],
    ['Read', 'C:\\Users\\morgan\\workspace\\orca\\src\\index.ts', 'Reading index.ts'],
    ['Edit', 'C:/Users/morgan/workspace/orca/src/app.ts', 'Editing app.ts'],
    ['List', 'C:\\Users\\morgan', 'Listing ~'],
    ['Read', '/mnt/c/Users/morgan/workspace/orca/src/index.ts', 'Reading index.ts'],
    ['List', '/mnt/c/Users/morgan', 'Listing ~'],
    ['Read', '\\\\wsl$\\Ubuntu\\home\\morgan\\repo\\index.ts', 'Reading index.ts'],
    ['Read', '\\\\wsl.localhost\\Ubuntu\\home\\morgan\\repo\\app.ts', 'Reading app.ts'],
    ['Write', '~/notes/plan.md', 'Writing plan.md'],
    ['List', '~/', 'Listing ~'],
    ['Read', '$HOME/workspace/orca/src/config.ts', 'Reading config.ts'],
    ['Read', 'file:///Users/morgan/docs/guide.html', 'Reading guide.html'],
    ['Read', 'file://localhost/Users/morgan/docs/guide.html', 'Reading guide.html'],
    ['List', 'file://localhost/Users/morgan', 'Listing ~'],
    ['Read', 'file:///C:/Users/morgan/docs/report.pdf', 'Reading report.pdf'],
    ['Read', 'file://localhost/C:/Users/morgan/docs/report.pdf', 'Reading report.pdf'],
    ['Read', 'file:/Users/morgan/docs/guide.html', 'Reading guide.html'],
    ['Read', 'file:///mnt/c/Users/morgan/docs/spec.md', 'Reading spec.md'],
    ['Read', 'file://wsl.localhost/Ubuntu/home/morgan/docs/notes.txt', 'Reading notes.txt'],
    ['Read', 'file:///Users/morgan', 'Reading ~'],
    ['Read', '/c/Users/morgan/repo/a.ts', 'Reading a.ts'],
    ['List', '/c/Users/morgan', 'Listing ~'],
    ['Read', '/cygdrive/c/Users/morgan/a.ts', 'Reading a.ts'],
    ['Read', 'c:\\users\\morgan\\a.ts', 'Reading a.ts'],
    ['List', 'c:\\users\\morgan', 'Listing ~'],
    ['Read', '/users/morgan/a.ts', 'Reading a.ts'],
    ['Read', '\\\\fileserver\\share\\morgan\\a.ts', 'Reading a.ts'],
    ['Read', '//fileserver/share/morgan/a.ts', 'Reading a.ts'],
    ['Read', 'D:\\work\\morgan\\repo\\a.ts', 'Reading a.ts'],
    ['Read', '/opt/morgan/app/config.yaml', 'Reading config.yaml'],
    ['Read', '/mnt/d/work/morgan/a.ts', 'Reading a.ts'],
    ['Read', '/Volumes/Work/morgan/a.ts', 'Reading a.ts'],
    ['Read', '~morgan/a.ts', 'Reading a.ts'],
    ['Read', 'C:\\Documents and Settings\\morgan\\a.ts', 'Reading a.ts']
  ])('shortens local paths to file names for %s (%s)', (toolName, toolInput, expected) => {
    const line = connectorTurnActivityLine(toolName, toolInput)
    expect(line).toBe(expected)
    expect(line).not.toContain(INVENTED_USER)
    expect(line).not.toMatch(/\/Users\/|\/home\/|[A-Za-z]:\\Users\\|\/mnt\/[a-z]\/Users\//i)
  })

  it.each([
    ['Bash', 'cat /Users/morgan/workspace/src/index.ts', 'Running cat index.ts'],
    ['Bash', 'cd /Users/morgan && ls -la', 'Running cd ~ && ls -la'],
    [
      'run_command',
      'git -C /home/morgan/repo diff /home/morgan/repo/src/a.ts',
      'Running git -C repo diff a.ts'
    ],
    [
      'powershell',
      'Get-Content C:\\Users\\morgan\\repo\\config.json',
      'Running Get-Content config.json'
    ],
    ['Bash', 'cat /mnt/c/Users/morgan/repo/data.json', 'Running cat data.json'],
    ['Bash', 'cat /c/Users/morgan/repo/data.json', 'Running cat data.json'],
    ['Bash', 'cat ~/notes/todo.md', 'Running cat todo.md'],
    ['Bash', 'open file://localhost/Users/morgan/docs/guide.html', 'Running open guide.html'],
    ['Bash', 'cmd -I/Users/morgan/include', 'Running cmd -Iinclude'],
    ['Bash', 'cc -o/Users/morgan/out a.c', 'Running cc -oout a.c'],
    ['Bash', 'gcc -I~/include -L/opt/morgan/lib', 'Running gcc -Iinclude -Llib'],
    ['powershell', 'type \\\\fileserver\\share\\morgan\\a.ts', 'Running type a.ts'],
    ['powershell', 'type D:\\work\\morgan\\repo\\a.ts', 'Running type a.ts'],
    [
      'Bash',
      'cat /Users/morgan/very/deep/nested/directory/structure/that/exceeds/eighty/chars/report.json',
      'Running cat report.json'
    ]
  ])('shortens local paths inside commands for %s (%s)', (toolName, toolInput, expected) => {
    const line = connectorTurnActivityLine(toolName, toolInput)
    expect(line).toBe(expected)
    expect(line).not.toContain(INVENTED_USER)
  })

  it('trims long commands to one short line with an ellipsis and drops later lines', () => {
    const longCommand =
      'pnpm vitest run --reporter=verbose --maxWorkers=2 --bail=1 src/shared/connectors/connector-turn-activity-line.test.ts'
    const trimmed = connectorTurnActivityLine('Bash', longCommand)
    expect(trimmed).toBe(
      'Running pnpm vitest run --reporter=verbose --maxWorkers=2 --bail=1 src/shared/c…'
    )
    expect(trimmed!.length).toBeLessThanOrEqual(80)

    const longWithLatePath =
      'pnpm vitest run --reporter=verbose --maxWorkers=2 --config /Users/morgan/workspace/vitest.config.ts'
    const latePathTrimmed = connectorTurnActivityLine('Bash', longWithLatePath)
    expect(latePathTrimmed).toBe(
      'Running pnpm vitest run --reporter=verbose --maxWorkers=2 --config vitest.confi…'
    )
    expect(latePathTrimmed).not.toContain(INVENTED_USER)
    expect(latePathTrimmed).not.toContain('/Users/')

    const multiline = 'echo hello /Users/morgan/a.txt\ncat /Users/morgan/second.txt'
    expect(connectorTurnActivityLine('Bash', multiline)).toBe('Running echo hello a.txt')
    expect(connectorTurnActivityLine('Bash', '\n  pnpm test\n  echo done')).toBe(
      'Running pnpm test'
    )
    expect(
      connectorTurnActivityLine('Bash', 'API_KEY=sk-1234567890abcdef curl /Users/morgan/a.txt')
    ).toBe('Running a command')
  })

  it('matches Slack path shortening identically for non-clipped activity lines', () => {
    const samples: [string, string][] = [
      ['Read', '/Users/morgan/repo/src/connector.ts'],
      ['Edit', 'C:\\Users\\morgan\\repo\\index.ts'],
      ['Bash', 'pnpm test /Users/morgan/repo/a.test.ts'],
      ['WebFetch', 'https://docs.example.com/guide?token=secret'],
      ['Read', 'src/shared/connectors/connector-turn-activity-line.ts']
    ]
    for (const [toolName, toolInput] of samples) {
      const line = connectorTurnActivityLine(toolName, toolInput)!
      expect(redactLocalPaths(line)).toBe(line)
      expect(line).not.toContain(INVENTED_USER)
    }
  })

  it.each([
    ['/Users/morgan/bin/my-tool', undefined, 'Using my-tool'],
    ['C:\\Users\\morgan\\bin\\lint.exe', undefined, 'Using lint.exe'],
    ['/Users/morgan', undefined, 'Using ~'],
    ['API_KEY=sk-1234567890abcdef', undefined, 'Using a tool'],
    ['mcp__/Users/morgan/srv__run_check', undefined, 'Using srv (run check)'],
    ['mcp__API_KEY=sk-1234567890abcdef__run', undefined, 'Using a tool']
  ])(
    'shortens local paths and hides secrets in tool names (%s)',
    (toolName, toolInput, expected) => {
      const line = connectorTurnActivityLine(toolName, toolInput)
      expect(line).toBe(expected)
      expect(line).not.toContain(INVENTED_USER)
    }
  )
})

describe('connectorTurnActivityStepTitle', () => {
  it.each([
    ['Inspect /Users/morgan/repo/src/index.ts', 'Inspect index.ts'],
    ['Check C:\\Users\\morgan\\repo\\config.json', 'Check config.json'],
    ['Read /mnt/c/Users/morgan/work/data.csv', 'Read data.csv'],
    ['Update ~/notes/plan.md and file:///Users/morgan/docs/spec.md', 'Update plan.md and spec.md'],
    ['Check /Users/morgan', 'Check ~']
  ])('shortens local paths in plan steps (%s)', (input, expected) => {
    const title = connectorTurnActivityStepTitle(input)
    expect(title).toBe(expected)
    expect(title).not.toContain(INVENTED_USER)
  })

  it('still hides steps that look like secrets', () => {
    expect(connectorTurnActivityStepTitle('Set API_KEY=sk-1234567890abcdef')).toBe(
      ACTIVITY_STEP_LEFT_OUT
    )
  })
})
