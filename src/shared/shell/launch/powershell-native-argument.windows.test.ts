import 'smol-toml'
import '../../orca-profiles/constants'
import '../../source-control/ai/settings/source-control-ai-recipe-save'
import '../../source-control/ai/source-control-ai-operation-policy'
import '../../source-control/ai/recipes/source-control-action-launch-preferences'
import '../../agent-launch/startup/agent-startup-plan-inputs'
import '../../agent-launch/startup/tui-agent-startup'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runProcess } from '@orca/process-host'
import './agents/powershell-agent-wrappers'
import { getPowerShellOmpShellWrapper } from '../../../main/pty/shell-startup/omp-shell-wrapper'
import { planHermesStartupQuery } from '../../agent-launch/startup/hermes-startup-query'
import { escapeWindowsPowerShellPrompt } from '../../agent-launch/startup/windows-powershell-prompt-quotes'
import {
  CODEX_REMOTE_VIEWER_SSH_CONNECTION,
  REMOTE_VIEWER_CLIPBOARD_ENV
} from '../../clipboard/remote-viewer-clipboard-env'
import {
  CODEX_SHELL_FUNCTION_BINARY_ENV,
  getPowerShellCodexShellLaunchPreflight
} from './agents/codex-shell-function'
import {
  getPowerShellEscapeNativeArgsFunction,
  quotePowerShellLiteral
} from './powershell-native-argument'

/** Runs `build(native)` in `powershell`, where `native` invokes a program that records its argv. */
async function captureNativeArgv(
  root: string,
  powershell: string,
  build: (native: string) => string
): Promise<string[]> {
  const capturePath = join(root, 'argv.json')
  const scriptPath = join(root, 'capture.js')
  await writeFile(
    scriptPath,
    `require('node:fs').writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify(process.argv.slice(2)))`
  )
  const native = `& ${quotePowerShellLiteral(process.execPath)} ${quotePowerShellLiteral(scriptPath)}`
  const result = await runProcess({
    program: powershell,
    args: ['-NoProfile', '-NonInteractive', '-Command', build(native)],
    cwd: root
  })
  expect(result.code, JSON.stringify(result)).toBe(0)
  const argv: string[] = JSON.parse(await readFile(capturePath, 'utf8'))
  return argv
}

// Why native: argv marshalling, not the generated text, is what a launched agent actually receives.

const isWindows = process.platform === 'win32'

