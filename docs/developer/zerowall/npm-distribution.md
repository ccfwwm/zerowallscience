---
description: "Build and release ZeroWall npm plugins."
---

# ZeroWall npm distribution

English | [中文](npm-distribution.zh.md)

## Summary

ZeroWall Desktop defaults to upstream npm plugins and the ZeroWall business plugins. Own packages use `@zerowall` and npm’s `latest` tag. Own plugins declare minimum DSH and peer versions. Desktop pins exact package versions in its lockfile.

Installation-provided Desktop business packages update through Settings → Updates; exact npm versions are prepared in a sealed user generation and activated on restart. See [software updates](desktop-updates.md) for the allowlist, shared runtime and recovery behavior.

## Table of Contents

- [Package ownership](#package-ownership)
- [Build and inspect archives](#build-and-inspect-archives)
- [Release](#release)
- [Existing profiles](#existing-profiles)
- [Dev Note](#dev-note)

## Package ownership

The [Science manifest](../../../distribution/science/package.json) owns default selection. Desktop selects bundles individually so each plugin can be disabled without duplicate registrations. The Science patch configures Discover and account onboarding. Installing Science alone does not enable all dependencies.

| Owner | Packages |
|---|---|
| Upstream npm | `dsh-free-search`, `dsh-better-sidebar`, `dsh-ssh-ops`, `@michengai/dsh-archive-manager` |
| ZeroWall business | Zotero with Harvest, image generation and editing, Claude, AI Cloud and Brand UI |
| Shared services | Environment, MCP, Python, research storage and resource integrity |

Third-party packages keep upstream implementations and native configuration. File Review, Dream Skin, Open File Viewer and Office Tools are excluded. Office previews still use the official conversion service and its LibreOffice kit.

Desktop ships `dsh-free-search` 1.8.8 with its original MITNC-1.0 license. Keep the package LICENSE file and its redistribution terms with every copy.

Desktop applies the [Better Sidebar patch](../../../patches/dsh-better-sidebar@0.37.0.patch) for composer file references and Host route compatibility. Sidebar HTTP and WebSocket routes require the owner identity authenticated by WebServer.

## Build and inspect archives

Run these checks from the repository root after the frozen workspace install and before packaging.

```sh
node distribution/scripts/verify-upstream-plugins.mjs
pnpm run zerowall:build
pnpm run zerowall:pack
pnpm run zerowall:verify-formal
```

The first command reads the public npm `latest` tag anonymously for each direct dependency in [Desktop Host](../../../apps/desktop-host/package.json) `profileOverrides` outside `@zerowall`. It compares the Host pin, Science peer minimum, installed Host package, locked version and archive integrity. Both the local and npm manifests must pass the same DSH compatibility checks as application startup.

Each request times out after 10 seconds and retries once on transient failures. A failed lookup or mismatch stops packaging. Retry after restoring network access. If upstream has changed, review the release notes, license and patches before updating the manifests and lockfile together. The check installs nothing and writes no files.

The pack command inspects exports, patches, README files and licenses, rejects local dependency protocols, and writes versions and SHA-512 integrity values to `.artifacts/zerowall-npm/manifest.json`. It uses the existing build without rebuilding. Use `--output <directory>` and `--packages <comma-separated-names>` for a separate release set. Retain these exact archives for release.

Install these archives and the matching DSH release into a separate directory, then run `pnpm run zerowall:check-install <directory>`. The command imports public Host entries, checks installed versions, and rejects duplicate DSH or LibreOffice kit releases. It writes `.artifacts/zerowall-npm/installed-validation.json`; `--manifest <path>` and `--output <path>` select a separate release manifest and report.

<a id="publish"></a>
## Release

Use the `plugins` operation in `zerowall-release.yml` on `main` to publish independently of the desktop release. Changing the build run ID or archive revision in [the plugin release request](../../../distribution/npm-release.json) in the tip commit on `main` also starts the operation. Specify a successful Windows and Linux build run, the desktop version and the Science version. Both locally tested Mac packages must belong to the commit recorded by GitHub for that run. The workflow checks the build records and rejects application changes since that commit. An archive revision can correct only the repository field of an otherwise identical package manifest. Never repack a published version.

The `zerowall-production` environment needs npm permission to publish to `@zerowall` and manage distribution tags. Each package trusts `ccfwwm/zerowallscience` through `zerowall-release.yml` in this environment. Its `repository.url` must identify that GitHub repository and `repository.directory` must point to its own source directory. This permits signed publication without a stored npm token. The job validates all archive digests and installed versions, checks for collisions and publishes dependencies before consumers. It verifies each upload on the DSH series tag before updating `latest`. If interrupted, rerun the failed job with the original `science-plugins` artifact. Changed bytes require a new version.

The publisher waits up to 30 minutes for npm scanning before changing `latest` and checks both tags again after publication. To resume after a publisher fix, keep the original build run, increment `revision` and specify the successful packing job’s run in `archiveRun` and its `science-plugins` SHA-256 digest in `archiveDigest`. The workflow accepts only unexpired archives from the same source on `main`. Omit these two fields for a new build.

`pnpm run zerowall:isolated --registry` reinstalls the exact public packages, checks the lockfile digests against the archives and imports the Host entries. Only then does the workflow upload the series catalog and icons and check public access. It leaves desktop feeds and GitHub Releases unchanged.

Run `node distribution/scripts/publish-plugins.mjs status` from the workspace to check public versions, both tags and the catalog without credentials or local archives. For registry, catalog and stable version reads, the publisher makes up to five attempts within the request deadline on transient network failures or HTTP 408, 502, 503 or 504. A version or integrity mismatch stops publication.

Local archive checks do not establish registry publication, authenticated workflows or Windows installation readiness. Follow the [Windows delivery guide](windows-delivery.md) for native client acceptance.

<a id="migration"></a>
## Existing profiles

Desktop renames enabled installation-provided legacy identities to `@zerowall` and saves `package.before-zerowall-scope.json`. It adds newly offered default bundles once, records them in `zerowall.defaultBundles`, and saves `package.before-default-plugins.json`. A profile without that record receives the current default set. Subsequent starts preserve disabled choices and recovery selections; explicit dependencies retain their names and versions. User patches, credentials, task data and project paths remain user-owned. See the [upgrade guide](../../upgrade-guide/v0.2.2-rc.1/zerowall-npm-scope/guide.md).

Installation-provided plugins appear under Built-in plugins, including disabled, missing and failed packages. User-installed bundles appear under Installed plugins. Open a plugin to inspect version, status, documentation and contributed configuration. Internal runtime rows remain in the advanced inventory. Refresh reads status without saving configuration.

## Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

Registry reinstall and authenticated workflows need the corresponding release and account access.

</details>
