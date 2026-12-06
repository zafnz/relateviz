---
type: adr
area: web
date: 2026-12-06
name: 0019-web-lint-and-test
status: accepted
tags:
  - frontend
  - build
  - testing
title: Lint the browser application with oxlint and test it with Vitest
---

# ADR-0019 — Lint the browser application with oxlint and test it with Vitest

## Context

[ADR-0005](0005-browser-application-toolchain.md) chose strict TypeScript 7,
Vite and React for the browser application, and left the linter and the test
runner open. It recorded two constraints on them:

- Mistakes in the dependencies of React effects are a known source of bugs,
  and the linter needs to check them.
- TypeScript 7 does not offer the programming interface that many tools
  built on earlier compilers use, which narrows the choice of linter.

Product logic in `web/src/core/` must not import React
([ADR-0018](0018-repository-layout.md)), and one of ADR-0005's verification
items checks that.

A throwaway comparison in December 2026, in the development container, ran
each candidate on the same planted mistakes: a hook called conditionally, an
effect missing a dependency, a promise left unhandled from a local
function, and one left unhandled from a browser API
(`navigator.clipboard.writeText`) whose type comes from the compiler's DOM
library. The versions were Vite 8.4, TypeScript 7.0.2, oxlint 1.96 with
oxlint-tsgolint 7.0.2009, Biome 2.6.10, ESLint 10.16 and typescript-eslint
8.74. The code was disposable and is not kept.

| | Conditional hook | Missing effect dependency | Unhandled local promise | Unhandled DOM promise |
| --- | --- | --- | --- | --- |
| oxlint, type-aware | caught | caught | caught | caught |
| Biome | caught | caught | caught (experimental rule) | missed |
| ESLint with typescript-eslint | did not install | | | |

- Vite's own React and TypeScript template now sets up oxlint, not ESLint.
- oxlint's type-aware rules run through oxlint-tsgolint, which is built on
  the TypeScript 7 compiler and reads the project's own configuration. Its
  floating-promise rule caught the DOM case because it uses the compiler's
  types.
- typescript-eslint 8.74 declares support for TypeScript below 6.1, so npm
  refused to install it beside TypeScript 7.
- Biome infers types itself rather than asking the compiler. Its
  floating-promise rule is in its experimental group, and missed the
  promise whose type comes from the DOM library.
- oxlint's `no-restricted-imports` rule, scoped to `src/core/**`, reported a
  React import there.
- Vitest 5.1 shares Vite's configuration and transform, ran a TypeScript
  test of a `core/` module with no extra configuration, and needs no
  browser for logic that does not touch the DOM.

All four packages are MIT-licensed. None ships in the executable.

## Decision

**Linter.** The browser application is linted with oxlint, with type-aware
rules enabled through oxlint-tsgolint. Its configuration is
`web/.oxlintrc.json`, and it includes at least:

- the correctness and suspicious categories as errors;
- React's rules of hooks and exhaustive effect dependencies, as errors;
- the floating-promise and misused-promise rules, as errors;
- a `no-restricted-imports` override that forbids React and UI modules in
  `src/core/`.

`npm run lint` fails on any warning. Rules are turned off only where they
do not apply to the toolchain, such as the old requirement for `React` to
be in scope for JSX.

**Test runner.** Tests of the browser application run with Vitest. A test
sits beside the module it tests, named `*.test.ts`, and runs in Node.js.
Which tests need a real browser, such as those of components, the
transport adapters and the running application, and how they run, is not
decided here.

**CI.** CI runs the linter, the tests and the build for every change.

## Alternatives

- **ESLint with typescript-eslint.** The established choice, with the
  official React hooks plugin. It does not install beside TypeScript 7.
  Running it would mean also installing TypeScript 6 for the linter, so
  that the code is checked by one compiler and linted with the types of
  another.
- **Biome.** A single tool for linting and formatting, with its own hooks
  rules. Its type-aware rules use its own inference, which missed a case the
  compiler's types catch, and the rule that matters most here is still
  experimental.
- **No linter, relying on the compiler.** The compiler does not check the
  rules of hooks or effect dependencies, which ADR-0005 asks the linter to
  check.
- **Jest.** It needs its own transform configuration for TypeScript and
  ES modules, where Vitest reuses Vite's.
- **Node's built-in test runner.** No dependency, but it runs TypeScript only
  by stripping types, and does not share Vite's module resolution or
  configuration.

## Consequences

The web application has four more development dependencies. They do not
ship, so they do not appear in `THIRDPARTY-NOTICES.md`.

oxlint-tsgolint installs a native binary for the installing platform, like
the bundler and the compiler ([ADR-0018](0018-repository-layout.md)).

oxlint implements ESLint's rules itself, so a rule or plugin that exists
only for ESLint is not available. A rule that oxlint lacks is either done
without or raised as its own decision.

The type-aware rules depend on oxlint-tsgolint keeping pace with
TypeScript. An upgrade of TypeScript waits for a matching release of it.

No formatter is chosen for the web code here.

## Verification

1. `npm --prefix web run lint` reports a hook called conditionally, an
   effect with a missing dependency and an unhandled promise, each as an
   error that fails the command.
2. The same command fails on an import of React in `web/src/core/`.
3. `npm --prefix web test` runs the tests beside the modules in `src/` and
   fails on a failing test.
4. CI runs the lint, the tests and the build, and fails when any of them
   fails.
