# Architecture decision records

How to write, number and maintain the records in `docs/adr/`.

## When to write one

Write an ADR before implementing a decision about architecture, public
behaviour, persistence, security, a major dependency or the supported
development environment.

Stylistic or trivially reversible edits, routine implementation and
maintenance, and exploratory experiments need no ADR. Findings from an
experiment go in `investigations/`; a decision arising from them goes in an
ADR.

## Status

Status lives in the frontmatter `status:` key.

| Status | Meaning |
| --- | --- |
| `proposed` | Under discussion. Revise the ADR as evidence and discussion develop. |
| `accepted` | Agreed by the maintainers. |
| `superseded` | Replaced by a later accepted ADR. |
| `withdrawn` | Abandoned without a replacement. `status_note` says why. |

An ADR starts `proposed`. Set it to `accepted` only when the maintainers
have agreed; an author does not accept their own proposal.

- **Landing with its implementation.** An ADR in the same pull request as
  the implementation it governs lands `accepted`. The review of that pull
  request is the agreement.
- **Landing alone.** An ADR that merges ahead of its implementation may
  land `proposed`. The implementation must not merge until the ADR is
  `accepted`.

### Changing an accepted decision

An accepted ADR is immutable. To change the decision, write a new ADR that
says what changed and why.

- The new ADR names the ADR it replaces under `SUPERSEDES`.
- Once the new ADR is accepted, set the old one's `status` to `superseded`.
  If only part of it is replaced, say so in `status_note`, naming the
  sections affected; the rest stays authoritative.
- Add the new ADR to a `## Later references` section at the end of the old
  one.

`status`, `status_note` and `Later references` are the only parts of an
accepted ADR that change. Do not rewrite its reasoning to match the current
architecture, and never delete an ADR or reuse its number.

## Filename and body shape

- A new ADR is `docs/adr/DRAFT-short-kebab-slug.md` until it has a number.
- A numbered ADR is `docs/adr/NNNN-short-kebab-slug.md`. The number has four
  digits and is never reused.
- One decision per file.
- Cite another ADR as a link: `[ADR-NNNN](./NNNN-slug.md)`.

```markdown
---
type: adr
area: web
claim: <40-hex SHA of the claim commit>
date: YYYY-MM-DD
name: NNNN-short-kebab-slug
status: proposed
status_note: in part by [ADR-NNNN](./NNNN-slug.md)
tags:
  - transport
  - bolt
title: The decision in one line
REFERENCES:
  - "[[adr/NNNN-slug]]"
SUPERSEDES:
  - "[[adr/NNNN-slug]]"
---

# ADR-NNNN — The decision in one line

## Context

## Decision

## Alternatives considered

## Consequences
```

- `area` is one of those already in use: `infra`, `native`, `web`,
  `security`, `persistence`, `release`.
- `name` is the filename without `.md`, and `title` matches the heading.
- `claim` is absent from a draft; see [Minting a number](#minting-a-number).
- `status_note`, `REFERENCES` and `SUPERSEDES` are optional. `REFERENCES`
  lists the ADRs this one builds on.

Keep the sections in the order shown. Each entry under Alternatives
considered ends with the reason it was rejected.

## Writing guidance

An ADR records architecture and principles: the why and the shape of the
decision, not the implementation. Keep out:

- Code snippets, pseudo-code and configuration dumps. Name the surface or
  mechanism instead of quoting it.
- File and line inventories of what changed. The diff is the record of that.
- Step-by-step history of how the change was built or reviewed.

A newly written ADR has a line budget, checked with
`wc -l docs/adr/NNNN-*.md`: aim for 80 lines or fewer, and never exceed 150.
Over the ceiling, cut detail, such as long analyses of alternatives, restated
context and implementation asides. Never split one decision into two ADRs to
fit the budget. The budget applies to new ADRs only; earlier ADRs above the
ceiling stand as they are.

## Minting a number

Numbers come from a ledger branch, never from listing `docs/adr/`
([ADR-0022](adr/0022-adr-number-ledger.md)). Minting claims the next number
with a signed commit pushed to that branch, and the claim commit recorded in
the ADR is the proof that the number is its own.

**Mint last.** Claim the number as the final step before the pull request
merges, when the ADR has been reviewed and nothing else is outstanding. A
number claimed and then not used is lost.

1. Run `node scripts/adr-mint.mjs`. It prints the number, then the claim
   commit. It needs push access to the repository and working commit
   signing; a contributor working from a fork asks a maintainer to claim.
2. Rename the file to `docs/adr/<number>-<slug>.md`.
3. Put the number in the frontmatter `name` and in the heading, and add
   `claim: <commit>` to the frontmatter.
4. Update every link to the draft.
5. Run `node scripts/check-adr-numbers.mjs --base origin/main`.

### Pull requests with a draft

A pull request may carry a `DRAFT-` file so that the ADR can be reviewed on
GitHub. The `ADR numbers` check fails for as long as it does. That failure
is expected: it is what stops a draft from merging.

An agent about to open a pull request containing a draft ADR asks the
developer whether to leave it as a draft. Do not mint a number only to make
the check pass.

The check also fails when two ADRs share a number, or when a new ADR has no
claim, a claim that is not on the ledger, or a claim for a different number.
