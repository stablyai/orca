// Which card of a Google setup waits on the owner: the host writes that one into a new chat, and the
// phone, which draws a setup as one card, shows it.
import type { GoogleSetupCardRef } from './google-setup-card'
import {
  GOOGLE_SETUP_STEPS,
  googleSetupAwaitsPath,
  googleSetupStepIsPersonsTurn,
  type GoogleSetupRun
} from './google-setup-run'

export function googleSetupAnswered(
  run: GoogleSetupRun | null,
  card: 'path' | 'services' | 'account'
): boolean {
  return run?.answers[card] !== undefined
}

/** The card that holds what the owner must press now, or null while the setup isn't waiting on them. */
export function googleSetupWaitingCard(run: GoogleSetupRun): GoogleSetupCardRef | null {
  if (run.state !== 'running') {
    return null
  }
  const ref = { botId: run.botId, runId: run.id }
  const client = run.steps.client?.status
  const clientDone = client === 'done' || client === 'skipped'
  // A missed key's Make a new key and Import a key file are on the progress card, never a step card,
  // even while the key step is the person's own.
  if (run.keyMissed && !clientDone) {
    return { ...ref, card: 'progress' }
  }
  const handed = GOOGLE_SETUP_STEPS.find(
    (step) => googleSetupStepIsPersonsTurn(run, step) && step !== 'connect'
  )
  if (
    (!handed || handed === 'account') &&
    !clientDone &&
    !googleSetupAwaitsPath(run) &&
    !run.account &&
    !googleSetupAnswered(run, 'account') &&
    (run.accounts?.length ?? 0) > 1
  ) {
    return { ...ref, card: 'account' }
  }
  if (handed) {
    return { ...ref, card: 'step', step: handed }
  }
  if (clientDone) {
    return { ...ref, card: 'connect' }
  }
  if (googleSetupAwaitsPath(run)) {
    return { ...ref, card: 'path' }
  }
  return !googleSetupAnswered(run, 'services') && run.cardCopies?.services !== undefined
    ? { ...ref, card: 'services' }
    : null
}