it.skipIf(!isWindows)(
  'runs npm Codex past a policy-blocked shim with its args, stdin and exit code',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca npm codex '))
    try {
      const bin = join(root, 'node_modules', '@openai', 'codex', 'bin')
      await mkdir(bin, { recursive: true })
      const own = join(root, 'own')
      await mkdir(own)
      await writeFile(join(own, '.orca-managed-home.bak'), 'a1')
      const account = join(root, 'my [logins]', 'a1', 'home')
      await mkdir(account, { recursive: true })
      await writeFile(join(account, '.orca-managed-home-linked'), 'a1')
      await writeFile(join(root, 'codex.ps1'), "throw 'unexpected PowerShell shim'")
      await writeFile(
        join(bin, 'codex.js'),
        "if (process.argv.includes('--help')) console.log('--no-daemon'); else { console.log(process.argv.slice(2).join('|')); process.stdin.pipe(process.stdout); process.exitCode = 17 }"
      )
      const result = await runProcess({
        program: 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Restricted',
          '-Command',
          [
            "$ErrorActionPreference = 'Stop'",
            `$env:PATH = ${quotePowerShellLiteral(`${root};`)} + $env:PATH`,
            getPowerShellEscapeNativeArgsFunction(),
            getPowerShellCodexShellLaunchPreflight(),
            // A pinned home of the user keeps its own login store; an Orca account home reads auth.json.
            `$env:ORCA_CODEX_HOME = ${quotePowerShellLiteral(own)}; '' | codex own`,
            `$env:ORCA_CODEX_HOME = ${quotePowerShellLiteral(account)}; '' | codex managed`,
            '$env:ORCA_CODEX_HOME = $null',
            "'from stdin' | codex 'arg & value'",
            'exit $LASTEXITCODE'
          ].join('\n')
        ],
        cwd: root,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([k]) => !k.startsWith('ORCA_'))
          ),
          ORCA_PANE_KEY: 'pane'
        }
      })
      expect(result.code, JSON.stringify(result)).toBe(17)
      expect(result.stdout.split(/\r?\n/).filter(Boolean)).toEqual([
        "--no-daemon|-c|shell_environment_policy.set.ORCA_PANE_KEY='pane'|own",
        "--no-daemon|-c|shell_environment_policy.set.ORCA_PANE_KEY='pane'|-c|cli_auth_credentials_store=file|managed",
        "--no-daemon|-c|shell_environment_policy.set.ORCA_PANE_KEY='pane'|arg & value",
        'from stdin'
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it.skipIf(!isWindows)(
  'routes a full-path Codex target through the PowerShell codex function with scoped SSH_CONNECTION',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca full path codex '))
    try {
      const bin = join(root, 'node_modules', '@openai', 'codex', 'bin')
      await mkdir(bin, { recursive: true })
      const shim = join(root, 'codex.ps1')
      await writeFile(shim, "throw 'unexpected PowerShell shim'")
      await writeFile(
        join(bin, 'codex.js'),
        `if (process.argv.includes('--help')) console.log('--no-daemon'); else console.log([process.env.SSH_CONNECTION ?? '<unset>', process.env.${CODEX_SHELL_FUNCTION_BINARY_ENV} ?? '<unset>', ...process.argv.slice(2)].join('|'))`
      )
      const result = await runProcess({
        program: 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Restricted',
          '-Command',
          [
            "$ErrorActionPreference = 'Stop'",
            getPowerShellEscapeNativeArgsFunction(),
            getPowerShellCodexShellLaunchPreflight(),
            "__orca_codex_launch --profile work 'hello world'",
            '$s = if ($env:SSH_CONNECTION) { $env:SSH_CONNECTION } else { "<unset>" }; $b = if ($env:ORCA_CODEX_BINARY) { $env:ORCA_CODEX_BINARY } else { "<unset>" }; Write-Output "AFTER:$s|$b"'
          ].join('\n')
        ],
        cwd: root,
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(
              ([k]) => !k.startsWith('ORCA_') && k !== 'SSH_CONNECTION' && k !== 'SSH_TTY'
            )
          ),
          [REMOTE_VIEWER_CLIPBOARD_ENV]: '1',
          [CODEX_SHELL_FUNCTION_BINARY_ENV]: shim
        }
      })
      expect(result.code, JSON.stringify(result)).toBe(0)
      expect(result.stdout.split(/\r?\n/).filter(Boolean)).toEqual([
        `${CODEX_REMOTE_VIEWER_SSH_CONNECTION}|<unset>|--no-daemon|-c|shell_environment_policy.set.SSH_CONNECTION=''|--profile|work|hello world`,
        'AFTER:<unset>|<unset>'
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

const pwshAvailable =
  isWindows &&
  spawnSync('pwsh.exe', ['-NoProfile', '-Command', 'exit 0'], { windowsHide: true }).status === 0

const POWERSHELLS = [
  { name: 'Windows PowerShell', powershell: 'powershell.exe', prelude: '', available: isWindows },
  { name: 'pwsh', powershell: 'pwsh.exe', prelude: '', available: pwshAvailable },
  {
    name: 'pwsh with Legacy passing',
    powershell: 'pwsh.exe',
    prelude: "$PSNativeCommandArgumentPassing = 'Legacy'",
    available: pwshAvailable
  }
]

describe.each(POWERSHELLS)(
  '__OrcaEscapeNativeArgs under $name',
  ({ powershell, prelude, available }) => {
    it.skipIf(!available)('delivers embedded quotes and backslashes exactly', async () => {
      const root = await mkdtemp(join(tmpdir(), 'orca-ps-native-args-'))
      try {
        for (const value of [
          'say "hi" to "bob"',
          'line1 "a"\nline2 "b c"',
          'path C:\\dir\\" end "q"',
          'a "" b',
          'a"b',
          'a"b c"d',
          '"fix the login bug"',
          'look in C:\\dir\\',
          'look in C:\\dir\\\n',
          'C:\\no-space\\',
          'C:\\no-space\\\n',
          'model_reasoning_effort="high"',
          'model="true"',
          'model="42"',
          'model="a\\"b"',
          '{"fastMode":false,"theme":"light","env":{"KEEP":"yes"}}',
          'Fix " --dangerously-bypass-approvals-and-sandbox " thanks'
        ]) {
          // Why assign then splat: the agent wrappers hand their $args to the program this way.
          const argv = await captureNativeArgv(
            root,
            powershell,
            (native) =>
              `${prelude}\n${getPowerShellEscapeNativeArgsFunction()}\n` +
              `function agent { $a = @(__OrcaEscapeNativeArgs 'node.exe' $args); ${native} @a }\n` +
              `agent ${quotePowerShellLiteral(value)}`
          )
          expect(argv).toEqual([value])
        }
      } finally {
        await rm(root, { recursive: true, force: true })
      }
    })

    it.skipIf(!available)(
      'preserves empty arguments for native executables and cmd metacharacters for .cmd shims',
      async () => {
        const root = await mkdtemp(join(tmpdir(), 'orca-ps-native-cmd-'))
        try {
          const capturePath = join(root, 'argv.jsonl')
          const scriptPath = join(root, 'capture.js')
          await writeFile(
            scriptPath,
            `require('node:fs').appendFileSync(${JSON.stringify(capturePath)}, JSON.stringify(process.argv.slice(2)) + '\\n')`
          )
          // Match npm's IF EXIST (...) shim where an unquoted ) closes the parenthesized block early.
          const shimPath = join(root, 'agent.cmd')
          await writeFile(
            shimPath,
            [
              '@IF EXIST "%~dp0\\node.exe" (',
              `  "${process.execPath}" "${scriptPath}" %*`,
              ') ELSE (',
              `  "${process.execPath}" "${scriptPath}" %*`,
              ')',
              ''
            ].join('\r\n')
          )

          const emptyArgCases = [
            ['--system-prompt', '', 'fix the bug'],
            ['', ''],
            ['', 'spaced arg', '']
          ]
          const cmdArgCases = [
            [
              '--allowedTools',
              'Bash(git:*)',
              '--system-prompt',
              '',
              'https://example.com/?a=1&b=2'
            ],
            ['a^b', 'foo|bar', 'a<b', 'a>b', '(foo)', 'Read,Edit', 'a;b', 'key=value'],
            ['a "b" & c', 'foo&bar\\', 'arg with spaces & ampersand'],
            ['100% done', '%CMDCMDLINE:~0,1%&echo X', 'say "hi & echo X" now']
          ]
          const cmdBackslashOperatorCases = [
            ['open "C:\\dir\\" & echo X'],
            ['C:\\%USERNAME% is & echo X'],
            ['a\\" b & echo X']
          ]
          const native = `& ${quotePowerShellLiteral(process.execPath)} ${quotePowerShellLiteral(scriptPath)}`
          const lines = [
            prelude,
            getPowerShellEscapeNativeArgsFunction(),
            `$shim = ${quotePowerShellLiteral(shimPath)}`,
            `function runExe { $a = @(__OrcaEscapeNativeArgs 'node.exe' $args); ${native} @a; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }`,
            `function runCmd { $a = @(__OrcaEscapeNativeArgs $shim $args); & $shim @a; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE } }`,
            ...emptyArgCases.map((args) => `runExe ${args.map(quotePowerShellLiteral).join(' ')}`),
            ...cmdArgCases.map((args) => `runCmd ${args.map(quotePowerShellLiteral).join(' ')}`),
            ...cmdBackslashOperatorCases.map(
              (args) => `runCmd ${args.map(quotePowerShellLiteral).join(' ')}`
            )
          ]
          const result = await runProcess({
            program: powershell,
            args: ['-NoProfile', '-NonInteractive', '-Command', lines.join('\n')],
            cwd: root
          })
          expect(result.code, JSON.stringify(result)).toBe(0)
          const recorded: string[][] = (await readFile(capturePath, 'utf8'))
            .trim()
            .split(/\r?\n/)
            .map((line) => JSON.parse(line))
          const expectedBackslash = cmdBackslashOperatorCases.map((args) =>
            powershell === 'pwsh.exe' ? args.map((arg) => ` ${arg} `) : args
          )
          expect(recorded).toEqual([...emptyArgCases, ...cmdArgCases, ...expectedBackslash])
        } finally {
          await rm(root, { recursive: true, force: true })
        }
      }
    )
  }
)

it.skipIf(!isWindows)(
  'preserves single-line quotes, empty arguments and cmd metacharacters in the PowerShell omp wrapper',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-ps-omp-single-'))
    try {
      const capturePath = join(root, 'argv.jsonl')
      const scriptPath = join(root, 'capture.js')
      await writeFile(
        scriptPath,
        `require('node:fs').appendFileSync(${JSON.stringify(capturePath)}, JSON.stringify(process.argv.slice(2)) + '\\n')`
      )
      await writeFile(
        join(root, 'omp.cmd'),
        [
          '@IF EXIST "%~dp0\\node.exe" (',
          `  "${process.execPath}" "${scriptPath}" %*`,
          ') ELSE (',
          `  "${process.execPath}" "${scriptPath}" %*`,
          ')',
          ''
        ].join('\r\n')
      )
      const expected = ['--flag', '', 'say "hi"', 'https://example.com/?a=1&b=2', 'Bash(git:*)']
      const literalArgs = expected.map(quotePowerShellLiteral).join(' ')
      const result = await runProcess({
        program: 'powershell.exe',
        args: [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          [
            `$env:PATH = ${quotePowerShellLiteral(`${root};`)} + $env:PATH`,
            getPowerShellOmpShellWrapper(),
            getPowerShellEscapeNativeArgsFunction(),
            `omp ${literalArgs}`,
            'if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }',
            'omp',
            'exit $LASTEXITCODE'
          ].join('\n')
        ],
        cwd: root,
        env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('ORCA_')))
      })
      expect(result.code, JSON.stringify(result)).toBe(0)
      const recorded: string[][] = (await readFile(capturePath, 'utf8'))
        .trim()
        .split(/\r?\n/)
        .map((line) => JSON.parse(line))
      expect(recorded).toEqual([expected, []])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

describe.each(POWERSHELLS)(
  'Windows .cmd agent prompt quoting under $name',
  ({ powershell, prelude, available }) => {
    it.skipIf(!available)(
      'delivers prompts with quotes, operators, and percent signs to .cmd shims without executing cmd operators',
      async () => {
        const root = await mkdtemp(join(tmpdir(), 'orca-ps-cmd-shim-prompt-'))
        try {
          const capturePath = join(root, 'argv.jsonl')
          const markerPath = join(root, 'injected.txt')
          const scriptPath = join(root, 'capture.js')
          await writeFile(
            scriptPath,
            `require('node:fs').appendFileSync(${JSON.stringify(capturePath)}, JSON.stringify(process.argv.slice(2)) + '\\n')`
          )
          const shimBody = [
            '@IF EXIST "%~dp0\\node.exe" (',
            `  "${process.execPath}" "${scriptPath}" %*`,
            ') ELSE (',
            `  "${process.execPath}" "${scriptPath}" %*`,
            ')',
            ''
          ].join('\r\n')
          await writeFile(join(root, 'gemini.cmd'), shimBody)
          await writeFile(join(root, 'hermes.cmd'), shimBody)

          const prompts = [
            `say "hi & echo PWNED > ${markerPath}" now`,
            `https://example.com/?a=1&echo+PWNED>${markerPath}`,
            `%CMDCMDLINE:~0,1%&echo PWNED > ${markerPath}`,
            '100% done',
            `open "C:\\dir\\" & echo PWNED > ${markerPath}`,
            `C:\\%USERNAME% is & echo PWNED > ${markerPath}`,
            `a\\" b & echo PWNED > ${markerPath}`,
            `"&echo PWNED>${markerPath}&rem \\"\u0085`
          ]
          const shellName = powershell === 'pwsh.exe' ? 'pwsh.exe' : 'powershell.exe'
          const lines = [
            prelude,
            'Set-StrictMode -Version Latest',
            `$env:PATH = ${quotePowerShellLiteral(`${root};`)} + $env:PATH`,
            ...prompts.map((prompt) => {
              const raw = `gemini --prompt-interactive ${quotePowerShellLiteral(prompt)}`
              return escapeWindowsPowerShellPrompt(
                raw,
                'gemini',
                ['claude', 'codex', 'omp'],
                shellName
              )
            })
          ]
          const result = await runProcess({
            program: powershell,
            args: ['-NoProfile', '-NonInteractive', '-Command', lines.join('\n')],
            cwd: root
          })
          expect(result.code, JSON.stringify(result)).toBe(0)

          if (powershell === 'powershell.exe') {
            for (const prompt of prompts) {
              const plan = planHermesStartupQuery({
                baseCommand: 'hermes.cmd',
                prompt,
                platform: 'win32',
                shell: 'powershell'
              })
              expect(plan).not.toBeNull()
              const hermesResult = await runProcess({
                program: 'powershell.exe',
                args: ['-NoProfile', '-NonInteractive', '-Command', plan!.command],
                cwd: root,
                env: {
                  ...process.env,
                  PATH: `${root};${process.env.PATH ?? ''}`,
                  ...plan!.env
                }
              })
              expect(hermesResult.code, JSON.stringify(hermesResult)).toBe(0)
            }
          }

          const recorded: string[][] = (await readFile(capturePath, 'utf8'))
            .trim()
            .split(/\r?\n/)
            .map((line) => JSON.parse(line))
          const expectedGemini = prompts.map((prompt) => [
            '--prompt-interactive',
            powershell === 'pwsh.exe' && /\\["%]/.test(prompt) ? ` ${prompt} ` : prompt
          ])
          const expectedHermes =
            powershell === 'powershell.exe'
              ? prompts.map((prompt) => ['chat', `--query=${prompt}`, '--tui'])
              : []
          expect(recorded).toEqual([...expectedGemini, ...expectedHermes])
          await expect(readFile(markerPath, 'utf8')).rejects.toThrow()
        } finally {
          await rm(root, { recursive: true, force: true })
        }
      }
    )
  }
)
