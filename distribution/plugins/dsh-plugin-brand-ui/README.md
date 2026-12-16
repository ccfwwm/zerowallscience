# @zerowall/dsh-plugin-brand-ui

Bundled illustrations work offline. The welcome screen offers editable research prompts. The About section uses the installed Desktop version and product links.

English | [中文](README.zh.md)

## Summary

Brand UI. Uses public UI slots and the theme service for ZeroWall artwork and colors. The sidebar and blank-session title show `ZeroWall Science`; the branded hero omits the preview badge. The hero title requires the `conversation.hero.brand.title` slot supplied by ZeroWall Desktop. The desktop application owns windows, installers and updates.

Light and dark semantic tokens unify surfaces, typography colors, borders, primary controls and sidebar selection. New Science profiles default to light; saved theme choices retain precedence. The Windows shell consumes the dedicated `--dsw-specific-titlebar-fill` token and composites modal masks over native caption controls. The plugin keeps the existing artwork.

## Use

ZeroWall Desktop selects this package from its installation manifest. Open Plugins to inspect status and package-owned settings. ZeroWall Science 9.2 targets DSH 0.3.0-rc.1 and Node.js 24.22.3. Preserve existing configuration and data when updating.

See the [retained migration reference](migration-reference.md) for detailed workflows and historical platform requirements. The package manifest owns current dependency versions.

## Development

Run `pnpm run zerowall:build` from the repository root to compile the plugins. The ZeroWall Science desktop workflow on GitHub Actions builds the archives and verifies installation in an isolated directory.

Keep the package LICENSE and any third-party notices with redistributions.
