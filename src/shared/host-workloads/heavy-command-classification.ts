import { isMakeInspection } from './make-command-inspection'
import type { HeavyCommandKind } from './heavy-command-types'

const PACKAGE_MANAGERS = new Set([
  'pnpm',
  'pnpm.cjs',
  'pnpm.js',
  'npm',
  'npm-cli.js',
  'yarn',
  'yarn.js',
  'yarn.cjs',
  'bun'
])
const PACKAGE_VALUE_FLAGS = new Set([
  '-C',
  '--dir',
  '--cwd',
  '--prefix',
  '--filter',
  '-F',
  '--registry',
  '--store-dir',
  '--config'
])
const NODE_VALUE_FLAGS = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '--conditions',
  '--inspect-port',
  '--max-old-space-size',
  '--max_old_space_size',
  '--max-semi-space-size',
  '--stack-size',
  '--title'
])
const INSPECTION_FLAGS = new Set(['--help', '-h', '--version', '-v', '-version'])

export function heavyCommandBasename(program: string): string {
  return (program.replaceAll('\\', '/').split('/').at(-1) ?? '')
    .toLowerCase()
    .replace(/\.(?:exe|com|cmd|bat)$/, '')
}

function scriptKind(script: string): HeavyCommandKind | null {
  const name = script.toLowerCase().split(':')[0]
  if (['test', 'tests', 'jest', 'vitest', 'pytest', 'e2e', 'bench', 'benchmark'].includes(name)) {
    return 'test'
  }
  if (['build', 'compile', 'bundle', 'package', 'webpack', 'rollup', 'turbo'].includes(name)) {
    return 'build'
  }
  if (
    [
      'tc',
      'pyright',
      'basedpyright',
      'typecheck',
      'type-check',
      'check',
      'verify',
      'tsc',
      'vue-tsc',
      'svelte-check'
    ].includes(name)
  ) {
    return 'typecheck'
  }
  if (['lint', 'eslint', 'oxlint', 'biome'].includes(name)) {
    return 'lint'
  }
  return null
}

function commandIndex(args: readonly string[], valueFlags: ReadonlySet<string>): number {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === '--') {
      return index + 1
    }
    if (valueFlags.has(arg)) {
      index++
    } else if (!arg.startsWith('-')) {
      return index
    }
  }
  return args.length
}

export function heavyCommandTarget(
  program: string,
  args: readonly string[],
  argumentOffset = 0,
  depth = 0
): { program: string; args: readonly string[]; argumentOffset: number } | null {
  if (depth > 4 || INSPECTION_FLAGS.has(args[0] ?? '')) {
    return null
  }
  const name = heavyCommandBasename(program)
  let index: number | null = null
  if (name === 'node' || name === 'nodejs') {
    index = commandIndex(args, NODE_VALUE_FLAGS)
    if (
      args
        .slice(0, index)
        .some((arg) => ['-e', '--eval', '-p', '--print', '-c', '--check'].includes(arg))
    ) {
      return null
    }
  } else if (['corepack', 'corepack.cjs', 'npx', 'npx-cli.js', 'bunx'].includes(name)) {
    index = commandIndex(args, PACKAGE_VALUE_FLAGS)
  } else if (PACKAGE_MANAGERS.has(name)) {
    const command = commandIndex(args, PACKAGE_VALUE_FLAGS)
    if (args[command] === 'exec' || args[command] === 'x') {
      index = command + 1 + commandIndex(args.slice(command + 1), PACKAGE_VALUE_FLAGS)
    }
  }
  if (index === null) {
    return { program, args, argumentOffset }
  }
  return args[index]
    ? heavyCommandTarget(args[index], args.slice(index + 1), argumentOffset + index + 1, depth + 1)
    : null
}

function packageCommandKind(
  program: string,
  args: readonly string[],
  depth: number
): HeavyCommandKind | null {
  const index = commandIndex(args, PACKAGE_VALUE_FLAGS)
  const command = args[index]
  if (!command) {
    return program.startsWith('yarn') ? 'install' : null
  }
  if (
    ['install', 'i', 'ci', 'add', 'update', 'up', 'upgrade', 'rebuild', 'dlx'].includes(command)
  ) {
    return 'install'
  }
  if (command === 'exec' || command === 'x') {
    const target = commandIndex(args.slice(index + 1), PACKAGE_VALUE_FLAGS) + index + 1
    return args[target]
      ? classifyHeavyCommand(args[target], args.slice(target + 1), depth + 1)
      : null
  }
  if (command === 'run' || command === 'run-script') {
    const target = commandIndex(args.slice(index + 1), PACKAGE_VALUE_FLAGS) + index + 1
    return scriptKind(args[target] ?? '')
  }
  return scriptKind(command)
}

