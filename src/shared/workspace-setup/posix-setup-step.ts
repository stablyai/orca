export type ImportedStep = { run: string; workingDirectory?: string; pipefail?: boolean }

export function posixSetupStep(step: ImportedStep, isolateStep: boolean): string {
  if (!isolateStep && !step.workingDirectory && !step.pipefail) {
    return step.run
  }
  const lines = ['(']
  if (step.workingDirectory) {
    lines.push(`cd ${step.workingDirectory} || exit 1`)
  }
  // Actions enables pipefail for explicit bash, so keep it scoped to that step.
  if (step.pipefail) {
    lines.push('set -o pipefail')
  }
  lines.push(step.run, ')')
  return lines.join('\n')
}
