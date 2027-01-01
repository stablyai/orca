// The people a bot is shared with, one row each, as its owner's lists draw them on the computer and the phone.
import { botAccountDisplayName } from '../chats/bot-home-of'
import { isBotLevelsReleased } from './bot-levels-release'
import { botShareOwnLevel, isTeamShareId, type BotShareLevel } from './bot-share-role'
import { botShareUnemailed, type BotShare } from './bot-team-shares'

/** An Orca account's answer to the share: not yet, Accept, or Decline. */
type TeamShareAnswer = 'pending' | 'accepted' | 'declined'

export type TeamSharePerson = {
  /** What they may do; unset reads as a Member's. */
  level?: BotShareLevel
  /** They have it through the team alone, so there is nothing of theirs to remove. */
  fromTeam?: true
} & (
  | {
      kind: 'account'
      key: string
      name: string
      email: string
      /** Their answer to the share; unset reads as accepted. */
      answer?: TeamShareAnswer
      /** Its invite email never went out, so Resend still sends it. */
      emailed?: false
    }
  | {
      kind: 'invite'
      key: string
      email: string
      /** The invite email went out; else only Resend sends it. */
      emailed: boolean
    }
)

/** Asked and not in yet, or declined: nothing to take back, so removing them needs no confirm. */
export function teamSharePersonWaiting(person: TeamSharePerson): boolean {
  return person.kind === 'invite' || (person.answer ?? 'accepted') !== 'accepted'
}

/** The bot's share list as rows, keyed by shareId: an account with its answer, an invite for an email. */
export function teamSharePeople(shares: readonly BotShare[] | undefined): TeamSharePerson[] {
  return (shares ?? []).map((share): TeamSharePerson => {
    // Off, somebody from the team shows as before levels, whatever was saved while it was on.
    const own =
      isBotLevelsReleased() || !isTeamShareId(share.shareId) ? botShareOwnLevel(share) : undefined
    const level = own ? { level: own } : { level: 'member' as const, fromTeam: true as const }
    return share.kind === 'account'
      ? {
          ...level,
          kind: 'account',
          key: share.shareId,
          name: botAccountDisplayName(share) ?? share.email,
          email: share.email,
          answer:
            share.declinedAt !== undefined
              ? 'declined'
              : share.acceptedAt !== undefined
                ? 'accepted'
                : 'pending',
          ...(botShareUnemailed(share) ? { emailed: false } : {})
        }
      : {
          ...level,
          kind: 'invite',
          key: share.shareId,
          email: share.email,
          emailed: share.emailedAt !== undefined
        }
  })
}
