import { expect, it, vi } from 'vitest'
import { retryGitFetchRefRace } from './git-fetch-ref-race'

it('retries a fetch CAS race when the remote ref contains an apostrophe', async () => {
  const initialError = Object.assign(new Error('Command failed'), {
    stderr:
      "error: cannot lock ref 'refs/remotes/origin/feat's': is at fdd05901e2711f966e3d097323663f0b4f46d470 but expected 298046626a239ea276bf828ac781d2f07164c5d2\n"
  })
  const attempt = vi.fn().mockResolvedValue('fetched')

  const result = await retryGitFetchRefRace(['fetch', 'origin'], initialError, attempt, () => null)

  expect(result).toBe('fetched')
  expect(attempt).toHaveBeenCalledTimes(1)
})

it('reports the remote-ref race detail after exhausting retries for an apostrophe ref', async () => {
  const casLine =
    "error: cannot lock ref 'refs/remotes/origin/feat's': is at fdd05901e2711f966e3d097323663f0b4f46d470 but expected 298046626a239ea276bf828ac781d2f07164c5d2"
  const error = Object.assign(new Error('Command failed'), { stderr: `${casLine}\n` })
  const attempt = vi.fn().mockRejectedValue(error)

  await expect(
    retryGitFetchRefRace(['fetch', 'origin'], error, attempt, () => null)
  ).rejects.toThrow(`${casLine} Another Git process updated remote references. Try again.`)
  expect(attempt).toHaveBeenCalledTimes(2)
})
