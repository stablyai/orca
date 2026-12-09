// @vitest-environment happy-dom
import * as React from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { createBotHomeRotationFormHook } from './use-bot-home-rotation-form'
import {
  HOME_ROTATION_OFF,
  patchedHomeRotationSetting,
  type BotHomeRotation
} from './bot-home-rotation'

const useForm = createBotHomeRotationFormHook(React)
afterEach(cleanup)

it('forgets reverted edits so a later save preserves another client’s changed field', async () => {
  let stored: BotHomeRotation = { ...HOME_ROTATION_OFF, on: true, afterTurns: 100 }
  const view = renderHook(
    ({ setting }) =>
      useForm(setting, async (patch) => {
        stored = patchedHomeRotationSetting(stored, patch)
        return true
      }),
    { initialProps: { setting: stored } }
  )
  act(() => view.result.current.change('afterTurns', '101'))
  act(() => view.result.current.change('afterTurns', '100'))
  stored = patchedHomeRotationSetting(stored, { afterTurns: 200 })
  view.rerender({ setting: stored })
  expect(view.result.current.draft.afterTurns).toBe('200')
  expect(view.result.current.dirty).toBe(false)
  act(() => view.result.current.change('saveOpenItems', true))
  await act(() => view.result.current.submit())
  expect(stored).toEqual({ ...HOME_ROTATION_OFF, on: true, afterTurns: 200, saveOpenItems: true })
})
