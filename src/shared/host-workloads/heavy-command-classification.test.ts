import { expect, it } from 'vitest'
import { classifyHeavyCommand } from './heavy-command-classification'
import { heavyCommandChildLimits } from './heavy-command-child-limits'
import { defaultHeavyCommandPolicy } from './heavy-command-policy'

it('admits one-shot Pyright checks without holding a slot for a language server or watcher', () => {
  expect([
    classifyHeavyCommand('uv', ['run', 'pyright', '--project', 'project.json']),
    classifyHeavyCommand('python3', ['-m', 'pyright']),
    classifyHeavyCommand('node.exe', ['C:\\repo\\node_modules\\pyright\\index.js']),
    classifyHeavyCommand('npm', ['exec', '--', 'basedpyright']),
    classifyHeavyCommand('pyright-langserver', ['--stdio']),
    classifyHeavyCommand('pyright', ['--watch']),
    classifyHeavyCommand('node', ['other/index.js'])
  ]).toEqual(['typecheck', 'typecheck', 'typecheck', 'typecheck', null, null, null])
})

it('classifies nested runner argv without treating option values as commands', () => {
  expect([
    classifyHeavyCommand('pnpm', ['--filter', 'docs', 'test']),
    classifyHeavyCommand('pnpm', ['exec', 'vitest', 'run']),
    classifyHeavyCommand('C:\\node\\node.exe', [
      '--require',
      'bootstrap.js',
      'C:\\repo\\node_modules\\typescript\\bin\\tsc',
      '--noEmit'
    ]),
    classifyHeavyCommand('python3', ['-m', 'pytest', '-n', 'auto']),
    classifyHeavyCommand('python3', ['tool.py', '-m', 'pytest']),
    classifyHeavyCommand('python3', ['-X', 'dev', '-m', 'unittest', 'discover']),
    classifyHeavyCommand('cargo', ['+stable', 'test']),
    classifyHeavyCommand('cargo', ['build', '-v']),
    classifyHeavyCommand('node', ['-e', 'console.log("vitest")']),
    classifyHeavyCommand('pnpm', ['--version']),
    classifyHeavyCommand('git', ['status'])
  ]).toEqual(['test', 'test', 'typecheck', 'test', null, 'test', 'test', 'build', null, null, null])
  const policy = defaultHeavyCommandPolicy(16 * 1024 ** 3)
  const explicit = heavyCommandChildLimits(
    'vitest',
    ['run', '--maxWorkers=7'],
    { NODE_OPTIONS: '--max-old-space-size=1024', PYTEST_XDIST_AUTO_NUM_WORKERS: '3' },
    policy
  )
  expect(explicit.args).toEqual(['run', '--maxWorkers=7'])
  expect(explicit.env.NODE_OPTIONS).toBe('--max-old-space-size=1024')
  expect(explicit.env.PYTEST_XDIST_AUTO_NUM_WORKERS).toBe('3')
  const windows = heavyCommandChildLimits(
    'node.exe',
    ['job.js'],
    { node_options: '--max-old-space-size=1024', cargo_build_jobs: '5' },
    policy,
    'win32'
  )
  expect(windows.env.NODE_OPTIONS).toBe('--max-old-space-size=1024')
  expect(windows.env.CARGO_BUILD_JOBS).toBe('5')
  expect('node_options' in windows.env).toBe(false)
  expect('cargo_build_jobs' in windows.env).toBe(false)
  expect(
    heavyCommandChildLimits('node', ['/repo/node_modules/vitest/vitest.mjs', 'run'], {}, policy)
      .args
  ).toEqual(['/repo/node_modules/vitest/vitest.mjs', 'run', '--maxWorkers=2'])
  expect(heavyCommandChildLimits('node', ['build.js', 'vitest'], {}, policy).args).toEqual([
    'build.js',
    'vitest'
  ])
  expect(
    heavyCommandChildLimits('pnpm', ['exec', 'vitest', 'run', '--', 'file.test.ts'], {}, policy)
      .args
  ).toEqual(['exec', 'vitest', 'run', '--maxWorkers=2', '--', 'file.test.ts'])
  expect(heavyCommandChildLimits('pnpm', ['exec', 'gradle', 'build'], {}, policy).args).toEqual([
    'exec',
    'gradle',
    'build',
    '--max-workers=2'
  ])
  expect(
    heavyCommandChildLimits('pnpm', ['exec', 'gradle', 'build', '--max-workers=7'], {}, policy).args
  ).toEqual(['exec', 'gradle', 'build', '--max-workers=7'])
  expect(
    heavyCommandChildLimits('npx', ['xcodebuild', '-scheme', 'App', '--', '-jobs'], {}, policy).args
  ).toEqual(['xcodebuild', '-scheme', 'App', '-jobs', '2', '--', '-jobs'])
  expect(heavyCommandChildLimits('npx', ['xcodebuild', '-jobs', '7'], {}, policy).args).toEqual([
    'xcodebuild',
    '-jobs',
    '7'
  ])
})

it('distinguishes make inspection flags from option values and mixed build goals', () => {
  expect(classifyHeavyCommand('make', ['-n', 'test-api'])).toBeNull()
  expect(classifyHeavyCommand('gmake', ['-C', 'app', '--dry-run', 'build'])).toBeNull()
  expect(classifyHeavyCommand('make', ['help'])).toBeNull()
  expect(classifyHeavyCommand('make', ['help', 'test'])).toBe('build')
  expect(classifyHeavyCommand('make', ['-f', '-n', 'test'])).toBe('build')
  expect(classifyHeavyCommand('make', ['--', '-n'])).toBe('build')
})
