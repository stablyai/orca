import type { ExecutionHostId } from '../execution-host/execution-host'
import type { ExpectedRuntimeSource } from '../remote-runtime/rpc/runtime-rpc-envelope'

export const JIRA_MOBILE_SETUP = 'jira.mobileSetup'
export const JIRA_RELAY_REQUEST_PREFIX = 'relay:jira:'
export const JIRA_CONNECT = 'jira.connect'
export const JIRA_MOBILE_DESTINATION_CAPABILITY = 'jira.mobile-destination.v1'

export function isJiraMobileSetup(method: string): boolean {
  return method === JIRA_MOBILE_SETUP || method === JIRA_CONNECT
}

export type JiraSetupDestination = {
  executionHost: ExecutionHostId
  source: ExpectedRuntimeSource
  /** The destination's own name; empty when it has none, and the phone supplies its name for it. */
  label: string
}
export type JiraSetupOpen = JiraSetupDestination & { flowId: string }
export type JiraSetupPrepare = { lease: string }
export type JiraSetupEvidence = { jiraSetup: 'not-dispatched' | 'delivery-unknown' }
