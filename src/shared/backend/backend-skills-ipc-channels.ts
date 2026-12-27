export const SKILLS_IPC_CHANNELS = [
  'skills:discover',
  'skills:bundledPlan',
  'skills:bundledExecute',
  'skills:bundledAutoUpdate'
] as const

export const SKILL_DELETE_IPC_CHANNELS = ['skills:previewDelete', 'skills:delete'] as const

/** Local skill channels owned by the desktop backend; cloud sharing stays in main with the account. */
export const BACKEND_SKILLS_IPC_INVOKE_CHANNELS = [
  ...SKILLS_IPC_CHANNELS,
  ...SKILL_DELETE_IPC_CHANNELS
] as const
