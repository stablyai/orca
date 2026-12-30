// Adapted from smol-toml (BSD-3-Clause), Copyright (c) Squirrel Chat et al. See ./LICENSE.

function getLineColFromPtr(source: string, ptr: number): [number, number] {
  const lines = source.slice(0, ptr).split(/\r?\n/)
  const last = lines.at(-1) ?? ''
  return [lines.length, last.length + 1]
}

function makeCodeBlock(source: string, line: number, column: number): string {
  const lines = source.split(/\r?\n/)
  let codeblock = ''
  const numberLen = (Math.log10(line + 1) | 0) + 1
  for (let i = line - 1; i <= line + 1; i++) {
    const current = lines[i - 1]
    if (!current) {
      continue
    }
    codeblock += `${String(i).padEnd(numberLen, ' ')}:  ${current}\n`
    if (i === line) {
      codeblock += `${' '.repeat(numberLen + column + 2)}^\n`
    }
  }
  return codeblock
}

export class TomlError extends Error {
  readonly line: number
  readonly column: number
  readonly codeblock: string

  constructor(message: string, source: string, ptr: number) {
    const [line, column] = getLineColFromPtr(source, ptr)
    const codeblock = makeCodeBlock(source, line, column)
    super(`Invalid TOML document: ${message}\n\n${codeblock}`)
    this.line = line
    this.column = column
    this.codeblock = codeblock
  }
}

export function throwTomlError(message: string, source: string, ptr: number): never {
  throw new TomlError(message, source, ptr)
}
