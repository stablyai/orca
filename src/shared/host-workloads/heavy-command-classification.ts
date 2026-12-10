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
    .replace(/\.(?:exe|cmd|bat)$/, '')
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
    ['tc', 'typecheck', 'type-check', 'check', 'verify', 'tsc', 'vue-tsc', 'svelte-check'].includes(
      name
    )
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
  if (depth > 4 || INSPECTION_FLAGS.has(args[0] ?? '')) {
    return null
  }
  const name = heavyCommandBasename(program)
  if (name === 'node' || name === 'nodejs') {
    const script = commandIndex(args, NODE_VALUE_FLAGS)
    if (
      args
        .slice(0, script)
        .some((arg) => ['-e', '--eval', '-p', '--print', '-c', '--check'].includes(arg))
    ) {
      return null
    }
    return args[script]
      ? classifyHeavyCommand(args[script], args.slice(script + 1), depth + 1)
      : null
  }
  if (PACKAGE_MANAGERS.has(name)) {
    return packageCommandKind(name, args, depth)
  }
  if (name === 'corepack' || name === 'corepack.cjs') {
    const target = commandIndex(args, PACKAGE_VALUE_FLAGS)
    return args[target]
      ? classifyHeavyCommand(args[target], args.slice(target + 1), depth + 1)
      : null
  }
  if (['npx', 'npx-cli.js', 'bunx'].includes(name)) {
    const target = commandIndex(args, PACKAGE_VALUE_FLAGS)
    return args[target]
      ? classifyHeavyCommand(args[target], args.slice(target + 1), depth + 1)
      : null
  }
  if (/^python(?:\d+(?:\.\d+)*)?$/.test(name)) {
    const module = args.indexOf('-m')
    return module !== -1
      ? classifyHeavyCommand(args[module + 1] ?? '', args.slice(module + 2), depth + 1)
      : null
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
  if (['tsc', 'tsc.js', 'vue-tsc', 'svelte-check'].includes(name)) {
    return 'typecheck'
  }
  if (['eslint', 'eslint.js', 'oxlint', 'biome'].includes(name)) {
    return 'lint'
  }
  if (name === 'cargo' || name === 'swift' || name === 'dotnet') {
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
  if (name === 'rustc') {
    return args.includes('--print') ? null : 'build'
  }
  if (
    [
      'gradle',
      'gradlew',
      'xcodebuild',
      'make',
      'gmake',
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
