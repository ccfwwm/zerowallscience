---
description: "Operate ZeroWall's isolated EXE feed and restart-activated npm business updates."
---

# ZeroWall software updates

English | [中文](desktop-updates.zh.md)

## Summary

Windows installers use Qiniu; business plugins use npm; Host Runtime packages use the signed `stable/host-runtime/` feed. Checking discovers versions without downloading packages. Downloads require a user action; a prepared EXE waits for restart, with confirmation before stopping active tasks. Official environment configuration services retain their current endpoints. Official 9.x releases retain the legacy 8.x stable channel.

## Table of Contents

- [Desktop release](#desktop-release)
- [Business packages](#business-packages)
- [Host Runtime](#host-runtime)
- [Recovery](#recovery)
- [Qualification](#qualification)
- [Dev Note](#dev-note)

<a id="desktop-release"></a>

## Desktop release

The public [release configuration](../../../apps/desktop/config/zerowall-release.json) separates the official 9.x lane from preview builds. Official Windows retains appId `com.zerowall.science`, `ZeroWallScience.exe`, `stable/latest.yml` and immutable `stable/releases/<version>/` artifacts. Preview builds retain their isolated `newui` identity and feeds. ZeroWall packages declare exact stable versions and the `latest` tag without a preview release profile.

Run `bash distribution/scripts/build-local-macos.sh` on an Apple silicon Mac with Rosetta and Xcode. The script expects Node 24.22.3 at `arm64/bin/node` and `x64/bin/node` under `ZEROWALL_NODE_ROOT`, which defaults to `~/dsh-ci/packaging/_tool/node/24.22.3`. Pass `arm64` or `x64` to build only that architecture. The builds use separate checkouts and share downloaded files and the helper for that commit. After signing, notarization, launch and update tests pass locally, the script stores verified inputs under `~/dsh-ci/local-releases/<commit>/<target>/`. Retries check file digests, signatures and architecture before reusing a package.

For a 9.3.4 installer review, push the tested revision to `build/zerowall-9.3.4`. Once Windows and Linux launch checks and both local Mac builds pass, set `VERIFIED_RUN` in `zerowall-stage.yml` to the successful build run ID. Pushing that workflow change to `main` starts the protected candidate job. It checks the source revision and build records, writes four installers and `SHA256SUMS` under `candidates/9.3.4/<commit>/`, and reads them back from Qiniu. It leaves stable feeds, GitHub Releases and npm unchanged. The publisher makes up to five attempts to check a Qiniu object after a disconnect, timeout, rate limit or server error. Only a 612 response indicates a missing object.

The only supported stable release entry point is `.github/workflows/zerowall-release.yml`. Its `build` operation builds Windows and Linux on GitHub. Prepare both Mac releases locally at the same commit before running `candidate`. The transfer jobs on the Mac only verify and upload completed packages. The workflow checks all four platforms and the plugins, then creates a candidate with a signed manifest. The `promote` operation verifies the candidate again before switching the stable feeds.

Normal promotion can start as soon as the candidate is public and `acceptance.json` is approved. The workflow rejects drafts, future publication times, invalid signatures and incomplete acceptance records.

`release-9.3.4` publishes the four reviewed installers directly as `v9.3.4`. Leave the candidate and acceptance inputs empty. This release uses automated checks and staged digests in place of the usual acceptance file. On the signing Mac, put the GitHub CLI executable `gh` and a symlink named `settings` to the local Qiniu configuration under `~/dsh-ci/local-releases/<commit>/publisher/`. The workflow checks the original builds, both Mac signatures and notarizations, all four installer hashes and the published npm archives. After signing locally, it verifies versioned Qiniu files, publishes the GitHub release, then switches and reads back the update feeds. Remove the configuration link after publication.

`v9.3.1-rc.4` also supports automated qualification. The `qiniu-9.3.1` production job runs on the signing Mac. It rechecks both local packages and test records and retrieves the verified Windows and Linux files from [run 63](https://github.com/ccfwwm/zerowallscience/actions/runs/52796323176). All four packages must match the same source revision. Retries check cached installers against their SHA-256 digests. For immutable files of 16 MiB or more, the publisher retries interrupted 8 MiB ranges individually and verifies the SHA-256 digest of the entire public file. The publisher accepts PKCS#8 PEM and Base64 credentials and requires the signing identity to match the public key in the app. This operation publishes only installers and update files to Qiniu, including the signed `stable/releases/9.3.1/release-index.json`. If signing is unavailable, the job stages and verifies only the versioned files, reports failure and leaves all stable feeds unchanged. It leaves GitHub Releases, npm and the plugin catalog unchanged.

Before switching stable Desktop feeds, every promotion reads the public `stable/catalog/dsh-<major>.<minor>/plugins.json` and the exact npm metadata of each pinned `@zerowall` package without credentials. The catalog must offer every updatable ZeroWall package at its pinned version through npm. The publisher also checks shared services and matches npm digests to available archives. If a read fails, the Desktop feeds keep their previous values. Restore the named package versions and matching catalog through the authorized plugin release workflow, verify anonymous access and rerun the same promotion. A Desktop-only retry cannot repair npm or the catalog.

Promotion publishes the immutable installer directory under `stable/releases/<version>/`, the legacy `stable/latest.yml` and `stable/stable.yml` feeds, `stable/releases/latest.json`, the signed legacy index at `stable/updates/v1/win-x64.json`, and signed v2 indexes at `stable/updates/v2/win-x64.json` and `stable/updates/v2/linux-x64.json`. The same promotion stages each platform’s files and `release.json` in `newui/releases/<version>/<target>/`. It refreshes `newui/stable/win-x64/stable.yml`, `newui/stable/linux-x64/stable-linux.yml` and both `newui/stable/mac-<arch>/stable-mac.yml` feeds after verifying the immutable files. Every mutable pointer is refreshed and read back through the public origin before the workflow succeeds. Mutable pointers require `Cache-Control: public, max-age=60, must-revalidate`.

Release metadata uses Ed25519 resource signatures. The Windows 9.3.4 installer uses a self-signed Authenticode certificate, so Windows may warn about an unknown publisher. The workflow verifies the public certificate and signing record against the approved SHA-256 digests before publishing both files to GitHub and Qiniu. Changed bytes at an existing immutable key stop publication. Journals and previous pointer bytes remain under `.desktop-build/zerowall-stable-publications`; a switching failure requires inspection and recovery before another promotion.

Existing feed-enabled 8.x installations can detect 9.x on the same stable channel. Feedless newui builds require one manual install. Checking does not download; a click prepares the installer in the background. The user can restart when ready or keep working; the verified installer remains available for the next normal launch. Restart inspects running tasks and stops the Host before installation.

Packaging checks the actual Host and Science dependency resolution against exact plugin pins and the runtime's plugin compatibility policy, including DSH peer requirements when `engines.dsh` is absent. A mismatch stops packaging. The generated `.exe.plugins.json` records selected versions. Version 9.1.6 selects sidebar 0.32.0, the newest compatible release for DSH 0.2.2-rc.1; sidebar 0.32.1 requires DSH 0.2.2-rc.2.

`zerowall:build` finishes AI Cloud declarations before compiling the remaining plugins. Several published dependency pins resolve to local overrides with newer versions, so pnpm's workspace order alone does not prevent consumers from reading declarations while they are being rewritten.

Runtime preparation retains registry metadata below the packaging store and prefers cached entries; missing entries still use the registry. Package integrity verification remains enabled, and the runtime lockfile and selected-plugin checks run on each build.

<a id="business-packages"></a>

## Business packages

Science's `zerowall.defaultBundles` generates the owned package allowlist. Check it with `node distribution/scripts/sync-update-policy.mjs --check`; regenerate the Desktop Host manifest with `--write` when changing ownership. Core DSH, Cordis, React and native carriers remain installation-owned. `pnpm run zerowall:verify-formal` checks exact versions across local manifests; unpublished local revisions do not change the public catalog. Build and publish business archives through the [npm distribution procedure](npm-distribution.md).

The Windows installer includes `@zerowall/dsh-computer-use-win`. The plugin starts disabled on new profiles. Enable it in the plugin manager to load its native profile layer and computer-control settings. Desktop migrates existing Windows profiles from the unscoped package and retains their selection. Windows text input checks the target before dispatch. If a dispatched write cannot be confirmed, inspect the document before trying again.

<a id="host-runtime"></a>

## Host Runtime

The Desktop Bootstrap resolves an active Host Runtime from `$DSH_HOME/zerowall/host-runtimes/` and falls back to the immutable runtime bundled with the installer. A runtime directory is immutable after staging and contains a signed `host-runtime.json`; the state file records `active`, `previous`, and `pending` generations. Activation occurs only during a restart after task inspection and Host shutdown. The next Host must report its own runtime version, source and protocol, and the primary renderer must mount before confirmation; a failed boot restores the previous generation and keeps its diagnostic record.

Host Runtime metadata is published at `stable/host-runtime/latest.json` with immutable release objects under `stable/host-runtime/releases/<version>/`. The Bootstrap verifies the Ed25519 signature, platform, architecture, DSH and Host protocol versions, Electron/Node ABI, LibreOffice kit, Python, pnpm, payload size and SHA-256 before selecting a runtime. The Bootstrap is part of the Desktop installer, so an older Desktop ignores the external feed and continues using its bundled Host.

Build the signed runtime archive and feed from a prepared Host directory with `pnpm --dir apps/desktop run host-runtime:release -- --runtime <runtime-dir> --output <feed-dir> --version <runtime-version> --product 9.1.2 --dsh 0.2.2-rc.1 --protocol 4 --electron 44.7.0 --abi 149 --libreoffice 0.1.5 --pnpm 11.28.5 --python 3.12.14 --platform win32 --arch x64 --archive-url <https-url> --key-file <ed25519-pem> --key-id <key-id>`. The ABI is `process.versions.modules` from the packaged Electron runtime. `pnpm --dir apps/desktop run host-runtime:publish -- --stage <feed-dir>` authenticates the feed against the embedded trust and verifies uploaded immutable objects; `--promote <publication.json>` checks for concurrent pointer changes before publishing `latest.json`.

Settings → Updates distinguishes bundled, effective and offered versions. The manager checks versions on connection for enabled installations. An update installs only the selected exact versions and their dependencies in a new profile `.business-updates/generations/<uuid>` directory. Earlier sealed generations remain readable without migration. Keep the entire `.business-updates` directory when backing up or moving a profile because unchanged packages may still run from earlier directories. Before reverting to a Desktop version that lacks this support, use **Restore bundled features** and complete the restart. Pnpm overrides omit shared runtime dependencies; every nested candidate package's original runtime requirements must match the installation. Candidate bundle patches, package identities, compatibility and a complete SHA-256 seal must pass before `state.json` records a pending generation. Canceling preparation leaves the active generation and profile configuration intact.

The shared `restart-transaction.json` records both original generations before activation and a durable joint commit decision before either confirmation write. An interruption replays the commit decision or restores both originals; per-transaction evidence remains in `transactions/`. Restart stops the Host after task inspection and admission locking. The next process activates and verifies candidate bytes before starting the Host. Host plugin failures or skipped updated bundles fail startup. The generation becomes verified only after all Client entries activate and the renderer mounts. Host and Client failures restore the previous generation and verify its next startup independently. An interrupted activation also requests recovery. Successful restarts retain selections, disable states, exact versions, compatibility exemptions and user configuration; an explicit missing override never silently falls back.

<a id="recovery"></a>

## Recovery

Profiles with no active plugin generation return to the installation and their explicit profile overrides. An unused `previous` record can refer to an absent directory. If an activation was interrupted, the previous generation is the recovery target and must pass verification. Missing seals, changed files or missing referenced directories block the Host retry and record `restore-failed`. Keep the profile and use the native recovery action below.

A recovered startup retains a notice in Settings → Updates. **Restore bundled features** prepares a baseline generation and requires restart; it does not edit user patches, accounts or explicit profile dependencies. Failed recovery remains visible and blocks another normal business update. When startup cannot reach settings, the native recovery dialog's explicit plugin-disable action archives the update journal as `state-before-repair-<uuid>.json`, resets the generation selection and uses the existing profile recovery procedure. Candidate directories and their evidence remain available for diagnosis.

Do not manually replace files inside a sealed generation or delete its journal to make startup appear successful. Preserve the profile and publication records when reporting failure. Repairing EXE installation follows the native updater's existing task shutdown and confirmation flow.

<a id="qualification"></a>

## Qualification

Tests cover candidate preparation, runtime dependency rejection, integrity failure, interrupted activation, version persistence and independent recovery; publisher tests use an in-memory object store and injected signature verifier. Those tests do not establish public release availability or a hardware signature. Qualify Windows native buttons, maximize/Snap and 100/125/150% scaling in the installed application. Use two actual feed-enabled versions to verify detection, download, installation, restart and final version; compare the public installer checksum with the local receipt. Exercise authentication and payments against an approved test account without a real debit.

<a id="dev-note"></a>

## Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

Release and activation journals are outside Session persistence. They do not change recorded conversation formats. Signing credentials, npm authorization and a reachable Qiniu bucket are deployment inputs, not repository defaults.

</details>
