---
type: adr
area: infra
date: 2026-12-05
name: 0001-development-environment
status: accepted
tags:
  - development-environment
title: Support native builds and an optional agent-ready devcontainer
---

# ADR-0001 — Support native builds and an optional agent-ready devcontainer

## Context

RelateViz combines a Rust executable with a browser application. A contributor
should be able to install the documented toolchains and build from a checkout.
Day-to-day agent-driven development also needs a container that can be rebuilt
without losing conversations. The same source tree may be used to test native
macOS builds outside the Linux container.

## Decision

Support the same build and test commands on the host and in an optional
devcontainer. Keep the list of required host tools in
`docs/development-environment.md`. It covers the Rust toolchain selected by
`rust-toolchain.toml`, native build tools and Node.js with npm. Document commit
signing under contributing. Contributors sign their commits and may use the
GitHub CLI to open pull requests.

Cargo and npm fetch the project's libraries. Pin the Relate engine and server
crates to the same upstream revision and commit the dependency lockfiles when
the manifests land. For Phase 0 comparisons with a stock Relate server,
document the matching CLI release with the experiment. Use a matching
executable on `PATH` or a verified release binary in the checkout's ignored
`bin/` directory. Only the reference checks require that executable.

Include Claude Code and Codex in the container image. Give each agent a named
Docker volume for its local state so rebuilding the same workspace restores the
tools and reattaches their session histories. Preserve the existing volume
names and mount points. Additional coding agents can follow the same pattern.
When the Relate CLI is available, run `relate skill install` on each container
start so it can discover newly installed agents.

Keep the shared container configuration free of any one contributor's host
setup. On each attach, run `.devcontainer/post-attach.local.sh` if it exists
and is executable. Git ignores that script, so a contributor can use it for
host-specific adjustments such as a signing workaround.

Keep the container's Cargo output on its Linux filesystem through
`CARGO_TARGET_DIR`. Host builds use Cargo's usual workspace target directory.
Document relative Git worktrees as an opt-in for contributors who open the
same linked worktree from both the host and the container.

## Alternatives

- **Require the devcontainer for development.** This gives contributors one
  tool installation path, but also requires Docker to build from source and
  leaves native macOS builds outside the documented workflow.
- **Leave agent installation to each contributor.** A smaller image saves
  download time. Anyone using agents would need personal bootstrap instructions
  to restore them after rebuilds and would need to arrange session storage.
- **Install the Relate CLI during every build.** This makes a reference server
  readily available, but adds a platform-specific executable to builds that
  already embed the engine through Cargo.
- **Leave personal adjustments to dotfiles.** VS Code can install a personal
  dotfiles repository in every container. That needs a separate repository,
  and the install step may run before VS Code forwards signing agents.

## Consequences

The container image carries the installation cost of its supported agents.
Host developers choose their own editor and tools. Session volumes survive
an ordinary rebuild of the same workspace. Deleting a volume also deletes
the history it holds.

Linux and macOS builds can use the same sources without overwriting each
other's executables. Container builds avoid writing compiler output through
the host bind mount. Rebuilding the container discards that compiler cache.

## Verification

1. In a disposable checkout, start a recognisable session with each bundled
   agent. Rebuild and reopen the same devcontainer, launch both agents and
   resume each session. Check startup with the Relate CLI absent and with
   it available to install its skill. Reattach with
   `.devcontainer/post-attach.local.sh` absent, then present and executable,
   and confirm it runs only when present.
2. When the prototype lands, build and run its ordinary tests on a clean
   macOS host with the documented prerequisites and in the devcontainer.
   Use the same commands with the standalone Relate CLI absent. Confirm that
   each environment can still run its own executable after the other builds.
3. Run the Phase 0 reference checks separately with the documented CLI
   release and a disposable database. Record the tested revision and results
   in `investigations/phase0/RESULTS.md`.
