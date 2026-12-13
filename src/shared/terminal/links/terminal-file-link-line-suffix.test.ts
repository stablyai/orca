import { describe, expect, it } from 'vitest'
import { readingsAt } from './terminal-file-link-readings.test-support'

describe('terminal file-link line suffix', () => {
  it.each([
    ['ERROR: (semicolon) myFile.ts[1, 14]: Missing semicolon', 20, 'myFile.ts', 1, 14],
    ['ERROR: (no-any) src/a.ts[12, 5]: Type any', 17, 'src/a.ts', 12, 5],
    ['ERROR: (no-any) C:\\src\\a.ts[3, 7]: Type any', 20, 'C:\\src\\a.ts', 3, 7]
  ])(
    'reads the location TSLint verbose prints after %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['src/main.f90:4.12:', 5, 'src/main.f90', 4, 13],
    ['/home/u/app/Main.F90:4.12-15:', 12, '/home/u/app/Main.F90', 4, 13],
    ['./src/legacy.f:3.4-9:', 3, './src/legacy.f', 3, 5],
    ['foo.f90:4.12:', 2, 'foo.f90', 4, 13],
    ['main.F90:4.12-15:', 2, 'main.F90', 4, 13]
  ])(
    'reads the column gfortran before 5.0 prints after the line in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )

  it.each([
    ['see a.ts[12, 5] here', 5, 'a.ts', null, null],
    ['config.yaml[3]: invalid', 5, 'config.yaml', null, null],
    ['a.ts[12]: msg', 2, 'a.ts', null, null],
    ['see src/a.ts:12.5: switch statement', 5, 'src/a.ts', 12, null]
  ])(
    'leaves a prose bracket or a non-Fortran decimal unread in %s',
    (lineText, hoverColumn, pathText, line, column) => {
      expect(readingsAt(lineText, hoverColumn)).toContainEqual({ pathText, line, column })
    }
  )
})
