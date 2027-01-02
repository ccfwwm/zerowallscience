# @zerowall/dsh-plugin-python

English | [中文](README.zh.md)

## Summary

ZeroWallScience reuses DSH's bundled CPython 3.12.14 and uv 0.13.7. First launch prepares hash-locked core, MCP and OCR dependencies in the background. Extension wheels and OCR models are downloaded, not embedded in Desktop. Settings shows the Python environment and OCR resource status separately, including download progress when the total size is known. Failed preparations can be retried. Application startup and ordinary PPT editing do not wait for network access.

First launch and changes to the bundled interpreter or core lock prepare a new environment in the background. Core includes the Office libraries `python-docx`, `python-pptx`, `openpyxl`, and `XlsxWriter`. Preparation resolves user-installed packages against the new core pins and commits the new environment after verification. A failed resolution or installation retains the previous files and active receipt. Optional Skill topics and published science capabilities use separate environments when selected.

Core publishes to the fixed `env` directory under the dependency root after running tasks release it. Rollback restores the previous usable environment at that same path. Science capability environments use independent receipts.

Failed installations isolate the unfinished generation and retain the active one. Cleanup stops after its current filesystem operation when cancelled; remaining files stay under `.discarded-<uuid>` until the next environment writer reclaims them. A writer lock serializes changes across Hosts. The Python tool automatically prepares a requested published `capability_id` before running code. Concurrent requests share preparation; status and failures remain visible in Python settings. Cancelling a waiting call prevents execution without cancelling preparation needed by another consumer. Read-only `resolve_capability` requests do not install packages. Disabling the plugin cancels and waits for its dependency commands before releasing it.

Startup verifies required imports as well as package metadata. Missing or unloadable modules are reported by name without exposing exception messages. An explicit retry in Python settings rebuilds an environment with failed imports from its exact saved lock, bypassing the package cache. Additional packages, the damaged generation and the saved rollback target are retained. Only a fully verified replacement becomes active; failed or cancelled repairs leave both receipts unchanged. Invalid receipts, checksums and redirected paths require correction before retrying.

## Use

`resources/runtime/skill-capabilities.json` carries the curated skill dependency declarations; `science-capabilities.json` carries revisioned science declarations. The build copies the curated declarations from their Skills owner, so independent Python installations do not need to locate another plugin to prepare dependencies.

Desktop supplies the base interpreter through `DSH_PYTHON_EXECUTABLE`. The npm package includes uv, hash locks, manifests and licenses, without extension wheels or model binaries. First preparation requires networking; verified environments and models are reused offline. A standalone npm carrier without DSH Python uses uv to obtain the exact declared interpreter. System Python, Conda and previous ZeroWall environments are never discovered or migrated.

Locations come from environment variables or profile fields:

| Variable | Purpose |
| --- | --- |
| `DSH_PYTHON_EXECUTABLE` | Absolute DSH base interpreter path |
| `DSH_HOME` | DSH user data home, containing the default dependency store |
| `ZEROWALL_PYTHON_DEPENDENCIES_ROOT` | Environment generations and receipts |
| `ZEROWALL_PYTHON_ASSETS_ROOT` | Matching target manifest, uv and hash locks |
| `ZEROWALL_PYTHON_WHEELHOUSE` | Optional absolute directory containing the manifest's locked core wheels |
| `ZEROWALL_UV_EXECUTABLE` | Optional uv override, matching the payload version |
| `ZEROWALL_PYTHON_INDEX_URL` | HTTPS core and topic index; default Tsinghua mirror, with Aliyun and PyPI settings presets |

A package index confirmed in Python settings is saved atomically to `settings.json` in the dependency store and overrides the initial profile or environment default on the next start. Index URLs must not contain credentials, query parameters or fragments. Failed saves retain the current setting; diagnostics omit command error output and child processes do not inherit token, key, secret or password variables.

Core installation uses `core.lock` with required hash verification and binary wheels. Only an explicitly configured `ZEROWALL_PYTHON_WHEELHOUSE` enables an offline source; a retained checkout wheel directory is not selected. Invalid explicit locations stop preparation. Optional topics and published science capabilities remain separate from the automatic core environment.

After preparation, the service publishes `ZEROWALL_PYTHON_ENV_ROOT`, `ZEROWALL_PYTHON_EXECUTABLE` and `ZEROWALL_PYTHON_SITE_PACKAGES`. Consumers await the Python readiness/resolver methods before launching processes. Child environments remove ambient Python and Conda overrides. No installation folder, username or old location is hardcoded.

The online Science research skills suite uses `python_environment` actions `resolve_capability` and `prepare_capability`. Capability ids, Python versions, dependency requirements and module probes come only from packaged `resources/runtime/science-capabilities.json`, never from imported skill instructions. Resolution does not install packages; preparation starts a task reported by `task_status`. Each capability uses an independent hash-locked environment and receipt, and installs atomically without changing the active or previous core generation. The regular suite uses bundled Python 3.12.14; AlphaGenome Atlas uses an independently managed Python 3.14.0 downloaded by uv when first selected. Dependency and interpreter downloads require network access. A failed optional preparation leaves core Python and previously committed capability generations available.

Update the Python plugin and skill suite together when a suite revision mismatch is reported. Desktop bundles native uv and a matching core lock for its platform. The npm package selects resources for Windows x64, Linux x64 or macOS on Intel or Apple silicon. Optional capabilities also require compatible wheels.

Target metadata currently covers Windows x64; prepare matching resources before shipping another platform. OCR V5 resources use versioned RapidAI ModelScope URLs with pinned byte counts and SHA-256. The user-writable model store defaults under `DSH_HOME`; `ZEROWALL_OCR_MODELS_ROOT` overrides it and `ZEROWALL_OCR_MODEL_MIRROR` supplies a compatible HTTPS mirror directory. Partial downloads never become ready models. Transfers retry at most `downloadAttempts` times (default 3); `timeoutMs` bounds each transfer. Disabling the plugin cancels and awaits preparation.

## Development

Run `pnpm run zerowall:build` from the repository root to compile the plugins. The ZeroWall Science desktop workflow on GitHub Actions builds the archives and verifies installation in an isolated directory.

Regenerate target resources with `node distribution/scripts/prepare-python-runtime.mjs --python <absolute-target-interpreter> --target win-x64 --refresh-lock`. Omit `--refresh-lock` to retain the checked lock. `--download-wheels` writes optional acceptance artifacts under `.artifacts/python-downloads`, outside published resources. Keep uv and OCR licenses with redistributions.

Python settings reports the active uv version and searches package names from catalogIndexUrl. Package-name and release-version filters accept fuzzy matches. Package discovery defaults to the Aliyun Simple index and stays independent from indexUrl, which controls dependency installation. Select an exact version, preview its compatible dependency plan, then apply explicitly. Search failures retain the current environment. Each refresh reads the current status once and hides old inventory if the active environment is unavailable. Changing a package, version or saved mirror invalidates an earlier preview. Preview again before applying.
