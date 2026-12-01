import { expect, it } from 'vitest'
import { parsePtyProgramLaunch } from './pty-program-launch'

it('accepts an empty prequoted command line for an argument-free Windows program', () => {
  const program = { file: 'C:\\tools\\omp.exe', args: '' }
  expect(parsePtyProgramLaunch(program)).toEqual(program)
  expect(parsePtyProgramLaunch({ file: '', args: '' })).toBeNull()
})
