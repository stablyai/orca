import { describe, expect, it } from 'vitest'
import {
  WorktreeArchiveHookFailedError,
  formatArchiveHookFailure,
  isArchiveHookRefusal,
  leadsWithArchiveHookRefusal
} from './archive-hook-removal-gate'
import { UNFINISHED_WORKTREE_REMOVAL_ERROR, WORKTREE_TEARDOWN_FORCE_HINT } from './removal'
import {
  echoesOwnRefusal,
  fromWorktreeRemovalIpcReply,
  hasNestedPreservedBranchesSuffix,
  isNestedPreservedBranchesTail,
  parseWorktreeSessionTeardownRefusalData,
  readWorktreeSessionTeardownRefusal,
  toWorktreeRemovalIpcReply,
  WorktreeSessionTeardownRefusal
} from './session-teardown-refusal'

const ID = 'repo-1::/work/feature'
const DATA = {
  kind: 'worktree-session-teardown-refusal',
  worktreeId: ID,
  observation: 'unconfirmed',
  phase: 'before-checkout-file-deletion'
} as const
const REFUSAL_TEXT = `Refusing to remove worktree with running agent sessions: ${ID} — could not confirm these closed: 1 agent session (codex). ${WORKTREE_TEARDOWN_FORCE_HINT}`
const LEAD = ' Branches kept after nested deletions: '

function runtimeFailure(response: unknown): Error {
  return Object.assign(new Error('relayed'), { response })
}

describe('session refusal data decoder', () => {
  it.each([
    [
      'success envelope with data',
      runtimeFailure({ ok: true, result: {}, error: { code: 'runtime_error', data: DATA } })
    ],
    [
      'archive code with valid data',
      runtimeFailure({ ok: false, error: { code: 'worktree_archive_hook_failed', data: DATA } })
    ],
    [
      'extra key',
      runtimeFailure({ ok: false, error: { code: 'runtime_error', data: { ...DATA, extra: 1 } } })
    ],
    [
      'empty id',
      runtimeFailure({
        ok: false,
        error: { code: 'runtime_error', data: { ...DATA, worktreeId: '' } }
      })
    ],
    [
      'wrong phase',
      runtimeFailure({
        ok: false,
        error: { code: 'runtime_error', data: { ...DATA, phase: 'after' } }
      })
    ],
    [
      'unknown observation',
      runtimeFailure({
        ok: false,
        error: { code: 'runtime_error', data: { ...DATA, observation: 'unknown' } }
      })
    ],
    [
      'non-object data',
      runtimeFailure({ ok: false, error: { code: 'runtime_error', data: 'refusal' } })
    ],
    ['message text only', new Error(REFUSAL_TEXT)],
    [
      'cause only',
      new Error(REFUSAL_TEXT, { cause: new WorktreeSessionTeardownRefusal(REFUSAL_TEXT, DATA) })
    ]
  ])('reads no provenance from %s', (_name, error) => {
    expect(readWorktreeSessionTeardownRefusal(error, ID)).toBeNull()
  })

  it('reads a failed runtime_error envelope and the revived class', () => {
    expect(
      readWorktreeSessionTeardownRefusal(
        runtimeFailure({
          ok: false,
          error: { code: 'runtime_error', message: REFUSAL_TEXT, data: DATA }
        }),
        ID
      )
    ).toEqual(DATA)
    expect(
      readWorktreeSessionTeardownRefusal(new WorktreeSessionTeardownRefusal(REFUSAL_TEXT, DATA), ID)
    ).toEqual(DATA)
    expect(parseWorktreeSessionTeardownRefusalData({ ...DATA, observation: 'live' })).toEqual({
      ...DATA,
      observation: 'live'
    })
  })

  it.each([
    [
      'Windows drive case and separators',
      'repo-1::C:\\Work\\Feature',
      'repo-1::c:/Work/Feature',
      true
    ],
    [
      'WSL host spellings',
      'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\u\\wt',
      'repo-1::\\\\wsl$\\Ubuntu\\home\\u\\wt',
      true
    ],
    [
      'a WSL tail differing in case',
      'repo-1::\\\\wsl$\\Ubuntu\\home\\u\\wt',
      'repo-1::\\\\wsl$\\Ubuntu\\home\\u\\WT',
      false
    ],
    ['a nested child for its parent', 'repo-1::/work/feature/child', 'repo-1::/work/feature', false]
  ])('matches ids across %s: %s', (_name, refusedId, requestedId, matches) => {
    const refusal = new WorktreeSessionTeardownRefusal(REFUSAL_TEXT, {
      worktreeId: refusedId,
      observation: 'unconfirmed'
    })
    expect(readWorktreeSessionTeardownRefusal(refusal, requestedId) !== null).toBe(matches)
  })
})

