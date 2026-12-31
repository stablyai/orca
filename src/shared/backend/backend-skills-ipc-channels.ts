export const SKILLS_IPC_CHANNELS = [
  'skills:discover',
  'skills:bundledPlan',
  'skills:bundledExecute',
  'skills:bundledAutoUpdate'
] as const

export const SKILL_CLOUD_IPC_CHANNELS = [
  'skills:prepareShare',
  'skills:publishShare',
  'skills:cancelShare',
  'skills:releaseShare',
  'skills:resolveShare',
  'skills:installShare',
  'skills:installBundleShare',
  'skills:installPackageVersion',
  'skills:installBundlePackageVersion',
  'skills:cancelInstall',
  'skills:getPackage',
  'skills:listOwnedShares',
  'skills:revokeShare',
  'skills:deletePackage',
  'skills:listWslDistros',
  'skills:previewInstall',
  'skills:previewBundleInstall',
  'skills:removeInstall',
  'skills:listManagedInstalls'
] as const

export const SKILL_DELETE_IPC_CHANNELS = ['skills:previewDelete', 'skills:delete'] as const

/** Skill channels owned by the desktop backend, including cloud sharing and managed installs. */
export const BACKEND_SKILLS_IPC_INVOKE_CHANNELS = [
  ...SKILLS_IPC_CHANNELS,
  ...SKILL_CLOUD_IPC_CHANNELS,
  ...SKILL_DELETE_IPC_CHANNELS
] as const

export const BACKEND_SKILLS_HOST_SEND_CHANNELS = [
  'skills:installProgress',
  'skills:shareProgress'
] as const
