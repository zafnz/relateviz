# AGENTS.md

Instructions for AI agents developing RelateViz. This is the repository's agent instruction file; a `CLAUDE.md`, if present, only imports it.

## Project

RelateViz is a browser-based graph explorer and editor for the Relate graph database. It ships as a single native executable, written in Rust, that serves a JavaScript or TypeScript web application and can open a local Relate database or proxy a remote one. The same web application also runs as static files connecting directly to a Relate server.

The project is in Phase 0 (technical feasibility). No product code exists yet. Phase 0 builds a disposable prototype under `phase0/` and records its findings in `phase0/RESULTS.md`. Production work (V2 onwards) starts only after the developer has reviewed those findings and made a continuation decision.

Build and test commands: none yet. When the first build or test command lands, add it here.

## Documentation to read

Read the documents that cover an area before changing it.

- `PROJECT.md`: product specification. Covers intent, architecture, operating modes, CLI, visualisation configuration, the V2–V5 plan and non-goals. Read it before any task.
- `PHASE0.md`: Phase 0 experiment plan, test IDs, fixtures, priorities and exit criteria. Its "Clarification to PROJECT.md" section overrides `PROJECT.md` on the local database access default: existing databases open read-write.
- `WISHLIST.md`: feature inventory grouped by version. A feature listed under a later version is out of scope for the current one.
- `phase0/RESULTS.md`: Phase 0 outcomes and the recommended V2 architecture, once it exists.
- `docs/`: developer documentation.
- `docs/adr/`: architecture decision records.

Do not edit `PROJECT.md` to absorb findings or implementation choices. Propose specification changes to the developer instead. When code and documentation disagree, report the disagreement rather than silently changing either.

## Documentation rules

`README.md` is the end-user instruction manual. It describes what RelateViz is and how to use it at a high level: installing, running, connecting to a database, and the main features. It does not cover edge-case usage, implementation, internal wiring, build internals or agent instructions. It is not a developer manual and not an agent manual.

`AGENTS.md` (this file) holds what an AI agent needs to know when developing. It is written by AI. It does not document implementation detail; it points to the documents that hold it: `PROJECT.md`, `PHASE0.md`, ADRs, and files under `docs/`. Keep it current when a new document, convention or command is added.

Architecture decision records go in `docs/adr/NNNN-short-title.md`, one decision per file, with context, the decision and its consequences. Write one when the developer agrees a design choice or a Phase 0 finding settles one, such as the selected transport or the single-port hosting mechanism.

Existing documents use British English spelling (visualisation, licence, behaviour). Follow it.

Never name the developer in documentation, comments, ADRs, PR descriptions or other prose. Where a person must be referred to, write "the developer": "agreed with the developer", "the developer said". Commit author fields and copyright notices are exempt.

## Engineering rules

These rules come from `PROJECT.md` and `PHASE0.md`; those files hold the full reasoning.

- Prefer simple implementations, existing libraries and small verifiable changes. Do not build a general database abstraction, transport framework, command-history or undo framework, or any framework for hypothetical requirements.
- Phase 0 code is disposable. Do not build the production application inside the Phase 0 harness.
- The native executable is Rust. Product logic (queries, result handling, rendering, editing, schema and ontology operations, visualisation configuration) lives in the browser application.
- Reuse upstream Relate server implementations. Do not fork or modify Relate, implement a database wire protocol, or launch `relate serve` as a subprocess for embedded hosting. Pin the Relate engine and server crates to the same upstream revision.
- HTTP and Bolt share one implementation of every application feature. Transport differences stay in small transport-specific adapters.
- Documented Relate behaviour is authoritative. When Relate behaves differently from its documentation, reproduce the difference with the smallest client or CLI example, record it, and raise it with the developer before writing a workaround.
- Mutation and schema tests and experiments run only against disposable databases, never against a user's existing database.
- A presentation change never silently creates a sidecar file or ontology metadata. The user chooses the destination.
- Native listeners bind to loopback by default. Loopback binding does not protect a browser-reachable service, so hosted database access and native filesystem operations need session and request protection. The remote proxy must not become an open network proxy.
- The project is Apache-2.0. Check the licence of every dependency and of any copied code before adding it, and keep required licence and notice files.

## Branching and pull requests

Work from a worktree on a fresh branch. Every task (feature, fix, docs, config) starts with:

```sh
git worktree add <dir> -b <branch> origin/main
```

or the appropriate base branch for a stacked change. Make the changes, commit and open the PR from that worktree. The main checkout stays on `main` with no working diff and no task branch; use it only for reading and coordination.

## Agent process rules

These govern how an agent works, independent of the code it writes.

**Permission blocks end the line of work.** When a permission classifier or guard (auto mode, a hook, a worktree git guard) denies a tool call, stop that line of work and report the block to the developer for a decision. Do not route the same action through another mechanism, such as a synthetic commit, a wrapper tool or a subagent, to get past the guard. The denial is a request for a human decision.

**Keep progressing while work is unfinished.** Do not end a turn on a stated next step that was not taken ("merging next"), and do not leave a PR waiting between turns. Take the step: run the merge sequence, dispatch the rebase or fix worker, mark the PR ready when it meets the bar. When blocked on CI or a background worker, arm a wake-up before ending the turn (a scheduled check, or a watcher on `gh pr checks`) so the work resumes without a human prompt. Check for merge conflicts early, before the CI matrix finishes, with `gh pr view <PR> --json mergeable,mergeStateStatus` or a test merge against `origin/main`.

**Run every long-running command in a timebox.** A gate, test suite, benchmark or watcher loop gets an explicit abort budget chosen before launch: `timeout <N>` around the command, or a deadline check inside the loop. A budget that fires (exit status 124, a cutoff stamp) is a failure to investigate as a deadlock, a hang or a wrongly sized run. Do not wait it out. A suite that can block indefinitely occupies a runner or a shared machine instead of failing; the timebox turns a deadlock into a reported failure.
