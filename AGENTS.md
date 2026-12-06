# AGENTS.md

Instructions for AI agents developing RelateViz. This is the repository's agent instruction file; a `CLAUDE.md`, if present, only imports it.

## Project

RelateViz is a browser-based graph explorer and editor for the Relate graph database. It ships as a single native executable, written in Rust, that serves a JavaScript or TypeScript web application and can open a local Relate database. A database URL prefills the browser’s direct connection screen. The same web application also runs as static files connecting directly to a Relate server.

Phase 0 (technical feasibility) is complete; its frozen prototype and findings are under `investigations/phase0/`. V2 is under way, in the stages listed under V2 in `docs/PROJECT.md`; each stage is a GitHub milestone.

Repository layout ([ADR-0018](docs/adr/0018-repository-layout.md)):

- `native/`: the Rust crate that builds the `relateviz` executable. The root `Cargo.toml` is a workspace whose only member is `native`.
- `web/`: the browser application (TypeScript, Vite, React). `web/src/core/` holds product logic and imports no React; `web/src/ui/` holds the React components. Tests sit beside their modules as `*.test.ts`.
- `investigations/`: experiments and their evidence. `investigations/phase0/` holds the Phase 0 plan, results and frozen prototype; `investigations/<issue>-<slug>/` holds one investigation each, as a standalone Cargo package with an empty `[workspace]` table.
- `docs/`: specification, documentation and ADRs.

Build and test commands, run from the repository root (see `docs/development-environment.md`):

- `npm --prefix web ci && npm --prefix web run build && cargo build`: build the web application, then the `relateviz` executable that embeds `web/dist/`. `cargo build`, `check`, `clippy` and `test` fail until `web/dist/` exists.
- `npm --prefix web run lint`, `npm --prefix web test`, `cargo fmt --all --check`, `cargo clippy --all-targets -- -D warnings`, `cargo test`: the checks CI runs.
- `cargo deny --exclude-dev check licenses && node scripts/notices.mjs`: after any dependency change, check licences and regenerate `THIRDPARTY-NOTICES.md` (never edit it by hand).

Commands for the frozen Phase 0 prototype, run from `investigations/phase0/` (see `investigations/phase0/README.md`):

- `(cd web && npm ci) && cargo build`: fetch the pinned browser driver, then build the prototype `relateviz-phase0` binary with the test page embedded.
- `scripts/make-fixtures.sh`: recreate the disposable fixture stores in `investigations/phase0/phase0-work/` with the reference CLI.
- `NODE_PATH=<playwright>/node_modules timeout 1200 node scripts/browser-checks.js [scenario ...]`: integration checks; write `evidence/`. Playwright is a throwaway install, not a dependency; see `investigations/phase0/README.md`.

## Documentation to read

Read the documents that cover an area before changing it.

- `docs/PROJECT.md`: product specification. Covers intent, architecture, operating modes, CLI, visualisation configuration, the V2–V5 plan and non-goals. Read it before any task.
- `investigations/phase0/PHASE0.md`: Phase 0 experiment plan, test IDs, fixtures, priorities and exit criteria.
- `docs/WISHLIST.md`: feature inventory grouped by version. A feature listed under a later version is out of scope for the current one.
- `investigations/phase0/RESULTS.md`: Phase 0 outcomes and the recommended V2 architecture.
- `docs/development-environment.md`: required and optional development tools, commit signing, and the development container.
- `docs/`: end-user and developer documentation.
- `docs/adr/`: architecture decision records.

Do not edit `docs/PROJECT.md` to absorb findings or implementation choices. Instead, raise specification changes with the developer as proposals for the maintainers. When code and documentation disagree, report the disagreement rather than silently changing either.

## Documentation rules

Each kind of information has one home, chosen by who reads it:

| Location | Reader | Holds |
| --- | --- | --- |
| `README.md` | End users | What RelateViz is and how to install, run and use it, at a high level. |
| `docs/` | End users or developers; one audience per document | How to use RelateViz, or how to build and work on it. States what to do, not why. |
| `docs/adr/` | Anyone asking why | Decisions with their context, alternatives, reasoning and history. |
| `investigations/` | Anyone checking the evidence behind a decision | Experiment plans, harness code, evidence and findings. Decisions arising from them go in ADRs. |
| `AGENTS.md` (this file) | AI agents | What most agents need on most tasks, such as layout, commands, conventions and rules, and where to find everything else. |
| Code and script comments | Someone changing that code | What the code does. A reason only when the code would otherwise look wrong; link the ADR if there is one. |