export function classifyHeavyCommand(
  program: string,
  args: readonly string[],
  depth = 0
): HeavyCommandKind | null {
  const target = heavyCommandTarget(program, args, 0, depth)
  if (target === null) {
    return null
  }
  program = target.program
  args = target.args
  const name = heavyCommandBasename(program)
  if (PACKAGE_MANAGERS.has(name)) {
    return packageCommandKind(name, args, depth)
  }
  if (/^python(?:\d+(?:\.\d+)*)?$/.test(name)) {
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]
      if (arg === '-m') {
        return classifyHeavyCommand(args[index + 1] ?? '', args.slice(index + 2), depth + 1)
      }
      if (arg === '-c' || arg === '--' || !arg.startsWith('-')) {
        break
      }
      if (arg === '-W' || arg === '-X') {
        index++
      }
    }
    return null
  }
  if (
    [
      'pytest',
      'py.test',
      'unittest',
      'vitest',
      'vitest.mjs',
      'jest',
      'jest.js',
      'mocha',
      'ava'
    ].includes(name)
  ) {
    return 'test'
  }
  if (
    name === 'pyright' ||
    name === 'basedpyright' ||
    /(?:^|[\\/])(?:based)?pyright[\\/]index\.js$/.test(program)
  ) {
    return args.includes('--watch') || args.includes('-w') ? null : 'typecheck'
  }
  if (['tsc', 'tsc.js', 'vue-tsc', 'svelte-check'].includes(name)) {
    return 'typecheck'
  }
  if (['eslint', 'eslint.js', 'oxlint', 'biome'].includes(name)) {
    return 'lint'
  }
  if (name === 'cargo' || name === 'swift' || name === 'dotnet') {
    if (name === 'cargo' && args[0]?.startsWith('+')) {
      args = args.slice(1)
    }
    const command =
      args[commandIndex(args, new Set(['--manifest-path', '--project', '--package-path']))]
    if (command === 'test' || command === 'bench') {
      return 'test'
    }
    if (command === 'check' || command === 'clippy') {
      return 'typecheck'
    }
    if (['install', 'restore', 'update', 'resolve'].includes(command)) {
      return 'install'
    }
    return ['build', 'run', 'publish', 'pack'].includes(command) ? 'build' : null
  }
  if (name === 'pip' || /^pip\d+(?:\.\d+)?$/.test(name)) {
    return ['install', 'download', 'wheel'].includes(args[0]) ? 'install' : null
  }
  if (name === 'uv') {
    if (args[0] === 'sync' || args[0] === 'lock') {
      return 'install'
    }
    if (args[0] === 'pip') {
      return classifyHeavyCommand('pip', args.slice(1), depth + 1)
    }
    if (args[0] === 'run') {
      const target =
        commandIndex(args.slice(1), new Set(['--project', '--directory', '--python'])) + 1
      return args[target]
        ? classifyHeavyCommand(args[target], args.slice(target + 1), depth + 1)
        : null
    }
  }
  if (name === 'java' && args.some((arg) => /^org\.gradle\.(?:launcher|wrapper)\./.test(arg))) {
    return args.some((arg) => arg === '--stop' || arg === '--status') ? null : 'build'
  }
  if (name === 'make' || name === 'gmake') {
    return isMakeInspection(args) ? null : 'build'
  }
  if (name === 'rustc') {
    return args.includes('--print') ? null : 'build'
  }
  if (
    [
      'gradle',
      'gradlew',
      'xcodebuild',
      'ninja',
      'msbuild',
      'webpack',
      'webpack.js',
      'rollup',
      'rollup.js'
    ].includes(name)
  ) {
    return args.some((arg) => arg === '--stop' || arg === '--status') ? null : 'build'
  }
  if (name === 'cmake') {
    return args.includes('--build') ? 'build' : null
  }
  if (['vite', 'vite.js', 'vite.mjs', 'next', 'next.js', 'next-server'].includes(name)) {
    return args.includes('build') ? 'build' : null
  }
  if (name === 'emulator') {
    return args.some((arg) => arg === '-list-avds' || arg === '-help' || arg === '-version')
      ? null
      : 'emulator'
  }
  return null
}
