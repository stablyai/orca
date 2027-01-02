import { NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY } from '../../app-lifecycle/presence/desktop-client-presence'
import { PAIRED_DESKTOP_MOBILE_OFFER_RUNTIME_CAPABILITY } from '../pairing/paired-desktop-mobile-offer-contract'
import { MOBILE_RELAY_RUNTIME_CAPABILITIES } from '../relay/mobile-desktop-relay-contract'

// Hosts without this capability have no notifications.registerPush RPC.
export const NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY = 'notifications.remote-push.v1' as const
export const THREAD_SNOOZE_RUNTIME_CAPABILITY = 'notifications.thread-snooze.v1' as const
// Hosts without this capability send no `thread` on agent rows and have no threads.* RPCs.
export const THREAD_RECORDS_RUNTIME_CAPABILITY = 'threads.records.v1' as const
// Hosts without this capability have no threads.sync RPC, through which desktops share their threads.
export const THREAD_SYNC_RUNTIME_CAPABILITY = 'threads.sync.v1' as const

// Hosts without this capability have no notifications.pushCoverage RPC, so a mirroring desktop pushes its phones itself.
export const NOTIFICATIONS_PUSH_COVERAGE_RUNTIME_CAPABILITY =
  'notifications.push-coverage.v1' as const

// Hosts without this capability refuse a phone's repo.add/clone/create and folderWorkspace.create.
export const MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY = 'mobile.project-admission.v1' as const

export const MOBILE_CLONE_CANCEL_RUNTIME_CAPABILITY = 'mobile.clone-cancel.v1' as const

// Hosts without this capability refuse a phone's repo.rm (Remove project).
export const MOBILE_PROJECT_REMOVAL_RUNTIME_CAPABILITY = 'mobile.project-removal.v1' as const

// Hosts without this capability refuse a phone's thread without a project.
export const MOBILE_PROJECTLESS_THREADS_RUNTIME_CAPABILITY =
  'mobile.projectless-threads.v1' as const

export const MOBILE_RUNTIME_CAPABILITIES = [
  'mobile.tasks.v1',
  'mobile.task-folders.v1',
  MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY,
  MOBILE_CLONE_CANCEL_RUNTIME_CAPABILITY,
  MOBILE_PROJECT_REMOVAL_RUNTIME_CAPABILITY,
  MOBILE_PROJECTLESS_THREADS_RUNTIME_CAPABILITY,
  NOTIFICATIONS_REMOTE_PUSH_RUNTIME_CAPABILITY,
  THREAD_SNOOZE_RUNTIME_CAPABILITY,
  THREAD_RECORDS_RUNTIME_CAPABILITY,
  THREAD_SYNC_RUNTIME_CAPABILITY,
  NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY,
  NOTIFICATIONS_PUSH_COVERAGE_RUNTIME_CAPABILITY,
  PAIRED_DESKTOP_MOBILE_OFFER_RUNTIME_CAPABILITY,
  ...MOBILE_RELAY_RUNTIME_CAPABILITIES
] as const
