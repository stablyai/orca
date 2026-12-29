Todo

- [x] according to CONTRIBUTING.md I need to reference an issue to be able to open a PR for this repo. Would it make sense to referece for example this issue https://github.com/stablyai/orca/issues/60394 or this one https://github.com/stablyai/orca/issues/29578
- [x] add documentation and does it make sense to mention it in README.md? Also with some reference to WSL and remote servers?
- [x] is all new code tested with 100% test coverage?
- [x] can i choose multiple linux distros? or does orca support only one distro.
- [x] can i also choose tools for the linux distros like nodejs, a specific python version etc?
- [ ] decide: open a new issue for "run a workspace in a container on a Mac" and use its number in the PR. #29578 fits best but is closed; #60394 is open but asks for more, and `Fixes #60394` would close it.
- [ ] decide: let a project bring its own image file (`Containerfile`), to choose the distro and the tool versions. The image must use glibc on arm64 (for example Debian, Ubuntu or Fedora, but not Alpine).
