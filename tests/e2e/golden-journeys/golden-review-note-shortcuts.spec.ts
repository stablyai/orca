import path from 'node:path'
import { expect } from '@stablyai/playwright-test'
import { test } from '../desktop/electron-fixtures/orca-app'
import { waitForSessionReady } from '../desktop/renderer-probes/store'

test('@golden adds and dictates a Markdown review note from the keyboard', async ({
  orcaPage,
  testRepoPath
}) => {
  await orcaPage.setViewportSize({ width: 1200, height: 800 })
  await waitForSessionReady(orcaPage)
  await orcaPage.evaluate(
    async (filePath) => {
      let recordingDraft: HTMLTextAreaElement | null = null
      document.addEventListener(
        'dictation:control',
        (event) => {
          event.stopImmediatePropagation()
          if (!(event instanceof CustomEvent)) {
            return
          }
          const action = event.detail
          const input = document.activeElement
          const state = window.__store!.getState()
          if (action === 'toggle' && input instanceof HTMLTextAreaElement && !recordingDraft) {
            recordingDraft = input
            input.dataset.voiceAction = 'start'
            state.setDictationState('listening')
          } else if (action === 'stop' && recordingDraft) {
            recordingDraft.focus()
            recordingDraft.dataset.voiceAction = 'stop'
            document.execCommand('insertText', false, 'Check this heading')
            recordingDraft = null
            state.setDictationState('idle')
          }
        },
        true
      )
      const state = window.__store!.getState()
      await state.updateSettings({
        editorReviewNoteButtonEnabled: false,
        voice: { ...state.settings!.voice!, enabled: true }
      })
      state.openFile({
        filePath,
        relativePath: 'README.md',
        language: 'markdown',
        mode: 'edit',
        worktreeId: state.activeWorktreeId!
      })
    },
    path.join(testRepoPath, 'README.md')
  )

  const editor = orcaPage.locator('.rich-markdown-editor-shell [contenteditable="true"]').first()
  await expect(editor).toContainText('Orca E2E Test Repo')
  await editor.evaluate((element) => {
    const heading = element.querySelector('h1')!
    const selection = window.getSelection()!
    selection.collapse(heading.firstChild!, 2)
    document.dispatchEvent(new Event('selectionchange'))
  })

  await orcaPage.keyboard.press('Shift+F1')
  const draft = orcaPage.locator('[data-review-note-draft]')
  await expect(draft).toBeVisible()
  await orcaPage.keyboard.press('Shift+F2')
  await expect(draft).toHaveAttribute('data-voice-action', 'start')
  await editor.focus()
  await orcaPage.keyboard.press('Shift+F2')
  await expect(draft).toHaveAttribute('data-voice-action', 'stop')
  await expect(draft).toHaveValue('Check this heading')
  await draft.press('Enter')

  const notesButton = orcaPage.getByRole('button', { name: '1 file note', exact: true })
  await expect(notesButton).toBeVisible()
  await notesButton.dispatchEvent('click')
  await expect(orcaPage.getByLabel('File review notes', { exact: true })).toContainText(
    'Check this heading'
  )
})
