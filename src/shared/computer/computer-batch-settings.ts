export type ComputerBatchSettings = {
  /** Experimental: run several computer-use steps in one request (`orca computer run`, `orca computer mcp`). Off refuses batches; single actions are unaffected. */
  experimentalComputerBatch?: boolean
}
