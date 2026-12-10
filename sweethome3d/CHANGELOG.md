# Changelog

All notable changes to this project will be documented in this file.

## [1.2.0] - 2026-12-09

### Added
- **Lightweight LLM Authoring Assistant** inside the existing Alpine 3.20 + Nginx + PHP 8.2-FPM + Vue 3.5 stack (strict Ingress-only port `8099`):
  - **4-Step AI Onboarding Wizard** (`AiOnboardingWizard.vue`) with HA Registry checklist, text/voice input, 2-stage multimodal floor-plan/sketch/room-photo import (`multimodal.ts` with client-side `≤1536 px` JPEG downscaling), zero-API-key **Quick Auto-Layout from HA Areas**, 2D SVG blueprint preview (`BlueprintPreview.vue`), searchable real-HA `EntitySelector` bindings, and shared **"Save & Preview in 3D Visualizer"** CTA (`useUnityExport.ts`).
  - **AI Co-Editing Drawer** (`AiCoEditorDrawer.vue`) with structured selection context, IndexedDB conversation history & follow-up turn memory, granular `HomePatch` diff chips (`+`/`~`/`-`), atomic single-batch `CompoundEdit` `Ctrl+Z` undo, rolling pre-apply `.sh3x` safety snapshots (`homeSnapshot.php`), and 1-click Zero-LLM **"Auto-Link My HA Devices"**.
  - **Dual-Source Configuration & Automatic-by-Default Model UX**: Configure providers via HA Add-on Configuration (`llm_provider`, `llm_api_key`, `llm_model`, `llm_base_url`) or encrypted AES-256-GCM in-app Settings (`LlmConfigStore.php`, `AiSettingsSection.vue`) with active-source badge, 1-click *"Revert to Add-on Config"*, noise-filtered searchable model combobox, *"Test Connection"* probe, and optional label anonymization before cloud calls.
  - **Multi-Provider PHP Proxy (`LlmClient.php`, `llmStream.php`, `llmConfig.php`)**: Supports Home Assistant native `ai_task.generate_data` (zero API key), OpenRouter, OpenAI, Anthropic (Claude), Google Gemini, OpenCode Zen, OpenCode Go, local Ollama, and custom OpenAI-compatible servers, with SSE keepalives, `AbortController` upstream cancellation, Tier 1→2→3 structured-output auto-downgrade, and BM25 server-side tool grounding (`ToolSearch.php`) for large homes (>250 entities).
  - **Complete Loading, Progress & Error Recovery UX** (`AiProgressStepper.vue`, `AiErrorBanner.vue`): Real-time staged progress with elapsed timer, slow-model patience cues, prompt/image preservation on failure/cancel, rate-limit countdowns, and typed actionable error recovery (zero native `alert`/`confirm`/`prompt`).
  - **Deterministic 4-Layer `HomeSpec`/`HomePatch` Engine** (`src/ai/`): Canonical meter-based coordinate model locked to SweetHome3D (`+x` East, `+y` South, clockwise `angleDeg`), calibrated 113-item `catalogIndex` (`getId() || getProperty('catalogId')`), device-grouped `haMatcher` with Shelly motion+illuminance sibling grouping, 4-layer `validator` with 15 cm wall snapping, ceiling-headroom elevation clamping (`elevation + height <= wallHeight`), inward wall-normal orientation rules, & hallucination stripping, 2-retry silent `repairLoop`, and live `sh3dCompiler` with deterministic `atan2` door/window wall cutouts.
  - **Vite Dev Middleware Parity** (`www-vue/devAiMiddleware.ts`) mirroring all new PHP endpoints locally without Docker.

### Fixed
- Lowered default elevations for `#107 ha_light_bulb` (`250 cm` → `225 cm`) and `#112 ha_light_ceiling` (`250 cm` → `240 cm`) in `DefaultFurnitureCatalog.json` and enforced strict bottom-origin ceiling headroom clamping (`elevation + height <= wallHeight`) across `haMatcher.ts` and `validator.ts` so smart lights never spawn above the ceiling plane in SweetHome3D 3D or Unity WebGL.

