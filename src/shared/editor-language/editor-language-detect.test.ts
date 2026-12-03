import { describe, expect, it } from 'vitest'
import { detectLanguage } from './editor-language-detect'

describe('.smk extension', () => {
  it('colours a Snakemake workflow as Python', () => {
    expect(detectLanguage('workflows/align.smk')).toBe('python')
  })

  it('matches the lowercased extension on case-insensitive filesystems', () => {
    expect(detectLanguage('workflows/Align.SMK')).toBe('python')
  })
})

describe('Snakefile', () => {
  it('colours the conventional extensionless workflow file as Python', () => {
    expect(detectLanguage('Snakefile')).toBe('python')
  })

  it('finds a nested Snakefile', () => {
    expect(detectLanguage('pipelines/rna/seq/Snakefile')).toBe('python')
  })

  it('matches a lowercased name on case-insensitive filesystems', () => {
    expect(detectLanguage('pipelines/snakefile')).toBe('python')
  })
})

describe('unrelated files', () => {
  it('leaves an unknown extension as plaintext', () => {
    expect(detectLanguage('notes.smkfoo')).toBe('plaintext')
  })

  it('still colours plain Python as Python', () => {
    expect(detectLanguage('scripts/align.py')).toBe('python')
  })
})
