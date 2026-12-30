/** Standard non-Daybreak cyber access treatment, which every OpenAI model runs. */
export const STANDARD_CYBER_ACCESS_PROGRAM = 'standard'

/** Unlisted Daybreak programs fall back to Standard when the model's available programs are known.
 *  Unknown lists preserve the saved choice so older hosts and CLIs remain unaffected. */
export function effectiveCyberAccessProgram(input: {
  program: string
  modelPrograms: readonly string[] | undefined
}): string {
  const { program, modelPrograms } = input
  if (
    program === STANDARD_CYBER_ACCESS_PROGRAM ||
    !modelPrograms ||
    modelPrograms.includes(program)
  ) {
    return program
  }
  return STANDARD_CYBER_ACCESS_PROGRAM
}

type CyberProgramModel = { id: string; cyberAccessPrograms?: readonly { value: string }[] }

const modelProgramValues = (model: CyberProgramModel | undefined): readonly string[] | undefined =>
  model?.cyberAccessPrograms?.map((choice) => choice.value)

/** The cyber access program a chat at rest runs under its saved model. */
export function savedEffectiveCyberAccessProgram(
  saved: { model?: string; cyberAccessProgram?: string },
  models: readonly CyberProgramModel[]
): string | undefined {
  return (
    saved.cyberAccessProgram &&
    effectiveCyberAccessProgram({
      program: saved.cyberAccessProgram,
      modelPrograms: saved.model
        ? modelProgramValues(models.find((entry) => entry.id === saved.model))
        : undefined
    })
  )
}
