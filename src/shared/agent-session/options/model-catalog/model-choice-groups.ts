import type { ModelChoiceGroup } from './model-choice-group'

export type GroupedModelChoices<T> = {
  group: ModelChoiceGroup | null
  choices: T[]
}

/**
 * Preserve the agent's advertised group order while collapsing a flat list into one ungrouped section.
 * Group identity is the id; the first label seen wins.
 */
export function groupModelChoices<T extends { group?: ModelChoiceGroup }>(
  choices: readonly T[]
): GroupedModelChoices<T>[] {
  const sections: GroupedModelChoices<T>[] = []
  const byKey = new Map<string, GroupedModelChoices<T>>()
  for (const choice of choices) {
    const group = choice.group ?? null
    const key = group?.id ?? ''
    let section = byKey.get(key)
    if (!section) {
      section = { group, choices: [] }
      byKey.set(key, section)
      sections.push(section)
    }
    section.choices.push(choice)
  }
  return sections
}
