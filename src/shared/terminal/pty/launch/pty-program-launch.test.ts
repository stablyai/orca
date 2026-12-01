import { expect, it } from 'vitest'
import { admitPtyProgram, parsePtyProgramLaunch } from './pty-program-launch'

it('accepts an empty prequoted command line for an argument-free Windows program', () => {
  const program = { file: 'C:\\tools\\omp.exe', args: '' }
  expect(parsePtyProgramLaunch(program)).toEqual(program)
  expect(parsePtyProgramLaunch({ file: '', args: '' })).toBeNull()
})

it.skipIf(process.platform === 'win32')(
  'admits only exact programs and never one mixed with shell inputs',
  () => {
    const exact = {
      file: '/opt/orca/bin/orca-provider-exec',
      args: ['--exec-exact', '--', '/usr/local/bin/codex', 'login']
    }
    expect(admitPtyProgram({})).toBeNull()
    expect(admitPtyProgram({ program: exact })).toEqual(exact)
    for (const request of [
      { program: null },
      { program: { file: '/bin/sh', args: ['-c', 'echo hi'] } },
      { program: { ...exact, args: ['--exec-exact', '--', 'codex'] } },
      { program: exact, command: 'echo hi' },
      { program: exact, historySeed: 'seed' }
    ]) {
      expect(() => admitPtyProgram(request)).toThrow('Invalid program spawn')
    }
  }
)