describe('IPC tagged reply', () => {
  it('revives a valid tag as the typed refusal and passes other replies through', async () => {
    const reply = await toWorktreeRemovalIpcReply(
      Promise.reject(new WorktreeSessionTeardownRefusal(REFUSAL_TEXT, DATA))
    )
    expect(reply).toEqual({ worktreeSessionTeardownRefusal: { message: REFUSAL_TEXT, data: DATA } })
    let revived: unknown
    try {
      fromWorktreeRemovalIpcReply(reply)
    } catch (error) {
      revived = error
    }
    if (!(revived instanceof WorktreeSessionTeardownRefusal)) {
      throw new Error('expected the tagged reply to revive the typed refusal')
    }
    expect(revived.message).toBe(REFUSAL_TEXT)
    expect(readWorktreeSessionTeardownRefusal(revived, ID)).toEqual(DATA)
    expect(fromWorktreeRemovalIpcReply({ removing: true })).toEqual({ removing: true })
  })

  it('rethrows a non-refusal as the same object and refuses a malformed tag', async () => {
    const plain = new Error(REFUSAL_TEXT)
    await expect(toWorktreeRemovalIpcReply(Promise.reject(plain))).rejects.toBe(plain)
    for (const tag of [
      { message: REFUSAL_TEXT },
      { message: REFUSAL_TEXT, data: { ...DATA, x: 1 } },
      null
    ]) {
      let thrown: unknown
      try {
        fromWorktreeRemovalIpcReply({ worktreeSessionTeardownRefusal: tag })
      } catch (error) {
        thrown = error
      }
      expect(thrown).not.toBeInstanceOf(WorktreeSessionTeardownRefusal)
      expect(thrown).toBeInstanceOf(Error)
      // Existing neutral unfinished-delete copy without typed data: no session waiver and no new English text.
      expect(thrown).toHaveProperty('message', UNFINISHED_WORKTREE_REMOVAL_ERROR)
      expect(readWorktreeSessionTeardownRefusal(thrown, ID)).toBeNull()
    }
  })
})

describe('nested preserved-branch suffix grammar', () => {
  it.each([
    ['one branch', 'feat-a.', true],
    ['several branches', 'feat-a, team/feat-b, fix_c.', true],
    ['a Unicode branch with a no-break space', 'feat\u00a0a, feat-b.', true],
    ['an empty list', '.', false],
    ['an empty name in the list', 'feat-a, .', false],
    ['no final period', 'feat-a, feat-b', false],
    ['extra prose after the period', 'feat-a. More text.', false],
    ['a name with a space', 'feat a.', false],
    ['a name Git refuses', 'feat..a.', false],
    ['a lock-suffixed name', 'feat.lock.', false]
  ])('tail with %s', (_name, tail, valid) => {
    expect(isNestedPreservedBranchesTail(tail)).toBe(valid)
  })

  it('finds only a suffix that ends the message', () => {
    const archive = formatArchiveHookFailure({
      worktreePath: '/work/feature',
      outcome: 'exited',
      exitCode: 1,
      output: `hook said${LEAD}bogus text`
    })
    expect(hasNestedPreservedBranchesSuffix(`${archive}${LEAD}feat-a, feat\u00a0b.`)).toBe(true)
    expect(hasNestedPreservedBranchesSuffix(archive)).toBe(false)
    expect(hasNestedPreservedBranchesSuffix(`${archive}${LEAD}.`)).toBe(false)
    expect(hasNestedPreservedBranchesSuffix(`${archive}${LEAD}feat-a`)).toBe(false)
  })
})

