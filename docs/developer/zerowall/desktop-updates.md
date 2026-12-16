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

The explicit `package:zerowall:stable` command builds the approved unsigned Windows x64 release with an update feed. Other unsigned builds remain feedless test artifacts. Product 9.1.6 is independent of bundled DSH 0.2.2-rc.1. The [9.1 Host Runtime upgrade guide](../../upgrade-guide/v0.2.2-rc.1/zerowall-host-runtime/guide.md) owns the Bootstrap and external-runtime migration. Packaging reads public configuration only; Qiniu and resource-signing secrets stay in ignored `apps/desktop/config/publishing/.env.qiniu` and its referenced PEM.

`publish:zerowall:stable --stage <absolute-exe> --version 9.1.6` requires the packaging-generated `.exe.plugins.json`, verifies the installer identity and resource trust, and stages immutable EXE/blockmap/signed metadata. The signed discovery index binds installer size, SHA-256, SHA-512 and bundled plugin versions. Pass `--notes-file <utf8-file>` with `--stage` to set the summary shown by Desktop update discovery. `--promote <absolute-publication.json>` rechecks every object, rejects concurrent pointer changes, switches the legacy YAML, website JSON and `stable/updates/v1/win-x64.json`, refreshes CDN and verifies all three pointers. Mutable pointers require `Cache-Control: public, max-age=60, must-revalidate`; a conflicting public cache header fails verification.

Release metadata uses Ed25519 resource signatures; this is independent of Windows Authenticode. The installer remains unsigned as in 8.x. Changed bytes at an existing immutable key stop publication. Journals and previous pointer bytes remain under `.desktop-build/zerowall-stable-publications`; a switching failure requires inspection and recovery before another promotion.

Existing feed-enabled 8.x installations can detect 9.x on the same stable channel. Feedless newui builds require one manual install. Checking does not download; a click prepares the installer in the background. The user can restart when ready or keep working; the verified installer remains available for the next normal launch. Restart inspects running tasks and stops the Host before installation.

Packaging checks the actual Host and Science dependency resolution against exact plugin pins and the runtime's plugin compatibility policy, including DSH peer requirements when `engines.dsh` is absent. A mismatch stops packaging. The generated `.exe.plugins.json` records selected versions. Version 9.1.6 selects sidebar 0.32.0, the newest compatible release for DSH 0.2.2-rc.1; sidebar 0.32.1 requires DSH 0.2.2-rc.2.

`zerowall:build` finishes AI Cloud declarations before compiling the remaining plugins. Several published dependency pins resolve to local overrides with newer versions, so pnpm's workspace order alone does not prevent consumers from reading declarations while they are being rewritten.

Runtime preparation retains registry metadata below the packaging store and prefers cached entries; missing entries still use the registry. Package integrity verification remains enabled, and the runtime lockfile and selected-plugin checks run on each build.

<a id="business-packages"></a>

## Business packages

Science's `zerowall.defaultBundles` generates the owned package allowlist. Check it with `node distribution/scripts/sync-update-policy.mjs --check`; regenerate the Desktop Host manifest with `--write` when changing ownership. Core DSH, Cordis, React and native carriers remain installation-owned. `pnpm run zerowall:verify-formal` checks exact versions across local manifests; unpublished local revisions do not change the public catalog. Build and publish business archives through the [npm distribution procedure](npm-distribution.md).

The Windows installer includes `@zerowall/dsh-computer-use-win`. The plugin starts disabled on new profiles. Enable it in the plugin manager to load its native profile layer and computer-control settings. Desktop migrates existing Windows profiles from the unscoped package and retains their selection. Windows text input checks the target before dispatch. If a dispatched write cannot be confirmed, inspect the document before trying again.

