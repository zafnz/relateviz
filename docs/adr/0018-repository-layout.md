---
type: adr
area: infra
date: 2026-12-06
name: 0018-repository-layout
status: accepted
tags:
  - layout
  - build
  - embedding
title: Lay out the repository as a native crate, a web application and investigations
---

# ADR-0018 — Lay out the repository as a native crate, a web application and investigations

## Context

[ADR-0005](0005-browser-application-toolchain.md) decided that the native
build embeds the web build's output directory at compile time, that
`cargo build` does not run the web build, and that a missing output
directory fails the build with a message naming the command to run. It left
the directory layout and the embedding mechanism to
[issue #7](https://github.com/zafnz/relateviz/issues/7).

Until now the repository held one body of code: the disposable Phase 0
prototype under `phase0/`, with the per-issue investigations that supply
evidence for the ADRs beneath it in `phase0/investigations/`. Each
investigation is a standalone Cargo package with its own harness and
evidence. Investigations do not end with Phase 0: three are deferred to V3,
V4 and V5 (issues
[#17](https://github.com/zafnz/relateviz/issues/17),
[#18](https://github.com/zafnz/relateviz/issues/18) and
[#19](https://github.com/zafnz/relateviz/issues/19)).

The layout has to fit these constraints:

- One native executable with the web application inside it, and the same
  web application usable as static files (`docs/PROJECT.md`, section 3).
- The same build commands on the host and in the development container
  ([ADR-0001](0001-development-environment.md)). The container keeps
  Cargo's output in one directory shared by every worktree.
- Task worktrees live under `.worktrees/`, inside the main checkout.
- `cargo-about` and `cargo-deny` read their configuration from the
  repository root ([ADR-0016](0016-third-party-notices.md)).
- The executable is built on Linux, macOS and Windows
  ([ADR-0017](0017-supported-platforms.md)).

Throwaway checks in December 2026, in the development container on Linux
aarch64, found the following. The code was disposable and is not kept.

**Cargo workspace discovery.** Cargo looks in parent directories for a
manifest with a `[workspace]` table. Once the repository root has one, a
package below it that is neither a member nor excluded fails every Cargo
command with "current package believes it's in a workspace when it's not".
This applied to the prototype's package, and to the same package in any
worktree whose branch predates the root manifest, because worktrees sit
inside the main checkout. A package with its own empty `[workspace]` table,
as each investigation has, is unaffected. Excluding `.worktrees` in the root
manifest fixed the worktree case.

**Embedding mechanisms.** Three ways of embedding the output of a real Vite
build were compared: a build script that generates a table of
`include_bytes!` entries, and the `rust-embed` 8.14 and `include_dir` 0.7
crates.

| | Generated table | `rust-embed` | `include_dir` |
| --- | --- | --- | --- |
| Output directory missing | A message of the project's choosing | A macro error that names no command | A macro panic that names no command |
| Debug build, run from another directory | Serves every file | Serves nothing; it reads the directory at run time unless its `debug-embed` feature is on | Serves every file |
| A file's content changed | Rebuilt | Rebuilt | Rebuilt |
| A file added, nothing else changed | Rebuilt | Not rebuilt | Not rebuilt |
| Crates added to the build | none | 27 | 6 |

Both crates would still need a build script, for the message and to notice
added files.

**Binary name.** The prototype's package and the production crate would
both be named `relateviz`. In the container's shared Cargo output directory
they would write the same binary path, and the prototype's browser checks
run whatever is at that path by default.

**Platform-specific packages.** Installing the web application's
dependencies puts native binaries for the installing platform under
`node_modules`: the bundler, the TypeScript compiler and the CSS tool each
install one. A checkout that a macOS host and the Linux container both use
holds only the binaries of whichever side installed last. The web build's
output is different: it is JavaScript, CSS and static files, the same on
every platform.

**Licence report.** Vite writes its licence report inside the output
directory, at `.vite/license.md`.

## Decision

**Top level.** The repository root holds the product in two directories,
named for the two halves of the architecture, and the evidence in a third:

| Path | Holds |
| --- | --- |
| `native/` | The Rust crate that builds the `relateviz` executable. |
| `web/` | The browser application. |
| `investigations/` | Experiments and their evidence, including the Phase 0 prototype. |
| `docs/` | Specification, documentation and ADRs, as before. |
| Root files | The Cargo workspace manifest and lockfile, `rust-toolchain.toml`, the licence and notices files and their tools' configuration. |

**Cargo workspace.** The root `Cargo.toml` is a workspace manifest with no
package of its own. Its one member is `native`, and it excludes
`.worktrees`. Cargo commands run from the repository root. The native code
stays one crate; a second crate needs a reason of its own.

**Native crate.** `native/` is an ordinary Cargo package: its manifest, a
build script, `src/` and `tests/`. The package and its binary are both
named `relateviz`. It is not published to a registry.

**Web application.** `web/` holds the package manifest and lockfile, the
Vite and TypeScript configuration, `index.html` and `src/`. Under `src/`,
the boundary in [ADR-0005](0005-browser-application-toolchain.md) is a
directory boundary:

- `web/src/core/` holds product logic. Nothing in it imports React.
- `web/src/ui/` holds the React components.

The build writes to `web/dist/`, which Git ignores.

**Embedding.** The native crate's build script lists every file under
`web/dist/` and generates a table of each file's path, content type and
bytes, which the crate includes. No embedding crate is used. The build
script:

- fails with a message naming the web build command when
  `web/dist/index.html` is missing;
- tells Cargo to run it again when anything under `web/dist/` changes;
- takes each content type from a fixed list of file extensions, and fails
  the build on an extension that is not in the list.

Everything in `web/dist/` is embedded, including Vite's licence report.

**Build order.** The web build runs first and the native build second,
from the repository root:

```sh
npm --prefix web ci
npm --prefix web run build
cargo build
```

There is no wrapper command or task runner.

**Investigations.** `phase0/` moves to `investigations/phase0/`. The
per-issue investigations move out from under it to
`investigations/<issue>-<slug>/`, and later ones are added beside them.
Each remains a standalone Cargo package with an empty `[workspace]` table.

The Phase 0 prototype is frozen: it is changed only to keep it running. In
the change that adds the root manifest, its package gains an empty
`[workspace]` table and its package and binary are renamed
`relateviz-phase0`. The prototype's code is removed when the maintainers
decide that V2's own checks have replaced it. `PHASE0.md`, `RESULTS.md` and
`relate-bugs.md` stay.

**Links in earlier ADRs.** Every existing ADR that names a path under
`phase0/` is edited to name the new location, including the accepted ones.
Accepted ADRs are otherwise immutable. This exception was agreed with the
maintainers, December 2026, and is limited to paths: link targets and the
path text shown for them. No decision, reasoning or status changes.

**Checkouts shared between platforms.** `web/dist/` may be shared between a
host and the container; `web/node_modules/` may not. To test a native build
on a second platform in the same directory, build the web application on
one side and run only `cargo build` on the other, which embeds the output
already there. Running the web build itself on the second platform means
installing the web dependencies again there first.

## Alternatives

- **The crate at the repository root.** Fewer files, and no `exclude` line.
  Cargo's own directory names (`src/`, `tests/`, `examples/`) would then
  claim the root of a repository where most of the product is not Rust, and
  `examples/` already exists there for another purpose. Adding a second
  crate later would mean moving the first.
- **No root manifest, with `native/` and `web/` as independent projects.**
  This is the prototype's shape. Cargo commands would not run from the
  root, and the lockfile and the notices tools' configuration would sit one
  level down from where those tools look.
- **A `crates/` directory.** The usual shape for many crates. With one
  crate it adds a level that says nothing.
- **`rust-embed`.** It adds content types and file hashes, and 27 crates.
  Its default leaves debug builds reading the directory at run time, so a
  debug executable would behave differently from a release one, and it
  missed an added file. It would still need a build script.
- **`include_dir`.** Smaller, and always embeds, but it also missed an
  added file, supplies no content types, and would still need a build
  script.
- **Leave `phase0/` where it is.** No links change. Later investigations
  would be filed under a phase that has ended, and the root would mix the
  product with a frozen prototype.
- **Move `phase0/` whole to `docs/phase0/`.** One move and the tidiest
  root. It puts Cargo packages and harness code under `docs/`, which holds
  prose, and still files later investigations under Phase 0.
- **Leave the links in accepted ADRs pointing at the old paths.** This
  keeps the immutability rule without exception. Readers of those ADRs
  would meet dead links to the evidence the decisions rest on.
- **A wrapper for the two builds,** such as a script, a task runner or an
  `xtask` crate. A shell script does not run natively on Windows, a task
  runner is another required tool, and three commands do not yet justify
  either.
- **pnpm in place of npm, with its global virtual store.** Worktrees would
  link to one shared copy of each installed package, where each now
  installs its own. This was considered and is neither adopted nor ruled
  out. Nothing in this layout depends on which package manager installs
  the web dependencies; choosing another would be its own decision.
- **Keep the container's `node_modules` in a volume,** as its Cargo output
  is kept off the shared checkout. A volume is mounted at a fixed path, and
  worktrees are created at paths that are not known in advance.

## Consequences

The root manifest keeps its `exclude` line for as long as worktrees on
older branches may exist.

Every Cargo command that runs the build script needs `web/dist/` to exist,
including `cargo check`, `cargo clippy` and an editor's language server. A
developer working only on the native code builds the web application once.

Because the web build's output does not depend on the platform, CI can
build it once and give the same output to the native build on each
platform.

A new kind of file in the web build's output fails the native build until
its extension is added to the list. That is deliberate: a file is never
served with a guessed content type.

Embedded files are stored as built. They are not compressed in the
executable, and nothing checks that `web/dist/` is newer than the web
sources; [ADR-0005](0005-browser-application-toolchain.md) already accepts
that a stale web build is embedded without complaint.

A developer who uses one checkout from both a host and the container
installs the web dependencies again after switching sides, before running
the web build or its development server there.

Until the prototype is renamed, building it and the production crate into
the same Cargo output directory overwrites one binary with the other.

Links to the old `phase0/` paths from GitHub issues and pull requests no
longer resolve on the main branch. Links that name a commit are unaffected.

`AGENTS.md` and `docs/development-environment.md` name the new paths and,
once the crate exists, the build commands above.

Where browser end-to-end checks live is not decided here. It depends on
the test tooling, which [ADR-0005](0005-browser-application-toolchain.md)
left open.

## Verification

The checks in the Context covered workspace discovery and the three
embedding mechanisms, in the development container only. The build script
was not run on macOS or Windows, and sharing a checkout between a macOS
host and the container was not tried: the platform-specific packages were
observed in a Linux install. In V2:

1. `cargo build` at the repository root builds the executable. In the
   prototype's directory and in each investigation's, `cargo metadata`
   reports that directory as its own workspace root, in the main checkout
   and in a worktree.
2. After a file under `web/dist/` is added, changed or removed, the next
   `cargo build` embeds exactly the files now there.
3. A debug build and a release build, each run from an empty directory,
   serve every file in `web/dist/` with the listed content type.
4. A file in `web/dist/` with an extension outside the list fails the
   build with a message naming the file.
5. Every relative link in `docs/adr/` and `investigations/` resolves.
6. With `web/dist/` built in the container, a macOS host using the same
   checkout builds the native crate without running the web build, and the
   executable serves the application.

Items 3 and 4 of [ADR-0005](0005-browser-application-toolchain.md)'s
verification cover the missing output directory and running without
Node.js.