### Security & Hardening
- Shared `lib/PathGuard.php` applied to `readData.php`, `writeData.php`, `deleteHome.php`, and `homeSnapshot.php` — blocks path traversal, symlinks escaping `$dataDir`, and dot-prefixed hidden segments (e.g., `.snapshots/`) on public endpoints.
- Blocked direct web execution of `/lib/*.php` (`403`) on Ingress port `8099`; preserved strict zero-exposed-host-port Ingress posture (evaluated external MCP Streamable HTTP server and excluded it from production to avoid dual-compiler drift and preserve the browser-backed Unity export loop).
- Added SSRF guard in `LlmClient.php` blocking `supervisor`, `172.30.32.0/23`, `169.254.0.0/16`, non-`http(s)` schemes, and DNS-resolved blocked IPs; never copies `llm_api_key` into `ha-config.json`.
- Fixed 32-bit ARM (`armhf`/`armv7`/`i386`) crash in `LovelaceWs.php` on >65 KB WebSocket frames by replacing `pack('J')`/`unpack('J')` with 32-bit-safe `N2` packing, adding a 16 MB frame cap, partial-write loop, `tls://` fallback, and `try/finally` socket cleanup.
- Switched PHP-FPM to `pm = ondemand` (`max_children = 10`, `process_idle_timeout = 30s`) while preserving `clear_env = no`.

## [1.1.4] - 2026-11-29

### Fixed
- Blank custom sidebar icon caused by Home Assistant Frontend's `<ha-icon>`
  `_legacy` latch bug: when `<ha-sidebar>` mounts before Lovelace loads
  `/local/ha-sweethome3d-icons.js`, `<ha-icon>` sets `_legacy = true`
  (rendering a blank `<iron-icon>`) and never resets `_legacy = false` when
  a custom icon resolves later. `ha-sweethome3d-icons.js` now explicitly
  clears `node._legacy = false` before calling `_loadIcon()` (with an
  `mdi:blank` → `requestAnimationFrame` fallback and 300ms/1500ms retries).
- Cold-reload sidebar icon loading for both admin and non-admin users:
  added `ensureParentSidebarIcon()` in the Vue Ingress entrypoint so
  opening `/hasweethome3d` directly (without first visiting a Lovelace
  dashboard or editing `configuration.yaml`) loads
  `/local/ha-sweethome3d-icons.js` into the same-origin parent Home
  Assistant window.

## [1.1.3] - 2026-11-28

### Fixed
- Custom sidebar icon resolution in Home Assistant: fixed `panel_icon`
  from double-colon `custom:ha-sweethome3d:logo` to valid 2-part
  `hasweethome3d:logo` matching HA Frontend's `icon.split(":", 2)`
  contract, and registered the prefix on both `window.customIcons`
  (`getIcon` + `getIconList`) and legacy `window.customIconsets`.
- HA config mount mismatch: switched `map` from legacy `config:rw`
  (`/config`) to modern `homeassistant_config:rw` (`/homeassistant`) so
  `00-sweethome3d.sh` deploys `ha-sweethome3d-icons.js` to HA's `/local/`
  directory (with defensive `/config` fallback).
- Replaced broken zero-area SVG stroke paths in `ha-sweethome3d-icons.js`
  with a crisp monochrome 24×24 closed-path vector distillation of the
  HASweetHome3D isometric smart-home logo, plus a Lit-safe Shadow DOM
  refresh nudge for late-loaded Lovelace resources.
- Hardened Lovelace resource registration (`LovelaceWs.php` &
  `registerIcon.php`): idempotent `unchanged` / `updated` / `created`
  handling via `lovelace/resources/update`, Core-boot retry with backoff
  (structured exit codes `0`/`1`/`2`), content-hash cache-busting, and
  CLI-only (`PHP_SAPI !== 'cli'`) HTTP guard.
- Replaced missing `python3` invocations in `00-sweethome3d.sh` with
  `jq` (guaranteed by `bashio`) for HA auto-detection and JSON escaping.
- Fixed `TabBar.vue` logo broken under HA Ingress (absolute
  `/ha-sweethome3d-logo.svg` → relative `./ha-sweethome3d-logo.png`).

### Added
- Best-effort first-boot sidebar auto-enable (`ingress_panel: true` via
  Supervisor API, guarded by `/data/.sidebar_panel_initialized` so user
  sidebar preferences are always respected on subsequent restarts).
- Automated Vitest contract tests (`sidebarIconContract.test.ts`) and
  `verify.{sh,ps1}` checks for sidebar/icon invariants.

### Changed
- Optimized brand assets: square `256×256` `icon.png`, retina `512×476`
  `logo.png`, and lightweight `64×64` `www/ha-sweethome3d-logo.png`
  (replacing the 1.28 MB auto-traced `www/ha-sweethome3d-logo.svg`).

## [1.1.2] - 2026-07-11

