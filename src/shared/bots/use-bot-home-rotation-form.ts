import type * as React from 'react'
import {
  BotHomeRotationSetting,
  HOME_ROTATION_OFF,
  type BotHomeRotation
} from './bot-home-rotation'

type Draft = {
  on: boolean
  dailyAt: string
  afterTurns: string
  contextTokens: string
  saveOpenItems: boolean
  summarizeContext: boolean
  resumeInProgress: boolean
}

export function createBotHomeRotationFormHook({
  useState,
  useRef
}: Pick<typeof React, 'useState' | 'useRef'>) {
  return useBotHomeRotationForm
  function useBotHomeRotationForm(
    current: BotHomeRotation | undefined,
    save: (patch: Partial<BotHomeRotation>) => Promise<boolean>
  ) {
    const setting = current ?? HOME_ROTATION_OFF
    const saved: Draft = {
      ...setting,
      resumeInProgress: setting.resumeInProgress ?? false,
      dailyAt: setting.dailyAt ?? '',
      afterTurns: setting.afterTurns?.toString() ?? '',
      contextTokens: setting.contextTokens?.toString() ?? ''
    }
    const [edits, setEdits] = useState<Partial<Draft>>({})
    const [busy, setBusy] = useState(false)
    const saving = useRef(false)
    const draft = { ...saved, ...edits }
    const values: BotHomeRotation = {
      ...draft,
      dailyAt: draft.dailyAt.trim() || null,
      afterTurns: draft.afterTurns.trim() ? Number(draft.afterTurns) : null,
      contextTokens: draft.contextTokens.trim() ? Number(draft.contextTokens) : null
    }
    const patch: Partial<BotHomeRotation> = Object.fromEntries(
      (
        [
          'on',
          'dailyAt',
          'afterTurns',
          'contextTokens',
          'saveOpenItems',
          'summarizeContext',
          'resumeInProgress'
        ] as const
      )
        .filter((key) => key in edits && draft[key] !== saved[key])
        .map((key) => [key, values[key]])
    )
    const dirty = Object.keys(patch).length > 0
    const valid = BotHomeRotationSetting.safeParse(values).success
    return {
      draft,
      busy,
      dirty,
      valid,
      change: <K extends keyof Draft>(key: K, value: Draft[K]) =>
        setEdits((previous) => {
          const next = { ...previous }
          if (value === saved[key]) {
            delete next[key]
          } else {
            next[key] = value
          }
          return next
        }),
      submit: async () => {
        if (saving.current || !dirty || !valid) {
          return
        }
        saving.current = true
        setBusy(true)
        try {
          if (await save(patch)) {
            setEdits({})
          }
        } finally {
          saving.current = false
          setBusy(false)
        }
      }
    }
  }
}
