import { expect, it } from 'vitest'
import { deleteEnvKeys } from './install-sibling-require'

it('removes every Windows spelling of a credential without folding POSIX names', () => {
  const windows = { OPENAI_API_KEY: 'synthetic-one', openai_api_key: 'synthetic-two', PATH: 'keep' }
  deleteEnvKeys(windows, ['OpenAI_Api_Key'], 'win32')
  expect(windows).toEqual({ PATH: 'keep' })
  const unix = { OPENAI_API_KEY: 'synthetic-one', openai_api_key: 'synthetic-two' }
  deleteEnvKeys(unix, ['OPENAI_API_KEY'], 'linux')
  expect(unix).toEqual({ openai_api_key: 'synthetic-two' })
})
