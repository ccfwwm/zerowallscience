# ZeroWall Science

[![Website](https://img.shields.io/badge/website-zerowallscience.org-0b1633?style=flat-square)](https://zerowallscience.org/) [![Downloads](https://img.shields.io/badge/downloads-GitHub%20Releases-2563eb?style=flat-square)](https://github.com/ccfwwm/zerowallscience/releases) [![Desktop](https://img.shields.io/badge/desktop-9.2.9-7c3aed?style=flat-square)](https://github.com/ccfwwm/zerowallscience/releases)

English | [中文](README.zh.md)

![ZeroWall Science scientific desktop workspace](docs/assets/zerowall-science-hero.png)

> **A scientific desktop for thinking, operating, and creating.**
>
> ZeroWall Science brings models, literature, files, desktop applications, computation, and finished deliverables into one inspectable workspace. Describe the outcome you want, let the workspace gather context and perform approved actions, then keep the evidence and results together in the same session.

[Website](https://zerowallscience.org/) · [Documentation](https://zerowallscience.org/docs/) · [Downloads](https://github.com/ccfwwm/zerowallscience/releases) · [Report an issue](https://github.com/ccfwwm/zerowallscience/issues)

## What you can do

| Capability | What it enables |
| --- | --- |
| Model workspace | Ask questions, plan work, compare answers, and keep the complete conversation context with the project. |
| Desktop automation | Control approved Windows and macOS applications with natural language, including opening tools, clicking, typing, scrolling, reading windows, and taking screenshots. |
| Screenshot workflows | Drive the screenshot software on your computer, capture the right window or region, and bring the result back into the research session for review. |
| Image creation | Generate new visuals, edit reference images, choose image models and quality settings, and reuse outputs in scientific communication. |
| Literature and documents | Connect Zotero, search papers, parse documents with MinerU, and keep source material close to the analysis. |
| Scientific computation | Use bundled Python, configured environments, SSH resources, MCP servers, and research workflow tools when a task needs real computation. |
| Presentations and media | Turn findings into figures, reports, editable presentations, videos, and other shareable outputs. |
| Skills and MCP | Add domain instructions and tools without changing the core desktop application. |
| Updates and plugins | Keep the desktop runtime and ZeroWall feature plugins current through the built-in product workflow. |

## One workspace for the full research loop

ZeroWall Science is designed for the work between a question and a defensible result.

1. **Frame the question** with the model and define the outcome, evidence, and constraints.
2. **Gather context** from project files, literature, Zotero, web resources, and connected MCP tools.
3. **Operate the desktop** when the task lives inside a local application, a browser, or a screenshot tool.
4. **Compute and transform** with Python, remote resources, document parsers, or domain-specific workflows.
5. **Create the deliverable** as a figure, report, slide deck, video, or organized research artifact.
6. **Review the trail** in the same session so prompts, tool results, approvals, and outputs stay connected.

## Control your computer with approval

Computer use lets the agent work with applications on your desktop. It can open a screenshot tool, capture a window, move through a workflow, copy information into the session, and continue with the result you approve.

The control model is explicit. You enable Computer use, describe the task in plain language, review the application request, and allow only the apps that should be controlled. Desktop can show live previews and operation animations, while system mouse and keyboard access remains an optional preference for apps that require foreground control.

Computer use is available on macOS 14 or later and Windows 11 x64. A locked screen or a Windows UAC prompt pauses the operation, and some elevated or protected applications cannot be controlled from a standard user session. Read the [Computer use guide](apps/cli/docs/user/guide/computer-use.md) before enabling it.

## Generate and refine images

The Image creation plugin turns a research brief into usable visual material. It supports text-to-image generation, image editing, configurable model selection, quality, aspect ratio, and dimensions. Generated images remain available to the conversation so they can be reviewed, revised, and reused in later outputs.

Example requests

- `Create a clean scientific illustration of a protein interaction network with a transparent background.`
- `Edit the attached microscopy figure by improving contrast, removing the empty border, and preserving every label.`
- `Generate a wide blue and violet hero image for a computational biology presentation with clear space for a title.`

## Keep context close to the evidence

Sessions connect the model request to the files, tools, approvals, computations, and outputs that followed. Zotero integration, MinerU document processing, MCP connections, configured Python environments, SSH resources, and research workflow plugins can participate in the same conversation.

The result is a workspace that supports both exploratory work and repeatable handoff. You can inspect what was read, what ran, what was approved, and which artifact was produced before sharing the outcome.

## Built to extend

ZeroWall Science is a product layer built on DeepSeek Harness and Cordis. The desktop bundles a shared runtime and loads ZeroWall plugins for cloud accounts, image creation, presentations, media, environments, MCP, skills, Python, MinerU, Zotero, and more.

Skills provide reusable instructions for a workflow. MCP connects external tools and data sources. Plugins own their settings and lifecycle, so new capabilities can be added without turning the core conversation into a fixed list of hard-coded features.

## Start in minutes

### Download the desktop app

Choose the installer for your operating system and architecture from [GitHub Releases](https://github.com/ccfwwm/zerowallscience/releases). Launch ZeroWall Science, sign in or configure a model provider, then open a new session.

### Describe the outcome

A good first request names the goal and the material the agent may use.

- `Read the papers in this project, compare the reported methods, and produce a one-page summary with a table of evidence.`
- `Open my screenshot application, capture the current analysis window, inspect the image, and mark the regions that need a clearer legend.`
- `Create a publication-ready figure from the attached CSV and save both the editable source and the exported PNG in the project folder.`

### Keep control where it matters

Approve desktop applications before they are controlled. Select local or remote execution deliberately. Review model output against the original source, methods, and data before using it in a paper, report, or decision.

<a id="run"></a> <a id="run-from-source"></a>

## For contributors

This repository contains the Electron desktop shell, the bundled DSH runtime, ZeroWall plugin integration, and the product build and release workflow.

Use Node.js 24.22.3 or a newer 24.x release, or Node.js 26.13.1 or newer, with the pnpm version declared in `package.json`.

```sh
git clone https://github.com/ccfwwm/zerowallscience.git
cd zerowallscience
pnpm install
pnpm run build:artifacts
pnpm run build:check
pnpm run start:desktop
```

Start with the [ZeroWall contributor guide](docs/developer/zerowall/README.md), [architecture](docs/architecture.md), [desktop reference](apps/desktop/README.md), and [development guide](docs/development.md). The current checkout targets Desktop 9.2.9 and DSH 0.3.0-rc.4.

## Repository map

| Directory | Focus |
| --- | --- |
| `apps/desktop` | Electron shell, native desktop integration, packaging, and updates. |
| `apps/cli` | The DSH command runtime and user guides. |
| `distribution/plugins` | ZeroWall feature plugins and their release packaging. |
| `packages` | Shared DSH capabilities, clients, hosts, tools, and runtime services. |
| `docs` | Architecture, development, user guides, and reference material. |
| `native` | Native helpers used by the desktop and computer-use providers. |

## Trust, privacy, and responsibility

Desktop control always depends on explicit application approval and operating-system permissions. Choose the execution environment that matches the data and code involved, especially for untrusted code or remote resources.

On Windows, remembered ZeroWall credentials are stored through the desktop's operating-system-backed secure storage. Back up application data, external projects, and remote data before moving to another machine because a session does not contain every external artifact.

Review model output and computational results against the original literature, methods, and data. ZeroWall Science helps you move from intent to evidence, but the final scientific judgment remains with the researcher.

## License and attribution

The retained DSH core uses [MIT](LICENSE). ZeroWall plugins keep their own licenses, including AGPL-3.0-only packages. Check each package before redistribution, and review [third-party notices](THIRD_PARTY_NOTICES.md) for bundled dependencies. Source and About screens retain upstream attribution.
