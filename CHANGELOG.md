# Changelog

All notable changes to RelateViz are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Open a local database from the command line (`.rl` file, store directory or `:memory:`), with `--read-only`, `--write` and
  `--create`, and serve it to the browser through the one UI port over HTTP and Bolt.
- A connection screen for direct HTTP and Bolt connections, prefilled from a database URL given on the command line.
- Run Cypher statements and show their results as text.

## [0.0.0] — 2026-12-05

Initial project creation.
