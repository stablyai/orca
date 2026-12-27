import type { DiscoveredSkill } from '../../../skills/discovery/skills'
import type { NativeChatSessionSkill } from '../commands/native-chat-slash-commands'
import type { NativeChatPickerItem } from './native-chat-picker-items'
import {
  isSafeDisplayText,
  stripUnsafeDisplayCharacters,
  toSafeDisplayLine
} from '../../../text/display-text-safety'
import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'
import { boundPickerText, PICKER_DISPLAY_NAME_MAX_CHARS } from './bound-picker-text'

export function locatedPickerSkill(
  skill: NativeChatSessionSkill,
  path: string,
  scanned: DiscoveredSkill | undefined,
  skillSigil: '/' | '$',
  duplicate: boolean
): Extract<NativeChatPickerItem, { kind: 'skill' }> {
  const description = skill.description ?? scanned?.description
  return {
    kind: 'skill',
    id: `skill:${path}`,
    name: skill.name,
    token: `${skillSigil}${skill.name}`,
    ...displayNameCopy(skill.displayName, skill.name),
    description: description
      ? sliceAtCodeUnitLimit(stripUnsafeDisplayCharacters(description), 240)
      : null,
    ...argumentHintCopy(skill),
    sources: scanned ? [{ sourceKind: scanned.sourceKind, skillFilePath: path }] : [],
    path,
    ...(duplicate
      ? { location: sliceAtCodeUnitLimit(stripUnsafeDisplayCharacters(path), 4096) }
      : {})
  }
}

type ReportedSkillCopy = Pick<
  NativeChatSessionSkill,
  'description' | 'displayName' | 'argumentHint' | 'unavailableReason'
>

/** A provider display name, bounded for the row; the token keeps inserting the technical name. */
export function displayNameCopy(
  displayName: string | undefined,
  name: string
): { displayName?: string } {
  const display = displayName
    ? boundPickerText(toSafeDisplayLine(displayName), PICKER_DISPLAY_NAME_MAX_CHARS)
    : undefined
  return display && display !== name ? { displayName: display } : {}
}

function argumentHintCopy(reported: ReportedSkillCopy | undefined): { argumentHint?: string } {
  const hint = reported?.argumentHint
    ? sliceAtCodeUnitLimit(stripUnsafeDisplayCharacters(reported.argumentHint), 80)
    : ''
  return hint ? { argumentHint: hint } : {}
}

export function withReportedSkillCopy(
  skill: Extract<NativeChatPickerItem, { kind: 'skill' }>,
  reported: ReportedSkillCopy | undefined
): Extract<NativeChatPickerItem, { kind: 'skill' }> {
  const description =
    skill.description ??
    (reported?.description
      ? sliceAtCodeUnitLimit(stripUnsafeDisplayCharacters(reported.description), 240)
      : null)
  const unavailableReason = reported?.unavailableReason
    ? sliceAtCodeUnitLimit(stripUnsafeDisplayCharacters(reported.unavailableReason), 240)
    : ''
  return {
    ...skill,
    ...(skill.displayName ? {} : displayNameCopy(reported?.displayName, skill.name)),
    ...(unavailableReason
      ? { description: unavailableReason, unavailableReason }
      : { description }),
    ...argumentHintCopy(reported)
  }
}

// Names are inserted PTY tokens, never visual prefixes. CSS truncates display; reject unsafe lengths without slicing tokens.
const MAX_TOKEN_SAFE_NAME_LENGTH = 200

export function getSafeSkillName(skill: DiscoveredSkill): string | null {
  if (isTokenSafe(skill.name)) {
    return skill.name
  }
  const directoryName = skillDirectoryName(skill)
  return isTokenSafe(directoryName) ? directoryName : null
}

export function skillDirectoryName(skill: Pick<DiscoveredSkill, 'directoryPath'>): string {
  return skill.directoryPath.split(/[\\/]/).findLast(Boolean) ?? ''
}

export function directorySkillId(skill: DiscoveredSkill): string {
  // Compact mobile replies can omit directoryPath but always carry the path to SKILL.md.
  return skillDirectoryName(skill) || skill.skillFilePath.split(/[\\/]/).at(-2) || skill.name
}

export const MCP_SKILL_NOTICES = {
  connecting: 'Connecting… its skills appear once it’s ready.',
  needsSignIn: 'Needs sign-in. Sign in from /mcp to use its skills.',
  signInNotShared: 'Chat can’t check this server for skills: Claude Code holds its sign-in.'
} as const

export function localizeSkillUnavailableReason(
  reason: string,
  t: (key: string, fallback: string) => string
): string {
  const n = MCP_SKILL_NOTICES
  return reason === n.connecting
    ? t(
        'components.native-chat.composer.mcpSkillConnecting',
        'Connecting… its skills appear once it’s ready.'
      )
    : reason === n.needsSignIn
      ? t(
          'components.native-chat.composer.mcpSkillNeedsSignIn',
          'Needs sign-in. Sign in from /mcp to use its skills.'
        )
      : reason === n.signInNotShared
        ? t(
            'components.native-chat.composer.mcpSkillSignInNotShared',
            'Chat can’t check this server for skills: Claude Code holds its sign-in.'
          )
        : reason
}

export function isTokenSafe(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= MAX_TOKEN_SAFE_NAME_LENGTH &&
    !/\s/u.test(value) &&
    isSafeDisplayText(value)
  )
}
