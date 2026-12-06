# RelateViz development container for native builds and agent-driven development.

# The devcontainers base image ships a current git (2.48 or later is needed for
# relative worktree paths) and the `vscode` user with passwordless sudo.
FROM mcr.microsoft.com/devcontainers/base:noble@sha256:88171bb581e19bbb45db77a16a3a5475e2f9ddce025b044c2e5a69a6a1e24fa1

ARG USERNAME=vscode
ARG NODE_MAJOR=26
ARG CLAUDE_CODE_VERSION=2.1.337
ARG CODEX_VERSION=0.174.0

# Native build tools, image provisioning and support for signed commits.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      build-essential pkg-config python3 \
      ca-certificates curl jq gnupg2 openssh-client \
 && rm -rf /var/lib/apt/lists/*

# Node.js from NodeSource, and the GitHub CLI from GitHub's apt repository.
RUN curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
      -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends nodejs gh \
 && rm -rf /var/lib/apt/lists/*

# cargo-about and cargo-deny for the third-party notices (ADR-0016), from their
# release binaries, checked against the published checksums. Keep the versions
# in step with .github/workflows/ci.yml.
ARG CARGO_ABOUT_VERSION=0.9.3
ARG CARGO_DENY_VERSION=0.22.3
RUN set -e; arch="$(uname -m)"; tmp="$(mktemp -d)"; cd "$tmp"; \
    for tool in "cargo-about ${CARGO_ABOUT_VERSION}" "cargo-deny ${CARGO_DENY_VERSION}"; do \
      set -- $tool; \
      name="$1-$2-${arch}-unknown-linux-musl"; \
      base="https://github.com/EmbarkStudios/$1/releases/download/$2"; \
      curl -fsSLO "$base/$name.tar.gz"; \
      curl -fsSL "$base/$name.tar.gz.sha256" | awk -v f="$name.tar.gz" '{print $1 "  " f}' | sha256sum -c -; \
      tar xzf "$name.tar.gz"; \
      install -m 0755 "$name/$1" /usr/local/bin/; \
    done; \
    cd /; rm -rf "$tmp"

# GitHub SSH host keys, so the first push does not stop at a host-key prompt.
RUN curl -fsSL https://api.github.com/meta \
      | jq -r '.ssh_keys[] | "github.com " + .' > /etc/ssh/ssh_known_hosts

# Mount points for the agent config volumes, created here so new volumes start
# out owned by the user rather than root.
RUN mkdir -p /home/${USERNAME}/.claude /home/${USERNAME}/.codex \
 && chown ${USERNAME}:${USERNAME} /home/${USERNAME}/.claude /home/${USERNAME}/.codex

USER ${USERNAME}

# Keep Linux build output off the bind-mounted checkout.
ENV NPM_CONFIG_PREFIX=/home/${USERNAME}/.npm-global \
    CARGO_TARGET_DIR=/home/${USERNAME}/.cache/cargo-target \
    PATH=/home/${USERNAME}/.local/bin:/home/${USERNAME}/.cargo/bin:/home/${USERNAME}/.npm-global/bin:${PATH}

# rustup only; postCreateCommand installs the toolchain from rust-toolchain.toml
# and makes it the default.
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
      | sh -s -- -y --no-modify-path --default-toolchain none --profile minimal

# Claude Code, native installer. It updates itself from this starting version.
RUN curl -fsSL https://claude.ai/install.sh | bash -s "${CLAUDE_CODE_VERSION}" \
 && claude --version

RUN npm install -g "@openai/codex@${CODEX_VERSION}" \
 && codex --version \
 && npm cache clean --force
