import { expect, it } from 'vitest'
import { chatHistoryDeletionUpdates } from './workspace-chat-history-settings'

const both = {
  deleteOrcaChatsWithWorkspace: true,
  deleteAgentTranscriptsWithWorkspace: true,
  deleteChatHistoryWithWorkspace: true
}
const orcaOnly = {
  deleteOrcaChatsWithWorkspace: true,
  deleteAgentTranscriptsWithWorkspace: false,
  deleteChatHistoryWithWorkspace: false
}

it('keeps the parts a whole-settings write names, and follows an older client’s combined switch', () => {
  // Writing the current settings back changes nothing.
  expect(chatHistoryDeletionUpdates(orcaOnly, orcaOnly)).toEqual(orcaOnly)
  // An older client's switch sets both parts, alone or beside parts it echoed back stale.
  expect(chatHistoryDeletionUpdates(both, { deleteChatHistoryWithWorkspace: false })).toEqual({
    deleteOrcaChatsWithWorkspace: false,
    deleteAgentTranscriptsWithWorkspace: false,
    deleteChatHistoryWithWorkspace: false
  })
  expect(
    chatHistoryDeletionUpdates(orcaOnly, { ...orcaOnly, deleteChatHistoryWithWorkspace: true })
  ).toEqual(both)
  // One part changes alone; the combined switch mirrors "both on".
  expect(chatHistoryDeletionUpdates(both, { deleteAgentTranscriptsWithWorkspace: false })).toEqual(
    orcaOnly
  )
  expect(chatHistoryDeletionUpdates(orcaOnly, {})).toEqual({})
})
