export type ChoiceSection<T> = { heading?: string; choices: T[] }

/** Rows keep listing order; a lone group stays headingless, so only a real ambiguity is called out. */
export function choiceSections<T extends { group?: string }>(
  choices: readonly T[]
): ChoiceSection<T>[] {
  const byHeading = new Map<string | undefined, T[]>()
  for (const choice of choices) {
    const heading = choice.group || undefined
    const rows = byHeading.get(heading)
    if (rows) {
      rows.push(choice)
    } else {
      byHeading.set(heading, [choice])
    }
  }
  const sections = [...byHeading].map(([heading, rows]) => ({ heading, choices: rows }))
  const headed = sections.filter((section) => section.heading !== undefined).length
  return headed > 1 ? sections : [{ choices: [...choices] }]
}

/** A list key; a provider may be named anything, including what an unheaded section uses. */
export function choiceSectionKey(section: ChoiceSection<unknown>): string {
  return section.heading === undefined ? 'ungrouped' : `provider:${section.heading}`
}
