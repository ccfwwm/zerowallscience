---
description: "Install ZeroWall cloud, branding and discovery into an official DSH Web or Desktop profile."
kind: "package-bundle"
---

# @zerowall/dsh-bundle-science

English | [中文](README.zh.md)

## Summary

This package supplies the plugin dependencies and Qiniu Discover configuration for the ZeroWall distribution. The desktop installer selects its declared default bundles individually. It selects the cloud account interface and disables automatic onboarding for official model credentials. New sessions default to full access without approval prompts. Explicit session permissions and user defaults remain effective. Install it into a Web or Desktop profile running DSH `>=0.2.3-alpha.1` and Node.js `>=24.9.0`. The ZeroWall desktop distribution provides native desktop branding.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>

## Use this package

Install the stable release with the normal DSH command. Fully stop the selected profile before changing packages, then restart it.

```sh
dsh plugin --profile web add @zerowall/dsh-bundle-science@latest
dsh web
```

For Desktop, open the app once to initialize its profile, fully quit it, then use the app's bundled `dsh` command:

```sh
dsh plugin --profile desktop add @zerowall/dsh-bundle-science@latest
```

The bundle supplies its own plugin configuration. Later user profile patches can override `ui-settings-account`, `ui-settings-models` and `plugin-market`. For installation-provided Desktop business packages, use Settings → Updates and restart after preparation. Ordinary Web profile packages can be updated by repeating the `add` command. To remove it, run `dsh plugin --profile web remove @zerowall/dsh-bundle-science` and restart. Account and conversation data remain stored by their owning services.

-----

<a id="understand-the-implementation"></a>

## Understand the implementation

<details>
<summary>Maintainer details — click to expand</summary>

The [patch](cordis.patch.yml) configures Discover and official credential onboarding. Each selected dependency supplies its own bundle patch. It owns the account-page and credential-onboarding choices. Desktop Host only resolves packages and launches the official profile runner. The bundle's dependency ranges and plugin peer declarations use minimum versions; the desktop lockfile selects reproducible builds. The isolated archive check pins every published DSH package to the workspace release and verifies the installed versions in the lockfile. The [npm distribution guide](https://github.com/ccfwwm/zerowallscience-newui/blob/main/docs/developer/zerowall/npm-distribution.md) owns publication and migration commands.

On Windows Desktop the bundle selects `@zerowall/dsh-computer-use-win` once and records the default in the profile manifest. It saves the original manifest and changed patches before replacing the legacy identity. Later changes to the package switch persist across restarts.

</details>

-----

<a id="model-experience"></a>

## Model Experience

AI Cloud supplies the model selected by the user. The official plugin-index service can supply the existing `plugin_market` tool to supported presets. The bundle adds no new tool implementation or Session event.

#### KV Cache effect

Changing enabled tools or the selected model can change request prefixes according to the mounted official providers.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The installer, native app icons, taskbar identity, tray and startup window require the separately maintained desktop shell.
- Minimum version declarations allow upgrades; they do not guarantee compatibility with future breaking APIs.
- Select the individual bundles to activate their capabilities. The Science patch does not register them again.

-----

<a id="dev-note"></a>

### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

None.

</details>
