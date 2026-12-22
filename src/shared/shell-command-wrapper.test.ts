import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import {
  applyShellCommandWrapper,
  normalizeShellCommandWrapper,
  SHELL_COMMAND_WRAPPER_PLACEHOLDERS
} from './shell-command-wrapper'

describe('normalizeShellCommandWrapper', () => {
  it('trims and drops blank wrappers', () => {
    expect(normalizeShellCommandWrapper(undefined)).toBeUndefined()
    expect(normalizeShellCommandWrapper(null)).toBeUndefined()
    expect(normalizeShellCommandWrapper('')).toBeUndefined()
    expect(normalizeShellCommandWrapper('   ')).toBeUndefined()
    expect(normalizeShellCommandWrapper('  devenv shell -- $CMD  ')).toBe('devenv shell -- $CMD')
  })
})

describe('applyShellCommandWrapper', () => {
  it('is a no-op without a wrapper', () => {
    expect(applyShellCommandWrapper(undefined, "claude 'hello world'")).toBe("claude 'hello world'")
    expect(applyShellCommandWrapper('', "claude 'hello world'")).toBe("claude 'hello world'")
    expect(applyShellCommandWrapper('   ', "claude 'hello world'")).toBe("claude 'hello world'")
  })

  it('is a no-op when the command is blank', () => {
    expect(applyShellCommandWrapper('devenv shell -- $CMD', '')).toBe('')
    expect(applyShellCommandWrapper('devenv shell -- $CMD', '   ')).toBe('')
    expect(applyShellCommandWrapper('devenv shell -- $CMD', null)).toBe('')
    expect(applyShellCommandWrapper('devenv shell -- $CMD', undefined)).toBe('')
  })

  it('substitutes $CMD for devenv-style wrappers without re-quoting', () => {
    expect(applyShellCommandWrapper('devenv shell -- $CMD', "claude --yolo 'fix me'")).toBe(
      "devenv shell -- claude --yolo 'fix me'"
    )
  })

  it('keeps leading environment assignments attached to the wrapper process', () => {
    expect(
      applyShellCommandWrapper(
        'devenv shell -- $CMD',
        `NODE_ENV=development PROJECT_NAME='orca app' node ./scripts/start.js`
      )
    ).toBe("NODE_ENV=development PROJECT_NAME='orca app' devenv shell -- node ./scripts/start.js")
    expect(
      applyShellCommandWrapper('devenv shell --', 'NODE_ENV=development node ./scripts/start.js')
    ).toBe('NODE_ENV=development devenv shell -- node ./scripts/start.js')
  })

  it('keeps expanded assignment values intact when a wrapper runs the command', () => {
    const wrapped = applyShellCommandWrapper(
      'env $CMD',
      `NAME=$VALUE sh -c 'printf "<%s>\\n" "$NAME"'`
    )
    expect(wrapped).toBe(`NAME=$VALUE env sh -c 'printf "<%s>\\n" "$NAME"'`)

    if (process.platform === 'win32') {
      return
    }
    const result = spawnSync('/bin/sh', ['-c', `VALUE='two words'; ${wrapped}`], {
      encoding: 'utf8'
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('<two words>\n')

    const commandSubstitution = applyShellCommandWrapper(
      'env $CMD',
      `NAME=$(printf 'two words') sh -c 'printf "<%s>\\n" "$NAME"'`
    )
    expect(commandSubstitution).toBe(
      `NAME=$(printf 'two words') env sh -c 'printf "<%s>\\n" "$NAME"'`
    )
    const substitutionResult = spawnSync('/bin/sh', ['-c', commandSubstitution], {
      encoding: 'utf8'
    })
    expect(substitutionResult.status).toBe(0)
    expect(substitutionResult.stdout).toBe('<two words>\n')

    const tildeAssignment = applyShellCommandWrapper(
      'env $CMD',
      `NAME=~/bin /bin/sh -c 'printf "<%s>\\n" "$NAME"'`
    )
    expect(tildeAssignment).toBe(`NAME=~/bin env /bin/sh -c 'printf "<%s>\\n" "$NAME"'`)
    const tildeResult = spawnSync('/bin/sh', ['-c', `HOME='two words'; ${tildeAssignment}`], {
      encoding: 'utf8'
    })
    expect(tildeResult.status).toBe(0)
    expect(tildeResult.stdout).toBe('<two words/bin>\n')
  })

  it.each([
    ['env $CMD && env $CMD', '<ok><ok>'],
    ['true; $CMD', '<ok>'],
    ['true 2>&1 | (env $CMD)', '<ok>'],
    ['if true; then $CMD; fi', '<ok>'],
    ["printf '%s' 'a && b' && env $CMD", 'a && b<ok>'],
    ['true && env', '<ok>']
  ])('gives every wrapped command the leading assignments: %s', (wrapper, output) => {
    const wrapped = applyShellCommandWrapper(wrapper, `NAME=ok sh -c 'printf "<%s>" "$NAME"'`)
    if (process.platform === 'win32') {
      expect(wrapped).toContain('NAME=ok')
      return
    }
    const result = spawnSync('/bin/sh', ['-c', wrapped], { encoding: 'utf8' })
    expect(result).toMatchObject({ status: 0, stdout: output })
  })

  it('prefers $COMMAND over $CMD so longer placeholder wins', () => {
    expect(applyShellCommandWrapper('env $COMMAND', 'echo hi')).toBe('env echo hi')
    expect(applyShellCommandWrapper('run $CMD', 'echo hi')).toBe('run echo hi')
  })

  it('substitutes {command} placeholder', () => {
    expect(applyShellCommandWrapper('nix-shell --run {command}', "echo 'a b'")).toBe(
      "nix-shell --run echo 'a b'"
    )
  })

  it('treats templates without a placeholder as a prefix', () => {
    expect(applyShellCommandWrapper('devenv shell --', 'claude')).toBe('devenv shell -- claude')
  })

  it('replaces every placeholder occurrence', () => {
    expect(applyShellCommandWrapper('echo $CMD && $CMD', 'true')).toBe('echo true && true')
  })

  it('replaces every supported placeholder variant in mixed templates', () => {
    expect(applyShellCommandWrapper('echo $CMD && {command}', 'true')).toBe('echo true && true')
    expect(applyShellCommandWrapper('log $COMMAND then $CMD then {command}', 'run')).toBe(
      'log run then run then run'
    )
  })

  it('does not replace placeholder text inside the inserted command', () => {
    expect(
      applyShellCommandWrapper('devenv shell -- $COMMAND and $CMD', "claude 'explain $CMD'")
    ).toBe("devenv shell -- claude 'explain $CMD' and claude 'explain $CMD'")
  })

  it('exposes placeholders longest-first for callers that mirror the order', () => {
    expect([...SHELL_COMMAND_WRAPPER_PLACEHOLDERS]).toEqual(['$COMMAND', '$CMD', '{command}'])
  })
})
