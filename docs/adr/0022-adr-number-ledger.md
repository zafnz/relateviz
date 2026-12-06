---
type: adr
area: infra
date: 2026-12-06
name: 0022-adr-number-ledger
status: accepted
claim: 2e1d3370966857262279e24b723f51e266b62f61
tags:
  - adr-process
  - ci
title: Claim ADR numbers from a ledger branch
---

# ADR-0022 — Claim ADR numbers from a ledger branch

## Context

`AGENTS.md` told authors to give an ADR the next sequential number. Each
author found it from their own checkout, by listing `docs/adr/`. With
several agents working at once on separate branches, two take the same
number from the same `main`. This happened in December 2026: two
concurrent branches each began an ADR-0019, and one noticed the other
only by chance and moved to 0020 and 0021.

A CI check that compares a pull request with `main` does not prevent
this. It is right only when it runs, and merging one pull request does
not re-run the checks of the others. Two pull requests that each pass
against `main` can merge one after the other and collide. Requiring every
branch to be up to date with `main` before merging closes the gap, but it
re-runs every check after every merge, for the sake of a numbering rule.
GitHub's merge queue is not available to a repository owned by a personal
account.

Upstream Relate met the same problem and solved it with a ledger branch
and a proof of claim (its ADR-0300 and ADR-0301, in
`github.com/relatedb/relate`, `docs/adr/`). This decision follows that
design, at this project's scale.

## Decision

**Ledger.** A branch named `ADR-NUMBER-MINT-DO-NOT-DELETE` holds one
file, `NEXT`, containing the next unclaimed number. Each commit on the
branch claims one number, with the subject `claim NNNN`. It is never
force-pushed or deleted.

**Claiming.** `node scripts/adr-mint.mjs` claims a number. It takes the
largest of `NEXT`, one more than the highest number on `main`, and the
first minted number, 0022. It commits a `NEXT` one higher, signed, as a
child of the ledger's tip, and pushes that commit to the ledger without
force. Git updates a branch atomically, so if another author claimed
first, the push is rejected and the script fetches and tries again. It
prints the claimed number and the claim commit. The script touches no
working tree or index.

An ADR is drafted without a number, as `docs/adr/DRAFT-<slug>.md`. Its
author claims a number only when the ADR is ready for review and goes into
a pull request, renames the file `docs/adr/<number>-<slug>.md`, and records
the claim commit in the frontmatter as `claim:`. Claiming late keeps
numbers in the order ADRs reach review, and spends none on drafts that are
abandoned.

**Checking.** `node scripts/check-adr-numbers.mjs` fails when two files
in `docs/adr/` share a number. Given a base revision, it also fails for
an ADR added or renamed since then, numbered 0022 or above, whose
`claim:` is missing, is not a commit on the ledger, or claimed a
different number, and for an added `DRAFT-` file, so a draft cannot
merge. CI runs it on every pull request, against the pull
request's base, and on every push to `main`.

A claim on the ledger stays valid whatever merges later, so a check that
passed does not go stale. Uniqueness is settled when the number is
claimed, not when the pull request merges.

**Earlier numbers.** ADRs numbered below 0022 need no claim. ADR-0019,
ADR-0020 and ADR-0021 were taken on unmerged branches before the ledger
existed; the floor keeps the ledger from claiming them again.

## Alternatives

- **A CI check against `main` only.** It catches a collision only after
  the first of the two pull requests has merged, and only on the second
  if its checks run again.
- **Also check the ADRs added by other open pull requests.** The second
  pull request to claim a number would fail at once. It still misses a
  collision between pull requests whose checks ran before the other
  existed, and it depends on the pull requests being open on GitHub, not
  on branches still being written.
- **Require branches to be up to date, or a merge queue.** Every check
  re-runs after every merge to protect one rule, and the merge queue is
  not available here.
- **Renumber at merge time.** The number would change after review, and
  after links and text that cite it.
- **One branch per claimed number.** Branch creation is also atomic, but
  it leaves one long-lived branch per ADR.

## Consequences

Claiming a number needs push access to the repository. A contributor
working from a fork asks a maintainer to claim one.

A claimed number that is never used is lost. ADR numbers are never
reused, so a gap is harmless.

Renumbering an ADR means claiming a new number and updating its `claim:`.

The repository accepts only signed commits, so the claim commit is
signed with the author's configured key, like any other commit.

A push directly to `main` is checked after it lands, not before. The
check runs the copy of the script in the pull request, so it guards
against mistakes, not against someone set on bypassing it.

The ledger branch should be protected by a ruleset that blocks deletion
and force pushes. Setting that up is a repository setting, done by a
maintainer.

## Verification

1. Five concurrent runs of the mint script against one repository each
   claim a different number, and the ledger records five signed claims.
2. The check fails for a new ADR with no claim, with a commit that is not
   on the ledger, with a claim for a different number, and for a new
   `DRAFT-` file, and passes for a valid claim.
3. The check fails when two ADRs share a number, with or without a base
   revision.
4. This ADR's own `claim:` passes the check in CI.
