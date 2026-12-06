---
type: adr
area: persistence
date: 2026-12-05
name: 0014-sidecar-files
status: proposed
tags:
  - sidecar
  - filesystem
  - security
title: Give the browser access to one sidecar file and never replace it unsafely
---

# ADR-0014 — Give the browser access to one sidecar file and never replace it unsafely

> **Deferred to V4.** This design is not needed for V2 and is being further investigated in [issue #18](https://github.com/zafnz/relateviz/issues/18).

## Context

A sidecar is a JSON file of visualisation settings that lives outside the
database ([ADR-0013](0013-visualisation-persistence.md)). The native host
reads and writes it on behalf of the browser application, which makes it
the one place where a browser request touches the local filesystem.
`docs/PROJECT.md` requires that access to be narrowly scoped.

Phase 0 built this and found one surprise: replacing a file atomically, by
writing a temporary file and renaming it, needs only permission on the
directory, so it silently replaces a file the user had marked read-only
(S01 in [RESULTS.md](../../investigations/phase0/RESULTS.md)).

## Decision

**One file per run.** The sidecar path is fixed when the process starts:
the file named by `--ui-format`, or otherwise the file adjacent to the
local store, named `<store>.relateviz.json` for both file and directory
stores. A `:memory:` database and a remote target have no adjacent file and
have a sidecar only with `--ui-format`. The native endpoint reads and
writes that file only. A browser request cannot name a path, and any path
it supplies is ignored.

**Nothing is created until saved.** A missing sidecar is reported as
absent. It is not created at startup, and an explicitly selected file that
does not exist is created only by the first save.

**Loading.** A file that is not valid JSON is reported as malformed and is
not treated as absent.

**Saving.** A save writes a temporary file in the same directory and
renames it over the target. It is refused, leaving the existing file
untouched, when:

- the existing file is malformed;
- the existing file is marked read-only;
- the directory cannot be written.

Each refusal tells the user why. Sidecar access needs the session token
([ADR-0007](0007-session-authentication.md)) and never causes a database
write, so it works the same for read-only stores.

## Alternatives

- **Let the browser choose the path.** That is a general file read and
  write endpoint on a local port.
- **Write the file in place.** A crash or full disk during the write would
  leave a truncated file.
- **Overwrite a malformed file on save.** The file may be a hand-edited
  configuration with a typing mistake, and saving would destroy it.
- **Honour only directory permissions.** This is what a rename does
  natively, and is the surprise described above.
- **A native file dialog.** It would add a platform user-interface
  dependency to an executable that otherwise has none.

## Consequences

The filesystem exposure is one known file, and a failed save never costs
the user their existing settings. A user who wants a different file
restarts with `--ui-format`, or uses import and export in the browser.

A user must fix or remove a malformed sidecar by hand before saving to it.
The application can still work in memory or export.

What "marked read-only" means differs between platforms, and some bind
mounts ignore permission bits. The check needs testing on each supported
platform ([ADR-0017](0017-supported-platforms.md)).

A sidecar next to a database follows it only if the user moves both.

## Verification

Phase 0 S01 passed on Linux. In V4, on each supported platform:

1. A missing adjacent file is reported absent and does not exist after the
   process exits without a save.
2. A save changes only the sidecar; entity counts are unchanged, also with
   `--read-only`.
3. A malformed file, a read-only file in a writable directory, and an
   unwritable directory each refuse the save and leave the file
   byte-for-byte unchanged.
4. A request carrying another path reads and writes only the configured
   file, and a request without the session token is refused.
5. A directory store uses the sibling file, and `--ui-format` works with a
   remote target.
