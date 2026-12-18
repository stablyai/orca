import { expect, it } from 'vitest'
import { artifactWriteFits, artifactWriteRequestByteLength } from '../../artifacts/artifacts'
import { WriteRequest } from './artifacts-params'

it('keeps a valid near-limit revision eligible after local recovery confirmation', () => {
  const request = {
    sourceKey: '/x.html',
    fileName: 'x.html',
    contentType: 'text/html' as const,
    content: '"'.repeat(1024 * 1024)
  }
  request.content += 'x'.repeat(11 * 1024 * 1024 - artifactWriteRequestByteLength(request))
  const confirmed = { ...request, discardPendingCreate: 'a'.repeat(64) }
  const followUp = { ...request, recoveredSlug: 'original' }
  expect(WriteRequest.parse(followUp).recoveredSlug).toBe('original')
  expect(WriteRequest.safeParse({ ...confirmed, recoveredSlug: 'original' }).success).toBe(false)
  expect(artifactWriteFits(confirmed)).toBe(true)
  expect(WriteRequest.safeParse(confirmed).success).toBe(true)
  expect(WriteRequest.safeParse({ ...confirmed, content: `${request.content}x` }).success).toBe(
    false
  )
  expect(
    WriteRequest.safeParse({ ...confirmed, recoverPendingCreate: 'b'.repeat(64) }).success
  ).toBe(false)
})
