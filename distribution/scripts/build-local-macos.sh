#!/bin/bash
# Run on the signing Mac. Each architecture has its own dependency tree and packaging directory.
set -euo pipefail
[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 && -z "${GITHUB_ACTIONS:-}" ]] || {
  echo "Run directly on an Apple silicon Mac with Rosetta." >&2
  exit 1
}
root="$(git rev-parse --show-toplevel)"
cd "$root"
sha="$(git rev-parse HEAD)"
version="$(node -p "require('./apps/desktop/package.json').version")"
base="$HOME/dsh-ci/local-releases/$sha"
node_root="${ZEROWALL_NODE_ROOT:-$HOME/dsh-ci/packaging/_tool/node/24.22.3}"
mkdir -p "$base"
export CI=1 DSH_CLIENT_TITLE="ZeroWall Science" DSH_CLIENT_VERSION="$version"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
export SDKROOT="$(xcrun --sdk macosx --show-sdk-path)"
export DSH_PACKAGING_CONFIG_DIR="${DSH_PACKAGING_CONFIG_DIR:-$HOME/.zerowallscience-signing}"
export DSH_PACKAGING_PRESET=production DSH_DESKTOP_AUTO_UPDATE_ENV=production
export DSH_DESKTOP_UPDATE_CHANNEL=latest DSH_DESKTOP_APP_ID=com.zerowallscience.desktop
export DSH_DESKTOP_PACKAGE_CACHE_DIR="${DSH_DESKTOP_PACKAGE_CACHE_DIR:-$HOME/dsh-ci/desktop-cache}"
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=6144}"

prepare_mac_checkout() (
  local arch="$1" tree="$base/source-$1"
  export TARGET="mac-$arch" PATH="$node_root/$arch/bin:$DEVELOPER_DIR/usr/bin:$PATH"
  [[ "$(node -p process.arch)" == "$arch" && "$(node -p process.versions.node)" == 24.22.3 ]]
  if [[ -d "$base/$TARGET" ]]; then
    node distribution/scripts/local-mac-release.mjs verify "$TARGET" "$sha"
    exit 0
  fi
  if [[ ! -d "$tree" ]]; then git worktree add --detach "$tree" "$sha"; fi
  cd "$tree"
  [[ "$(git rev-parse HEAD)" == "$sha" && -z "$(git status --porcelain)" ]] || {
    echo "Inspect the changed local checkout at $tree before continuing." >&2
    exit 1
  }
  if [[ ! -e "apps/desktop/.desktop-build/targets/$TARGET/artifacts/$TARGET-release.json" ]]; then
    pnpm install --frozen-lockfile --prefer-offline
    node distribution/scripts/restore-mcp-assets.mjs
    node distribution/scripts/sync-update-policy.mjs --check
    pnpm run zerowall:verify-formal
    node distribution/scripts/verify-upstream-plugins.mjs
    pnpm --filter @zerowall/dsh-plugin-ai-cloud exec vitest run test/project-tabs.spec.tsx test/account-host.spec.ts
    node distribution/plugins/dsh-plugin-skills/scripts/sync-registry.mjs --check
    pnpm --filter @zerowall/dsh-plugin-skills exec vitest run test/catalog-sources.spec.ts test/management.spec.ts
    pnpm --filter @zerowall/dsh-plugin-mcp exec vitest run test/cellgemma.spec.ts
    pnpm --filter @zerowall/dsh-plugin-python exec vitest run test/runtime-assets.spec.ts
    pnpm exec vitest run apps/desktop-host/tests/profile.spec.ts
    pnpm run "package:desktop:mac:$arch" --check --build-version "$version"
    if [[ ! -d "$base/helper" ]]; then
      local temporary
      temporary="$(mktemp -d "$base/helper.XXXXXX")"
      pnpm exec tsx scripts/cua-helper/package.ts --out "$temporary/output"
      mkdir "$temporary/extracted"
      tar -xzf "$temporary/output/cua-helper.tgz" -C "$temporary/extracted"
      mv "$temporary" "$base/helper"
    fi
    pnpm exec tsx scripts/cua-helper/stage.ts --from "$base/helper/extracted"
    pnpm run "package:desktop:mac:$arch" --build-version "$version"
  fi
  GITHUB_SHA="$sha" node --import tsx distribution/scripts/desktop-assets.mjs
  node distribution/scripts/local-mac-release.mjs stage "$TARGET" "$sha"
)
case "${1:-both}" in
  arm64|x64) prepare_mac_checkout "$1" ;;
  both) prepare_mac_checkout arm64; prepare_mac_checkout x64 ;;
  *) echo 'Usage: bash distribution/scripts/build-local-macos.sh [arm64|x64|both]' >&2; exit 1 ;;
esac
