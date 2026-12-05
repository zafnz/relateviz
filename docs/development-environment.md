# Development environment

## Build on the host

Install these tools to develop the native executable and browser application.

| Tool | What to install |
| --- | --- |
| Git | The Git client for your platform. |
| Rust and Cargo | Install [rustup](https://rustup.rs/). In the checkout, rustup selects the toolchain from [rust-toolchain.toml](../rust-toolchain.toml). |
| Native compiler and linker | On macOS, install the Xcode Command Line Tools. On Ubuntu, install `build-essential`. |
| Node.js and npm | Use Node.js 26 with its bundled npm for the browser application. |

The first Phase 0 build will establish whether native dependencies also require
Python 3 or `pkg-config` on a clean host. The container currently includes both.
Build and test commands will be added here once the prototype has them.

Cargo will fetch the Relate engine and server crates from the same upstream
revision. Cargo and npm lockfiles will be committed with their manifests. The
standalone Relate CLI is optional and used for reference experiments. The
[Phase 0 fixture instructions](../phase0/PHASE0.md#32-store-variants) give the
release and checkout-local installation options.

## Contributing

Development is AI-driven. The devcontainer includes Claude Code and Codex.
See [AGENTS.md](../AGENTS.md) for the project workflow.

Contributors sign every commit with GPG or SSH. Register the signing key with
GitHub and enable signing in Git. For GPG, substitute your signing key ID for
`YOUR_KEY_ID` below.

```sh
git config --global user.signingkey YOUR_KEY_ID
git config --global commit.gpgsign true
```

For SSH, configure:

```sh
git config --global gpg.format ssh
git config --global user.signingkey ~/.ssh/id_ed25519.pub
git config --global commit.gpgsign true
```

For local SSH signature verification, list the public key in an allowed-signers
file and set `gpg.ssh.allowedSignersFile` to its path. Git can then report a
good signature with `git log --format='%h %G? %s'`.

The GitHub CLI is optional. If you use it for pull requests, authenticate with
`gh auth login` when you need it.

## Optional devcontainer

Start Docker, open the checkout in VS Code with the Dev Containers extension
and choose **Dev Containers: Reopen in Container**. The image supplies the
build tools, GitHub CLI, Claude Code and Codex. On creation, rustup installs
the repository toolchain and makes it the default, so Cargo also works outside
the checkout. Use the same project commands as on the host.

### Agents and session history

Launch `claude` or `codex` in the container and sign in on first use. The image
also requests their VS Code extensions. Each agent's settings and sessions
live in a Docker volume for this workspace.

| Agent | Named volume | Container directory |
| --- | --- | --- |
| Claude Code | `claude-config-${devcontainerId}` | `/home/vscode/.claude` |
| Codex | `codex-config-${devcontainerId}` | `/home/vscode/.codex` |

An ordinary rebuild of the same workspace reattaches these volumes.
`CLAUDE_CONFIG_DIR` points Claude Code at its mounted directory. Additional
agents can use the same image-and-volume arrangement.

On each start, the container runs `relate skill install` if it finds the CLI
on its own `PATH` or at `./bin/linux/relate`. This picks up newly installed
agents. With the CLI absent, startup skips this step.

### Build output and ports

The container sets `CARGO_TARGET_DIR` to `/home/vscode/.cache/cargo-target`.
Linux builds write there, off the bind mount, while native macOS builds use
the workspace's usual `target/`. Container worktrees share the Cargo cache
and concurrent builds may wait on its lock. A rebuild discards this cache.

VS Code forwards ports 8080 (RelateViz UI), 7474 (reference HTTP) and 7687
(reference Bolt) from container loopback. Phase 0 check L02 separately
exercises port remapping on a real Remote SSH host.

### Signing in the container

VS Code can copy the host Git configuration and forward the SSH or GPG agent.
For SSH signing, load the key into the host agent and set `user.signingkey`
to the literal public key (`key::ssh-ed25519 AAAA...`) if the host key file
path is unavailable inside the container.

### Local attach script

To adjust the container for your own host, put an executable script at
`.devcontainer/post-attach.local.sh`. Git ignores it. VS Code runs it each
time it attaches to the container, including after a window reload, so keep it
quick and safe to run repeatedly. A workaround for your own signing setup is a
typical use.

### Sharing a worktree

When you want to use the same linked worktree from the host and the container,
use Git 2.48 or later on both sides. From the main checkout, before creating
the worktree, run:

```sh
git config --local worktree.useRelativePaths true
```

Keep the worktree under `.worktrees/` so both environments see the same layout.
Creating the first relative worktree enables a repository extension that older
Git clients cannot read. A checkout used entirely on one side can use Git's
default worktree paths.

The rationale for these choices is in [ADR-0001](adr/0001-development-environment.md).
