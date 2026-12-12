/**
 * The lowercase letter a key press means across keyboard layouts. A Latin-script letter (QWERTY, AZERTY, Dvorak,
 * Colemak, and accented letters like ü or ą) is taken as typed, so a remapped layout keeps its labels and ü never
 * aliases a plain letter. Only a letter from another script (Cyrillic, Greek…) falls back to the physical key so
 * letter shortcuts still work there. Dead keys and other non-letters return "".
 */
export function layoutLetterFromKeyEvent(event: { code?: string; key: string }): string {
  const typed = event.key
  if ([...typed].length !== 1 || !/\p{L}/u.test(typed)) {
    return ''
  }
  if (/\p{Script=Latin}/u.test(typed)) {
    return typed.toLowerCase()
  }
  const code = event.code ?? ''
  return code.startsWith('Key') && code.length === 4 ? code.slice(3).toLowerCase() : ''
}