### Added
- "Add to Dashboard" feature: from the 3D Visualizer tab, write an
  ingress-aware `iframe` Lovelace card pointing at the selected home's
  live Unity scene into any HA dashboard/view. Backed by a native
  PHP WebSocket client (`www/lib/LovelaceWs.php`) for `lovelace/config`,
  `lovelace/config/save`, `lovelace/dashboards/list`, and
  `lovelace/resources*` — no REST fallback exists in HA Core. New PHP
  endpoints `listDashboards.php` and `addDashboardCard.php`. On
  YAML-mode/`sections`-layout views or any WS failure, returns the card
  JSON so the UI shows a copy-paste fallback.
- Custom sidebar logo and HA frontend icon module
  (`ha-sweethome3d-logo.svg`, `ha-sweethome3d-icons.js`, registered as
  a Lovelace resource via `registerIcon.php` at container start) so
  `panel_icon: custom:ha-sweethome3d:logo` in `config.yaml` resolves in
  the HA frontend instead of falling back to a blank icon.
- Local deployment tooling: `scripts/deploy-local.{ps1,sh}`,
  `scripts/setup.sh`, `scripts/verify.sh`, `.env.example`,
  `LOCAL_DEPLOYMENT.md`, `docs/testing-entity-selector.md`. Lets
  developers run the addon without a full HA instance.

### Fixed
- Entity selector dropdown in the furniture dialog now populates when the
  addon is deployed under HA Ingress. The frontend's `fetch()` was using an
  absolute path (`/haApiProxy.php`) that resolved to the HA host root,
  bypassing the Ingress prefix; switched to a relative path
  (`haApiProxy.php`) so the request lands on the addon's nginx/php-fpm.
  No per-user configuration needed — the PHP proxy's `SUPERVISOR_TOKEN`
  path already handles any HA instance.

### Removed
- Effect Radius slider and all its export-pipeline entanglements:
  - `FurnitureDialogEnhancer.vue`: dropped the radius row, `onRadiusInput`
    handler, and `.ha-effect-radius-*` / `.ha-range-*` CSS.
  - `furnitureStore.ts`: dropped the `effectRadius` ref, load/reset, and
    return entry.
  - `unity-export-utils.js`: dropped the `effectRadius` / `propagationType`
    / `affectedArea` emit block in `extractDeviceMetadata` and deleted 11
    now-orphaned static methods (`extractEffectPropagation`,
    `calculateAffectedArea`, `calculateRoomFilledArea`,
    `calculateCircularArea`, `calculateSquareArea`,
    `calculateDirectionalArea`, `findRoomContaining`, `isPointInRoom`,
    `sampleWallConstrainedPoints`, `pathCrossesWalls`,
    `lineSegmentsIntersect`). File shrank from 996 → 709 lines.
  - Removed the commented-out `<script src="lib/effect-radius-renderer.js">`
    vestige from all three `index.html` copies.
  - Updated `AGENTS.md` to reflect the removed fields and methods.
  - Existing `home-*_devices.json` seed files still carry stale
    `effectRadius` / `affectedArea` keys; live export overwrites them on
    next run, and Unity's JSON deserializer ignores unknown fields.


## [1.1.1] - 2026-04-30

### Changed
- Renamed addon from `SweetHome3D` to `HASweetHome3D`. Updated the
  display name, sidebar panel title, and internal slug (`sweethome3d`
  → `hasweethome3d`).

### Added
- Addon `logo.png` and `icon.png` for the Home Assistant addon store
  page and sidebar/store thumbnail.

## [1.1.0] - 2026-04-29

### Changed
- Addon is now ingress-only and embeds in the Home Assistant sidebar.
  Removed the public `8099/tcp` port mapping and the external `webui`
  URL — the addon is reached exclusively through the HA sidebar entry
  via Home Assistant Ingress.

## [1.0.0] - 2025-10-15

### Added
- Initial release of SweetHome3D Home Assistant Add-on
- Complete SweetHome3D JS application integration
- PHP backend support for file operations
- Nginx web server configuration
- Home Assistant sidebar integration
- Configurable PHP settings (memory limit, execution time, file upload sizes)
- Support for all Home Assistant architectures (amd64, aarch64, armv7, armhf, i386)
- Automatic data directory creation with proper permissions
- Save and load functionality for home designs
- Complete furniture and texture catalogs

### Features
- Web-based 3D home design interface
- Real-time 2D plan editing with 3D preview
- Furniture placement and arrangement
- Texture and material application
- File import/export capabilities
- Multi-language support
