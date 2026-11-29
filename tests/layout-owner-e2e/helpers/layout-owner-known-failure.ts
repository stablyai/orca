import { test } from '@stablyai/playwright-test'
import { LAYOUT_OWNER_SWITCH_ON } from './layout-owner-build'

/** A switch-on failure the 2026-11-28 census recorded; the test turns red when the bug is fixed, so drop the mark then. */
export function knownSwitchOnFailure(censusRow: string): void {
  test.fail(LAYOUT_OWNER_SWITCH_ON, `known switch-on failure, census row ${censusRow}`)
}

/**
 * A census bug that shows on the new path as one assertion failing, possibly only on some runs.
 * `race`: the bug loses a race, so a pass is fine. Otherwise a pass fails the test, so a fix drops the mark.
 */
export type KnownSwitchOnSymptom = {
  row: string
  race: boolean
  /** Describes the bug's symptom when the page shows it now, else null; called only after the assertion failed. */
  observe: () => Promise<string | null>
}

/**
 * Runs one assertion. Switch-on, a failure that `observe` confirms as the row's symptom ends the test as skipped
 * with the row noted; every other failure, and every switch-off failure, still fails it.
 */
export async function expectUnlessKnownSwitchOnSymptom<T>(
  symptom: KnownSwitchOnSymptom,
  assertion: () => Promise<T>
): Promise<T> {
  if (!LAYOUT_OWNER_SWITCH_ON) {
    return assertion()
  }
  let result: T
  try {
    result = await assertion()
  } catch (error) {
    const seen = await symptom.observe().catch(() => null)
    if (seen === null) {
      throw error
    }
    test
      .info()
      .annotations.push({ type: 'known switch-on symptom', description: `${symptom.row}: ${seen}` })
    test.skip(true, `known switch-on symptom, census row ${symptom.row}: ${seen}`)
    throw error
  }
  if (!symptom.race) {
    throw new Error(`Census row ${symptom.row} no longer reproduces here: drop its mark`)
  }
  return result
}

// oxlint-disable-next-line no-control-regex -- stripping terminal escape sequences is intentional
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g

/** C5-L312: keys typed into a fresh terminal never reach its shell; the pane still ends at an empty prompt. */
export function lostTerminalKeys(
  readContent: () => Promise<string>,
  readTyped: () => string | undefined
): KnownSwitchOnSymptom {
  return {
    row: 'C5-L312',
    race: true,
    observe: async () => {
      const typed = readTyped()
      if (typed === undefined) {
        return null
      }
      const lines = (await readContent())
        .replace(ANSI, '')
        .split(/\r?\n/)
        .map((line) => line.trimEnd())
        .filter(Boolean)
      const last = lines.at(-1) ?? ''
      const atEmptyPrompt = /[#$%>]$/.test(last)
      return atEmptyPrompt && !lines.some((line) => line.includes(typed))
        ? `typed ${JSON.stringify(typed)} never reached the shell; the pane ends at ${JSON.stringify(last)}`
        : null
    }
  }
}
