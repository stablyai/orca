import { expect, it } from 'vitest'
import { inspectCopilotSetupStepsConfig } from './setup-script-import-copilot-setup-steps'

it('reports workflow env as skipped, once when the job sets env too', async () => {
  const workflow = (jobEnv: string): string => `env:
  DB_NAME: app_test
jobs:
  copilot-setup-steps:
${jobEnv}    steps:
      - run: createdb "$DB_NAME"
`
  const skippedFields = async (content: string): Promise<string[] | undefined> =>
    (await inspectCopilotSetupStepsConfig(async () => content))?.unsupportedFields

  expect(await skippedFields(workflow(''))).toEqual(['env'])
  expect(await skippedFields(workflow('    env:\n      CI: "1"\n'))).toEqual(['env'])
})
