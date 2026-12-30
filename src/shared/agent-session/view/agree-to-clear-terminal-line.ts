import {
  readUnsentTerminalInput,
  type TerminalInputRead,
  type UnsentTerminalInput,
  type UnsentTerminalLoss
} from './unsent-terminal-input'

/** Settles what a send would clear from an agent's input line: asks before a picture or paste goes,
 *  about exactly what the host reads, and again when anyone typed since. Null keeps the line;
 *  `typed` is the host's count of typing the answer holds for. */
export async function agreeToClearTerminalLine<Read extends TerminalInputRead>(
  read: () => Promise<Read | null | undefined>,
  ask: (loss: UnsentTerminalLoss) => Promise<boolean>,
  parse: (read: Read | null | undefined) => UnsentTerminalInput | null = readUnsentTerminalInput
): Promise<{ words: string; typed: number | undefined } | 'unreadable' | null> {
  let before = await read()
  for (;;) {
    const input = parse(before)
    if (!input) {
      return 'unreadable'
    }
    if (!input.loss) {
      return { words: input.words, typed: before?.composer?.typed }
    }
    if (!(await ask(input.loss))) {
      return null
    }
    const after = await read()
    if (parse(after)?.draft === input.draft && after?.composer?.typed === before?.composer?.typed) {
      return { words: input.words, typed: after?.composer?.typed }
    }
    before = after
  }
}
