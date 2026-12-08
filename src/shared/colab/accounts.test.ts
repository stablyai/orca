import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { accountUsage, forgetAccount, listAccounts, saveAccount } from './accounts'
import { withColab } from './colab-client'

vi.mock('./colab-client', () => ({ withColab: vi.fn() }))

it('binds saved usage to the verified Google identity and leaves credentials when forgotten', async () => {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-colab-account-')))
  const credentials = path.join(base, 'adc.json')
  try {
    await writeFile(credentials, '{"email":"lab@example.test"}')
    vi.mocked(withColab).mockImplementation(async (file, _config, task) => {
      const { email } = JSON.parse(await readFile(file, 'utf8'))
      return task(
        async () =>
          'Current balance: 123.5 compute units\nUsage rate: 1.25/hr\nActive assignments: 2',
        email
      )
    })
    const account = await saveAccount(base, 'Lab', credentials)
    expect(await listAccounts(base)).toEqual([
      { id: account.id, label: 'Lab', email: 'lab@example.test' }
    ])
    expect(await accountUsage(base, account.id)).toMatchObject({
      balance: 123.5,
      unitsPerHour: 1.25,
      runtimes: 2
    })
    await writeFile(credentials, '{"email":"other@example.test"}')
    await expect(accountUsage(base, account.id)).rejects.toThrow('another Google account')
    await forgetAccount(base, account.id)
    expect(await listAccounts(base)).toEqual([])
    expect(await readFile(credentials, 'utf8')).toBe('{"email":"other@example.test"}')
  } finally {
    vi.resetAllMocks()
    await rm(base, { recursive: true, force: true })
  }
})
