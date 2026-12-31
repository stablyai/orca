const EXTENSIONLESS_FILENAMES = new Set([
  'Makefile',
  'makefile',
  'GNUmakefile',
  'Dockerfile',
  'Containerfile',
  'Jenkinsfile',
  'Snakefile',
  'justfile',
  'Justfile',
  'Rakefile',
  'Gemfile',
  'Podfile',
  'Brewfile',
  'Vagrantfile',
  'Dangerfile',
  'Fastfile',
  'Appfile',
  'Pipfile',
  'PKGBUILD',
  'APKBUILD',
  'Procfile',
  'LICENSE',
  'README',
  'CHANGELOG',
  'AUTHORS',
  'NOTICE',
  'CONTRIBUTING',
  'CODEOWNERS'
])

export function isKnownExtensionlessFilename(name: string): boolean {
  return EXTENSIONLESS_FILENAMES.has(name)
}
