import { describe, expect, it } from 'vitest'
import { classifySkillInstallFailureCode } from './skill-install-failure'

describe('classifySkillInstallFailureCode', () => {
  it('classifies skill-bundle archive errors as non-retryable archive failures', () => {
    for (const code of [
      'skill-bundle-digest-mismatch',
      'skill-bundle-skill-digest-mismatch',
      'skill-bundle-manifest-invalid',
      'skill-bundle-manifest-envelope-invalid',
      'skill-bundle-plugin-manifest-invalid',
      'skill-bundle-manifest-path-order',
      'skill-bundle-identity-mismatch',
      'skill-bundle-extracted-identity-mismatch',
      'skill-bundle-file-envelope-mismatch',
      'skill-bundle-case-collision',
      'skill-bundle-path-collision',
      'skill-bundle-skill-collision',
      'skill-bundle-content-limit',
      'skill-bundle-empty',
      'skill-bundle-cloud-manifest-required'
    ]) {
      expect(classifySkillInstallFailureCode(code)).toEqual({
        category: 'archive',
        code,
        retryable: false
      })
    }
  })

  it('keeps bundle-scoped compatibility, admission, conflict, and cancellation categories', () => {
    expect(classifySkillInstallFailureCode('skill-bundle-remote-update-required')).toEqual({
      category: 'compatibility',
      code: 'skill-bundle-remote-update-required',
      retryable: false
    })
    expect(classifySkillInstallFailureCode('skill-bundle-staged-upload-unsupported')).toEqual({
      category: 'compatibility',
      code: 'skill-bundle-staged-upload-unsupported',
      retryable: false
    })
    expect(classifySkillInstallFailureCode('skill-bundle-remote-download-unavailable')).toEqual({
      category: 'compatibility',
      code: 'skill-bundle-remote-download-unavailable',
      retryable: false
    })
    expect(classifySkillInstallFailureCode('skill-bundle-remote-ingress-invalid')).toEqual({
      category: 'admission',
      code: 'skill-bundle-remote-ingress-invalid',
      retryable: false
    })
    expect(classifySkillInstallFailureCode('skill-bundle-selection-invalid')).toEqual({
      category: 'admission',
      code: 'skill-bundle-selection-invalid',
      retryable: false
    })
    expect(classifySkillInstallFailureCode('skill-bundle-selection-duplicate')).toEqual({
      category: 'admission',
      code: 'skill-bundle-selection-duplicate',
      retryable: false
    })
    expect(classifySkillInstallFailureCode('skill-bundle-conflict-decision-duplicate')).toEqual({
      category: 'conflict',
      code: 'skill-bundle-conflict-decision-duplicate',
      retryable: false
    })
    expect(classifySkillInstallFailureCode('skill-bundle-install-cancelled')).toEqual({
      category: 'cancelled',
      code: 'skill-bundle-install-cancelled',
      retryable: true
    })
  })

  it('returns null for non-skill error messages', () => {
    expect(classifySkillInstallFailureCode('runtime_error')).toBeNull()
    expect(classifySkillInstallFailureCode('unexpected failure')).toBeNull()
  })
})