Settings → Updates shows bundled, effective and offered versions. An independent update stages exact package versions in `.business-updates/generations/<uuid>` under the profile. Pnpm overrides omit shared runtime dependencies. All nested packages must support the installed runtime. Desktop checks bundle patches, identities and compatibility and seals the files with SHA-256 before recording a pending update in `state.json`. Cancellation leaves the active plugins and user configuration intact.

When the bundled Host starts without a pending update, Desktop compares the active verified packages with the installation. If the installation supplies every package at the same or a newer version, Desktop selects the bundled copies and skips reading the obsolete package trees. Bundled Windows Computer Use also replaces the retired standalone versions 0.6.5 and 0.6.6. If any independent plugin is newer, Desktop keeps the selection and verifies the files in batches so the window can process input.

After the Host and primary renderer confirm startup, Desktop removes obsolete managed plugin directories in the background, including unfinished installations present at launch. Cleanup skips unresolved updates, directories with unexpected top-level entries or custom patches, and installations created after launch. It never follows directory links. Locked files can be retried on the next launch.

<a id="host-runtime"></a>

## Host Runtime

The Desktop Bootstrap resolves an active Host Runtime from `$DSH_HOME/zerowall/host-runtimes/` and falls back to the immutable runtime bundled with the installer. A runtime directory is immutable after staging and contains a signed `host-runtime.json`; the state file records `active`, `previous`, and `pending` generations. Activation occurs only during a restart after task inspection and Host shutdown. The next Host must report its own runtime version, source and protocol, and the primary renderer must mount before confirmation; a failed boot restores the previous generation and keeps its diagnostic record.

Host Runtime metadata is published at `stable/host-runtime/latest.json` with immutable release objects under `stable/host-runtime/releases/<version>/`. The Bootstrap verifies the Ed25519 signature, platform, architecture, DSH and Host protocol versions, Electron/Node ABI, LibreOffice kit, Python, pnpm, payload size and SHA-256 before selecting a runtime. The Bootstrap is part of the Desktop installer, so an older Desktop ignores the external feed and continues using its bundled Host.

Build the signed runtime archive and feed from a prepared Host directory with `pnpm --dir apps/desktop run host-runtime:release -- --runtime <runtime-dir> --output <feed-dir> --version <runtime-version> --product 9.1.2 --dsh 0.2.2-rc.1 --protocol 4 --electron 44.7.0 --abi 149 --libreoffice 0.1.5 --pnpm 11.28.5 --python 3.12.14 --platform win32 --arch x64 --archive-url <https-url> --key-file <ed25519-pem> --key-id <key-id>`. The ABI is `process.versions.modules` from the packaged Electron runtime. `pnpm --dir apps/desktop run host-runtime:publish -- --stage <feed-dir>` authenticates the feed against the embedded trust and verifies uploaded immutable objects; `--promote <publication.json>` checks for concurrent pointer changes before publishing `latest.json`.

The shared `restart-transaction.json` records both original generations before activation and a durable joint commit decision before either confirmation write. An interruption replays the commit decision or restores both originals; per-transaction evidence remains in `transactions/`. Restart stops the Host after task inspection and admission locking. The next process activates and verifies candidate bytes before starting the Host. Host plugin failures or skipped updated bundles fail startup. The generation becomes verified only after all Client entries activate and the renderer mounts. Host and Client failures restore the previous generation and verify its next startup independently. An interrupted activation also requests recovery. Successful restarts retain selections, disable states, exact versions, compatibility exemptions and user configuration; an explicit missing override never silently falls back.

The fixed DSH home stays at the resolved user data root across upgrades. First-launch migration fills only missing attachments, plugin configuration, MCP records, workspace settings and Skills files from a retained versioned home. Existing files, explicit deletions, enabled states, workspace scopes and credentials remain selected. The migration writes a receipt in the fixed home and does not replace the root or create another live copy. Host startup diagnostics record first paint, Host readiness, renderer readiness, input readiness and event-loop stalls above 100 ms without recording prompts, credentials or file contents.

<a id="recovery"></a>

## Recovery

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