describe('own refusal echo', () => {
  const idWithLead = `repo-1::/work/x${LEAD}y`
  const refusalForLeadId = `Refusing to remove worktree with running agent sessions: ${idWithLead} — could not confirm these closed: 1 agent session (codex). ${WORKTREE_TEARDOWN_FORCE_HINT}`
  const wrapperShapedOwn = REFUSAL_TEXT.replace(
    '/work/feature',
    "/work/Error invoking remote method 'x': Error: y/feature"
  )
  it.each([
    ['an exact echo', REFUSAL_TEXT, REFUSAL_TEXT, true],
    ['a one-branch echo', `${REFUSAL_TEXT}${LEAD}feat-a.`, REFUSAL_TEXT, true],
    ['a several-branch echo', `${REFUSAL_TEXT}${LEAD}feat-a, feat-b.`, REFUSAL_TEXT, true],
    ['a Unicode-branch echo', `${REFUSAL_TEXT}${LEAD}feat\u00a0a.`, REFUSAL_TEXT, true],
    ['raw vs raw wrapper-shaped path', wrapperShapedOwn, wrapperShapedOwn, true],
    ['a different listing', REFUSAL_TEXT, 'Failed to delete worktree at /work/feature.', false],
    ['an empty listing', REFUSAL_TEXT, '', false],
    ['a truncation of the own text', REFUSAL_TEXT, REFUSAL_TEXT.slice(0, -10), false],
    ['an empty branch list', `${REFUSAL_TEXT}${LEAD}`, REFUSAL_TEXT, false],
    ['a list with no final period', `${REFUSAL_TEXT}${LEAD}feat-a`, REFUSAL_TEXT, false],
    [
      'extra prose after the period',
      `${REFUSAL_TEXT}${LEAD}feat-a. Then more.`,
      REFUSAL_TEXT,
      false
    ],
    ['a lead that differs', `${REFUSAL_TEXT} Branches kept: feat-a.`, REFUSAL_TEXT, false],
    [
      'a listing not ending with the force hint',
      `${REFUSAL_TEXT.slice(0, -WORKTREE_TEARDOWN_FORCE_HINT.length)}${LEAD}feat-a.`,
      REFUSAL_TEXT.slice(0, -WORKTREE_TEARDOWN_FORCE_HINT.length),
      false
    ],
    [
      'a listing that ends inside an id holding the lead',
      refusalForLeadId,
      'Refusing to remove worktree with running agent sessions: repo-1::/work/x',
      false
    ],
    [
      'raw own vs an unwrap-stripped listing',
      wrapperShapedOwn,
      wrapperShapedOwn.replace("Error invoking remote method 'x': Error: ", ''),
      false
    ]
  ])('%s', (_name, own, listed, echoes) => {
    expect(echoesOwnRefusal(own, listed)).toBe(echoes)
  })
})

describe('archive decision', () => {
  const archiveError = new WorktreeArchiveHookFailedError({
    worktreePath: '/work/feature',
    outcome: 'unverifiable',
    output: 'request timed out'
  })
  const dirtyWithArchivePath =
    'Failed to delete worktree at /work/Archive hook failed for worktree: x. M  src/index.ts'
  it.each([
    ['the class', archiveError, archiveError.message, true],
    [
      'its own machine code',
      Object.assign(new Error('x'), { code: 'worktree_archive_hook_failed' }),
      'x',
      true
    ],
    [
      'the response code',
      runtimeFailure({ ok: false, error: { code: 'worktree_archive_hook_failed', message: 'x' } }),
      'x',
      true
    ],
    ['producer-leading text', new Error(archiveError.message), archiveError.message, true],
    [
      'the prefix inside a dirty Git failure',
      new Error(dirtyWithArchivePath),
      dirtyWithArchivePath,
      false
    ],
    [
      'another machine code with leading text',
      Object.assign(new Error(archiveError.message), { code: 'selector_not_found' }),
      archiveError.message,
      false
    ],
    [
      'another response code with leading text',
      runtimeFailure({
        ok: false,
        error: { code: 'selector_not_found', message: archiveError.message }
      }),
      archiveError.message,
      false
    ],
    [
      'the generic response code with leading text',
      runtimeFailure({
        ok: false,
        error: { code: 'runtime_error', message: archiveError.message }
      }),
      archiveError.message,
      true
    ]
  ])('%s', (_name, error, text, archive) => {
    expect(isArchiveHookRefusal(error, text)).toBe(archive)
  })

  it('leads only from the producer position', () => {
    expect(leadsWithArchiveHookRefusal(`  ${archiveError.message}`)).toBe(true)
    expect(leadsWithArchiveHookRefusal(dirtyWithArchivePath)).toBe(false)
  })
})
