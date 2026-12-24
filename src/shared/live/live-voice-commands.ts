import type { LiveVoiceCommand } from './live-session-protocol'

// Whole segments only: "stop the server" is a request for the agent, "Stop." is for Orca.
const COMMANDS: Record<LiveVoiceCommand, readonly string[]> = {
  stop: [
    'stop',
    'stop it',
    'stop now',
    'please stop',
    'cancel',
    'cancel that',
    'para',
    'para ya',
    'pará',
    'parate',
    'detente',
    'detenete',
    'alto',
    'basta',
    'cancela',
    'cancelá',
    'cancelar',
    // What Parakeet v3 and Whisper write for a lone Spanish "para" (measured 2026-12).
    'пара'
  ],
  discard: [
    'scratch that',
    'never mind',
    'nevermind',
    'forget it',
    'forget that',
    'borra eso',
    'borrá eso',
    'olvidalo',
    'olvídalo',
    'olvidate',
    'no importa',
    'dejalo',
    'déjalo'
  ]
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const BY_PHRASE = new Map<string, LiveVoiceCommand>(
  Object.entries(COMMANDS).flatMap(([command, phrases]) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Object.entries widens the record's own keys to string.
    phrases.map((phrase) => [normalize(phrase), command as LiveVoiceCommand] as const)
  )
)

export function liveVoiceCommand(segmentText: string): LiveVoiceCommand | null {
  return BY_PHRASE.get(normalize(segmentText)) ?? null
}

// A last word that asks for more: "rename the function and", "en la carpeta de".
const TRAILING_CONNECTORS = new Set(
  'and or but so because the a an to of in on for with that then if from into about y o pero porque que de del la el los las un una en con para por si entonces luego como al'.split(
    ' '
  )
)

/** The words so far end mid-sentence, so the speaker is likely thinking, not done. */
export function liveTurnLooksUnfinished(text: string): boolean {
  const trimmed = text.trim()
  if (/[,;:\u2026-]$/.test(trimmed) || trimmed.endsWith('...')) {
    return true
  }
  const lastWord = normalize(trimmed).split(' ').at(-1) ?? ''
  return TRAILING_CONNECTORS.has(lastWord)
}
