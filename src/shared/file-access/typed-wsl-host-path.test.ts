import { expect, it } from 'vitest'
import { readTypedWslHostPath } from './typed-wsl-host-path'
import { wslDistroWindowsPathAccess } from './windows-path-access'

const read = (typed: string) => readTypedWslHostPath(typed, wslDistroWindowsPathAccess('Ubuntu'))

// A Windows spelling saved for a Linux host fails every worktree create, or creates it inside the project.
it.each([
  ['\\\\wsl.localhost\\Ubuntu\\home\\d\\wt', '/home/d/wt'],
  ['\\\\wsl$\\ubuntu\\home\\d\\wt', '/home/d/wt'],
  ['"\\\\wsl.localhost\\Ubuntu\\home\\d\\my wt"', '/home/d/my wt'],
  ['\\\\wsl$\\Ubuntu\\mnt\\c\\wt', '/mnt/c/wt'],
  [' \\\\wsl.localhost\\Ubuntu\\home\\d ', '/home/d'],
  ['"//wsl.localhost/Ubuntu/home/d"', '/home/d'],
  [' //wsl.localhost/Ubuntu/home/d ', '/home/d'],
  ['"//wsl$/Ubuntu/home/d"', '/home/d'],
  [' wt', ' wt'],
  ['/mnt/c/wt', '/mnt/c/wt'],
  ['~/wt', '~/wt'],
  ['C:', 'C:'],
  ['"/home/d/wt"', '"/home/d/wt"'],
  ['/home/d/a\\b', '/home/d/a\\b'],
  ['.orca/worktrees', '.orca/worktrees'],
  ['"quoted"', '"quoted"'],
  ['', '']
])('reads %s for a WSL host as %s', (typed, path) => {
  expect(read(typed)).toEqual({ ok: true, path })
})

it.each([
  ['\\\\wsl.localhost\\Ubuntu-22.04\\home\\d', { kind: 'other-distro', distro: 'Ubuntu-22.04' }],
  ['"//wsl.localhost/Ubuntu-22.04/home/d"', { kind: 'other-distro', distro: 'Ubuntu-22.04' }],
  ['"C:\\wt"', { kind: 'windows-drive' }],
  ['\\\\nas\\share', { kind: 'not-wsl' }],
  ['\\\\wsl.localhost\\Ubuntu\\home\\..\\d', { kind: 'not-wsl' }]
])('refuses %s', (typed, rejection) => {
  expect(read(typed)).toEqual({ ok: false, rejection })
})