`docs/PROJECT.md`, `docs/WISHLIST.md` and `investigations/phase0/` hold the specification and plans; see [Documentation to read](#documentation-to-read).

Before adding to a document, decide who reads it and what they need. Write to that reader's level, not to the deepest passage already there. An existing passage of implementation detail is not a pattern to follow: one justified exception does not make the document a place for more. If something you want to add does not fit the reader, put it where it does.

Keep reasoning, justification, alternatives and history in ADRs. Other documents state the outcome and, where a reader may want the reason, link the ADR. Keep library names, version numbers and internal wiring out of end-user documents unless the user has to act on them.

State each fact in one place and link to it from elsewhere. Pinned versions live in the files that pin them, such as `rust-toolchain.toml` and `.devcontainer/Dockerfile`; documents name the file rather than repeat the number. Repeat a fact only when nearly every reader of the second place needs it, such as the repository layout in this file, and update every copy in the same change.

Keep `README.md` short. Document only the environment variables users set semi-regularly or use to override preferences globally, not every one. Do not list every missing feature, edge case or sharp edge there; an ADR, a code comment or another document may be the only record of one.

When a document already contains material that belongs elsewhere, do not extend it. Mention it to the developer as a candidate to move.

`AGENTS.md` is written by AI. Keep it current when a document, convention or command is added, and keep it short: what most tasks need, plus pointers.

Write in British English (visualisation, licence, behaviour). Keep names from outside the project spelled as their owners spell them, such as `db.schema.visualization` or a library's API.

Do not name individuals in documentation, comments, ADRs or PR descriptions. When recording who agreed to a decision, credit the maintainers, for example "agreed with the maintainers, December 2026". Elsewhere, describe people by whatever role fits, such as users, developers or contributors. Commit metadata and copyright notices are exempt.

## Architecture decisions

Before changing architecture, public behaviour, persistence, security, major dependencies or the supported development environment, search `docs/adr/` and read the relevant records. Follow accepted decisions and cite them in the PR.

New durable decisions require an ADR before implementation. Write it as `docs/adr/DRAFT-<slug>.md`, without a number. Do not claim a number until the ADR is ready for review and you are putting it in a pull request; then ([ADR-0022](docs/adr/0022-adr-number-ledger.md)):

1. Run `node scripts/adr-mint.mjs`. It prints the number and a claim commit.
2. Rename the file to `docs/adr/<number>-<slug>.md`, put the number in its `name` and title, add `claim: <commit>` to its frontmatter, and update any links to the draft.

Never pick a number by listing `docs/adr/`. CI rejects a new ADR without a valid claim, and rejects a `DRAFT-` file, so a draft cannot merge.

Use the existing YAML frontmatter conventions, and Context, Decision, Alternatives, Consequences and Verification sections. Keep each ADR focused on one decision. See [ADR-0001](docs/adr/0001-development-environment.md) for an example.

- **Proposed:** A decision under discussion. Revise the existing ADR as evidence emerges and discussions progress.
- **Accepted:** A decision explicitly agreed by the maintainers. An ADR may be accepted independently or alongside implementation. Implementation must not merge before its governing ADR is accepted.
- **Superseded:** A decision replaced by a subsequent accepted ADR.
- **Withdrawn:** A proposal abandoned without replacement. Record why.

Accepted ADRs are immutable. Changing an accepted decision requires a new ADR explaining what changed and why. Link the previous ADR from its replacement and update the original's `status` and `status_note` once the replacement is accepted. For partial supersession, identify the affected sections; the remainder stays authoritative.

Never delete, renumber or reuse ADR identifiers. Preserve historical reasoning rather than rewriting it to reflect current architecture.

When implementation or experimentation reveals a conflict with an accepted decision, present the evidence and proposed alternative to the developer. Obtain agreement before deviating from the decision. Agents may propose decisions but must not approve their own proposals.

Routine implementation, maintenance, reversible refactoring and exploratory experiments do not require ADRs. Experimental findings belong in experiment documentation; decisions arising from them belong in ADRs.

## Development environment

`docs/development-environment.md` lists the required and optional development tools and describes the development container. Keep `.devcontainer/` generic: do not add a developer's home-directory mounts, credentials or workarounds for their host setup. Host-specific adjustments belong in the developer's gitignored `.devcontainer/post-attach.local.sh`; do not create or edit it unless the developer asks.

Libraries come through the build: Cargo and npm fetch them, and a developer or CI installs nothing extra for them. Do not add a library that needs a system package (`apt`, `brew` or similar) to build or run; choose one that builds from source or bundles its native code, such as a `-sys` crate with a vendored or bundled feature. If a new required tool, meaning a toolchain or CLI that developers and CI must install, is unavoidable, raise it with the developer before adding it. Once agreed, add it to `.devcontainer/Dockerfile` with a pinned version and add it to the host tools in `docs/development-environment.md`, both in the same change, and tell the developer the container needs a rebuild.

Throwaway installs, such as a tool for a one-off investigation, depend on where the agent runs:

- Inside the development container, an agent may install a tool with `sudo apt-get`, `npm install -g` or similar. The install disappears on rebuild, so nothing in the project may depend on it. Anything the project needs goes in both `.devcontainer/Dockerfile` and `docs/development-environment.md`, as above.
- Outside the development container, ask the developer for explicit permission before installing any system-wide package, even one listed in `docs/development-environment.md`.

The agent is inside the development container when `/.dockerenv` exists and `CARGO_TARGET_DIR` is `/home/vscode/.cache/cargo-target`; the image sets that variable. Treat any other environment, including other containers, as outside.

Follow [ADR-0001](docs/adr/0001-development-environment.md) for host and container builds. The standalone Relate CLI stays optional; only the Phase 0 reference checks need it. Use the release named in [Phase 0 store variants](investigations/phase0/PHASE0.md#32-store-variants), which must match the revision of the embedded Relate crates, and update both in the same change.

## Engineering rules

Most of these rules come from `docs/PROJECT.md` and `investigations/phase0/PHASE0.md`; those files hold the full reasoning.

- Prefer simple implementations, existing libraries and small verifiable changes. Do not build a general database abstraction, transport framework, command-history or undo framework, or any framework for hypothetical requirements.
- RelateViz does not aim to be feature complete or to handle every case, especially in early versions. Leave a gap or a suboptimal behaviour rather than expanding scope to close it, and tell the developer about it. The maintainers decide whether it becomes a code comment noting the bug, an issue, or later work.
- Not every setting needs to be configurable. A configurable setting does not need both an environment variable and a CLI flag. Hardcode a setting as a named constant when it has not been decided to expose it to users.
- Phase 0 code is disposable. Do not build the production application inside the Phase 0 harness.
- The native executable is Rust. Product logic (queries, result handling, rendering, editing, schema and ontology operations, visualisation configuration) lives in the browser application.
- Reuse upstream Relate server implementations. Do not fork or modify Relate, implement a database wire protocol, or launch `relate serve` as a subprocess for embedded hosting. Pin the Relate engine and server crates to the same upstream revision.
- HTTP and Bolt share one implementation of every application feature. Transport differences stay in small transport-specific adapters.
- Documented Relate behaviour is authoritative. When Relate behaves differently from its documentation, reproduce the difference with the smallest client or CLI example, record it, and raise it with the developer before writing a workaround.
- Mutation and schema tests and experiments run only against disposable databases, never against a user's existing database.
- A presentation change never silently creates a sidecar file or ontology metadata. The user chooses the destination.
- Native listeners bind to loopback by default. Loopback binding does not protect a browser-reachable service, so hosted database access and native filesystem operations need session and request protection.
- The project is Apache-2.0. Check the licence of every dependency and of any copied code before adding it, and keep required licence and notice files.

## Branching and pull requests

When working interactively with the developer, keep the work local by default. Push a branch or open a pull request (including a draft PR) only when the developer explicitly authorises that action. If completing a task requires either action and permission has not been given, ask first and wait for an answer. A request to draft, implement, test or commit a change grants no permission to publish it.

Automated jobs, such as nightly cron jobs, may override this default through their own explicit instructions. Follow those instructions only within the scope of that job.

During initial infrastructure and framework setup, which lasts until the developer says it has ended, work directly in the main checkout so the developer can reopen and test that same directory in the devcontainer.

For subsequent tasks, work from a worktree on a fresh branch:

```sh
git worktree add .worktrees/<name> -b <branch> origin/main
```

or the appropriate base branch for a stacked change. Make changes and commits in that worktree. Use it for any explicitly authorised push or PR. The main checkout stays on `main` with no working diff and no task branch; use it only for reading and coordination.

Create worktrees under the gitignored `.worktrees/` directory so the container can see them. If the same linked worktree will be used on the host and in the container, see [Sharing a worktree](docs/development-environment.md#sharing-a-worktree).

### Issue references

GitHub closes an issue when a PR description or a commit message that reaches `main` contains a closing keyword (`close`, `fix`, `resolve` and their other forms, in any case) followed directly by the issue reference. Negation before the keyword is ignored, so "doesn't close #12", "won't fix #12" and "does not resolve #12" all close #12.

To say a change relates to an issue but leaves it open, put the issue number before the verb, or use no closing keyword:

- "Part of #12; the issue stays open for the remaining work."
- "#12 remains open: this covers only the store-open checks."
- "Leaves #12 open." / "Issue #12 is not closed by this change."

Use "Closes #12" only when the change completes the issue. Before requesting review, check `gh pr view <PR> --json closingIssuesReferences` lists only the issues the PR should close.

### Commit signing

Every commit must be signed with the committing developer's GPG or SSH key, configured through `commit.gpgsign`, `user.signingkey` and, for SSH keys, `gpg.format=ssh`. GitHub rejects pushes of unsigned or unverified commits to any branch of this repository. Unsigned commits are rejected:

- Never pass `--no-gpg-sign`, set `commit.gpgsign=false`, or bypass signing by any other means. If signing fails, for example because the signing agent is not forwarded into the container or the passphrase prompt is declined, stop and report the failure to the developer. Do not commit unsigned.
- Before pushing, check every commit on the branch with `git log --format='%h %G? %s' origin/main..HEAD`. Every line must show `G` (good signature) or `U` (good signature from a key of unknown validity). Do not push a branch that contains a commit with any other status; re-sign it with `git rebase --force-rebase --gpg-sign origin/main` (substitute the branch's base) or report it. SSH signatures show `G` only when `gpg.ssh.allowedSignersFile` lists the key; `docs/development-environment.md` describes the setup.
- Do not merge or approve a pull request that contains an unsigned commit.

## Agent process rules

These govern how an agent works, independent of the code it writes.

**Permission blocks end the line of work.** When a permission classifier or guard (auto mode, a hook, a worktree git guard) denies a tool call, stop that line of work and report the block to the developer for a decision. Do not route the same action through another mechanism, such as a synthetic commit, a wrapper tool or a subagent, to get past the guard. The denial is a request for a human decision.

**Never open issues in other repositories.** Do not create an issue in another repository, such as upstream Relate, even when one seems warranted. Advise the developer instead, with the evidence, and let them decide whether to file it.

**Keep progressing within the authorised scope.** Complete each authorised step and pause where the work needs the developer's permission. When a task includes managing a PR, check for merge conflicts early with `gh pr view <PR> --json mergeable,mergeStateStatus` or a test merge against `origin/main`. When waiting on CI or a background worker, arm a wake-up (or equivalent) so the authorised work resumes without a human prompt.

**Run every long-running command in a timebox.** A gate, test suite, benchmark or watcher loop gets an explicit abort budget chosen before launch: `timeout <N>` around the command, or a deadline check inside the loop. A budget that fires (exit status 124, a cutoff stamp) is a failure to investigate as a deadlock, a hang or a wrongly sized run. Do not wait it out. A suite that can block indefinitely occupies a runner or a shared machine instead of failing; the timebox turns a deadlock into a reported failure.
