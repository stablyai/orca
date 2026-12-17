import { describe, expect, it } from 'vitest'
import { getDiskBaselineSignature } from './disk-baseline-signature'
import {
  compareDiskWritePrecondition,
  diskConflictFromReadFailure,
  FILE_WRITE_DISK_PRECONDITION_RUNTIME_CAPABILITY,
  FILE_WRITE_IDENTICAL_RUNTIME_CAPABILITY,
  FILE_WRITE_RAW_SIGNATURE_RUNTIME_CAPABILITY,
  hostEnforcesPrecondition,
  preconditionProofUnavailable
} from './file-write-disk-precondition'

describe('disk write precondition', () => {
  it('requires the raw-signature capability to enforce a digest-backed precondition', () => {
    const precondition = { expectedSignature: 'sig', expectedRawSignature: 'raw-1' }
    const legacyCaps = [
      FILE_WRITE_DISK_PRECONDITION_RUNTIME_CAPABILITY,
      FILE_WRITE_IDENTICAL_RUNTIME_CAPABILITY
    ]
    expect(hostEnforcesPrecondition(legacyCaps, precondition)).toBe(false)
    expect(preconditionProofUnavailable(legacyCaps, precondition)).toBe(true)
    const proofCaps = [...legacyCaps, FILE_WRITE_RAW_SIGNATURE_RUNTIME_CAPABILITY]
    expect(hostEnforcesPrecondition(proofCaps, precondition)).toBe(true)
    expect(preconditionProofUnavailable(proofCaps, precondition)).toBe(false)
    // Without a digest, capability handling is unchanged.
    expect(hostEnforcesPrecondition(legacyCaps, { expectedSignature: 'sig' })).toBe(true)
    expect(preconditionProofUnavailable(legacyCaps, { expectedSignature: 'sig' })).toBe(false)
  })

  it('compares decoded disk text against the baseline signature', () => {
    const precondition = { expectedSignature: getDiskBaselineSignature('base') }
    expect(compareDiskWritePrecondition(precondition, 'base', 'mine')).toBeNull()
    expect(compareDiskWritePrecondition(precondition, 'newer', 'mine')).toBe('changed')
    expect(compareDiskWritePrecondition(precondition, undefined, 'mine')).toBe('changed')
    expect(compareDiskWritePrecondition(precondition, null, 'mine')).toBe('missing')
    expect(
      compareDiskWritePrecondition({ ...precondition, allowMissing: true }, null, 'mine')
    ).toBeNull()
  })

  it('accepts a changed disk that already holds exactly the text being saved', () => {
    const precondition = { expectedSignature: getDiskBaselineSignature('base') }
    expect(compareDiskWritePrecondition(precondition, 'mine', 'mine')).toBe('identical')
    expect(compareDiskWritePrecondition(precondition, 'base', 'base')).toBe('identical')
    expect(compareDiskWritePrecondition(precondition, 'mine\r\n', 'mine\n')).toBe('changed')
    expect(compareDiskWritePrecondition(precondition, undefined, 'mine')).toBe('changed')
    // A replacement character may stand for bytes the decode dropped, so it proves nothing.
    expect(compareDiskWritePrecondition(precondition, 'a�', 'a�')).toBe('changed')
  })

  it('refuses ambiguous automatic baseline matches but preserves explicit saves', () => {
    const decoded = Buffer.from([0x61, 0xfe]).toString('utf8')
    const current = Buffer.from([0x61, 0xff]).toString('utf8')
    const precondition = { expectedSignature: getDiskBaselineSignature(decoded) }
    expect(
      compareDiskWritePrecondition({ ...precondition, requireLosslessUtf8: true }, current, decoded)
    ).toBe('not-utf8')
    expect(compareDiskWritePrecondition(precondition, current, decoded)).toBeNull()
  })

  it('requires explicit conversion consent when a matched baseline was decoded from legacy bytes', () => {
    const decoded = '// 测试中文\n'
    const precondition = { expectedSignature: getDiskBaselineSignature(decoded) }
    expect(
      compareDiskWritePrecondition(
        { ...precondition, requireLosslessUtf8: true },
        decoded,
        '// 编辑\n',
        true
      )
    ).toBe('not-utf8')
    expect(compareDiskWritePrecondition(precondition, decoded, '// 编辑\n', true)).toBe('not-utf8')
    expect(
      compareDiskWritePrecondition(
        { ...precondition, allowLegacyConversion: true },
        decoded,
        '// 编辑\n',
        true
      )
    ).toBeNull()
    expect(
      compareDiskWritePrecondition(
        { ...precondition, requireLosslessUtf8: true },
        decoded,
        decoded,
        true
      )
    ).toBe('identical')
    expect(
      compareDiskWritePrecondition(
        { ...precondition, allowLegacyConversion: true },
        decoded,
        decoded,
        true
      )
    ).toBeNull()
    expect(compareDiskWritePrecondition(precondition, 'newer', '// 编辑\n', true)).toBe('changed')
  })

  it('never lets equal legacy text authorize a conversion over a different baseline', () => {
    const decoded = '// legacy\n'
    const precondition = { expectedSignature: getDiskBaselineSignature('older text') }
    expect(
      compareDiskWritePrecondition(
        { ...precondition, allowLegacyConversion: true },
        decoded,
        decoded,
        true
      )
    ).toBe('changed')
  })

  it.each([
    [
      'an ENOENT code with plain wording',
      Object.assign(new Error('File not found'), { code: 'ENOENT' })
    ],
    ['an SFTP-style message', new Error('No such file or directory')]
  ])('treats %s from an older host as a missing file', (_label, error) => {
    const precondition = { expectedSignature: getDiskBaselineSignature('base') }
    expect(diskConflictFromReadFailure(precondition, error)).toBe('missing')
  })

  it.each([
    "EACCES: permission denied, open '/repo/ENOENT.md'",
    "EACCES: permission denied, open '/repo/ENOENT/notes.md'",
    "EACCES: permission denied, open '/repo/No such file or directory/notes.md'",
    "EACCES: permission denied, open '/repo/Error: ENOENT: no such file or directory.txt'",
    "Error invoking remote method 'fs:readFile': Error: EACCES: permission denied, open '/repo/Error: ENOENT: no such file or directory.txt'"
  ])('never reads a path that merely names ENOENT as a missing file: %s', (message) => {
    const precondition = {
      expectedSignature: getDiskBaselineSignature('base'),
      allowMissing: true
    }
    expect(() => diskConflictFromReadFailure(precondition, new Error(message))).toThrow('EACCES')
  })

  it('trusts a conflicting errno code over not-found wording', () => {
    const error = Object.assign(new Error('ENOENT: no such file or directory'), { code: 'EACCES' })
    expect(() =>
      diskConflictFromReadFailure({ expectedSignature: getDiskBaselineSignature('base') }, error)
    ).toThrow('ENOENT')
  })
})
