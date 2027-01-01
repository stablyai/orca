import { currentProducerAgentStatusLegacyIngressManifest } from '../transport/agent-status-legacy-ingress-manifest'

export type AgentStatusServingReadiness = Readonly<{
  servingReady: boolean
}>

type AgentStatusServingGateEvidence = {
  readiness: AgentStatusServingReadiness
  currentProducerManifest: readonly unknown[]
}

/** 2A defines the gate but deliberately does not claim run-serving readiness. */
export const AGENT_STATUS_2A_SERVING_READINESS: AgentStatusServingReadiness = Object.freeze({
  servingReady: false
})

function agentStatusRunServingGatePasses(evidence: AgentStatusServingGateEvidence): boolean {
  return evidence.readiness.servingReady && evidence.currentProducerManifest.length === 0
}

export function isAgentStatusRunServingAdvertised(readiness: AgentStatusServingReadiness): boolean {
  return agentStatusRunServingGatePasses({
    readiness,
    currentProducerManifest: currentProducerAgentStatusLegacyIngressManifest()
  })
}
