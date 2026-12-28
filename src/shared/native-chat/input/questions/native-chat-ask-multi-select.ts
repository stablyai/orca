/** Agents name this differently; Muse sends `selection: { mode: 'multiple' }`. */
export function isMultiSelectQuestion(question: object): boolean {
  if ('multiSelect' in question) {
    return question.multiSelect === true
  }
  const selection = 'selection' in question ? question.selection : undefined
  return (
    ('multiple' in question && question.multiple === true) ||
    ('multi' in question && question.multi === true) ||
    (typeof selection === 'object' &&
      selection !== null &&
      'mode' in selection &&
      selection.mode === 'multiple')
  )
}
