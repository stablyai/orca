export function isMakeInspection(args: readonly string[]): boolean {
  let options = true
  let help = false
  let otherGoal = false
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (options && arg === '--') {
      options = false
    } else if (
      options &&
      [
        '-C',
        '-f',
        '-I',
        '-o',
        '-W',
        '--directory',
        '--file',
        '--makefile',
        '--include-dir',
        '--old-file',
        '--new-file'
      ].includes(arg)
    ) {
      index++
    } else if (options && arg.startsWith('-')) {
      if (
        ['--dry-run', '--just-print', '--recon'].includes(arg) ||
        /^-[BikpqrsSw]*n[BiknpqrsSw]*$/.test(arg)
      ) {
        return true
      }
      if (
        !/^-[BikpqrsSw]+$/.test(arg) &&
        !/^(-[CfIWoj].+|--(file|directory|makefile|jobs)=.+)$/.test(arg)
      ) {
        return false
      }
    } else if (arg === 'help') {
      help = true
    } else if (!arg.includes('=')) {
      otherGoal = true
    }
  }
  return help && !otherGoal
}
