# Thesis Evolution Log (`ha-sweethome3d`)

Concise ledger of **architectural evolutions and core engineering trade-offs** in `ha-sweethome3d` that should be reflected in `../smart-home-thesis-intro/`.

- Log **genuine evolutions, protocol shifts, and design trade-offs** only (skip routine CSS tweaks or minor bugfixes).
- `../smart-home-thesis-intro/scripts/check-code-sync.py` reads every **`[ ] Pending`** entry automatically.
- Mark entries **`[x] Covered`** once reflected in the thesis/papers.

## Entry Template

```markdown
### YYYY-MM-DD — Short Evolution Title
- **Status**: `[ ] Pending`
- **Before → After**: Previous approach → new approach
- **Rationale / Trade-off**: Why the change was made and what trade-off it introduces
- **Affected Files**: `www-vue/src/...` or `sweethome3d/www/...`
- **Suggested Thesis Target**: Chapter / Paper / Diagram / Listing
```

---

## Recorded Evolutions

### 2026-03 — Inline HTML/JS Augmentation to Non-Invasive Vue 3 Overlay
- **Status**: `[x] Covered`
- **Before → After**: Polling `setInterval` + inline HTML injected into `sweethome3d/www/index.html` → standalone **Vue 3.5 + TypeScript + Pinia** overlay (`www-vue/`) using `MutationObserver` + `<Teleport>` into live SweetHome3D dialogs without modifying `sweethome3d.min.js`.
- **Rationale / Trade-off**: Decouples custom IoT authoring UI from the 2.5 MB minified upstream core while keeping upgrade compatibility; trades a narrow DOM selector dependency (`.home-furniture-dialog`, `[data-name="name-and-price-panel"]`).
- **Affected Files**: `www-vue/src/composables/useFurnitureDialog.ts`, `www-vue/src/components/dialogs/FurnitureDialogEnhancer.vue`
- **Suggested Thesis Target**: `Chapters/6. Discussion.tex`, `Paper-1-Authoring/Paper-1-Authoring.tex`

### 2026-06 — Native PHP RFC6455 Lovelace WebSocket Client (`LovelaceWs.php`)
- **Status**: `[ ] Pending`
- **Before → After**: Attempted REST calls to Supervisor API / manual iframe YAML copy-paste → dependency-free RFC6455 PHP WebSocket client (`LovelaceWs.php`) over `ws://supervisor/core/websocket` powering one-click "Add to Dashboard" (`addDashboardCard.php`) and sidebar icon registration (`registerIcon.php`), plus standalone `?homeId=` Unity iframe loading.
- **Rationale / Trade-off**: HA Core exposes Lovelace management exclusively over WebSocket (no REST endpoint); zero-dependency PHP avoids adding Python/Composer to the Alpine container, requiring `clear_env = no` in `php-fpm.conf` and graceful fallback for YAML/`sections` dashboards.
- **Affected Files**: `sweethome3d/www/lib/LovelaceWs.php`, `sweethome3d/www/addDashboardCard.php`, `sweethome3d/www/listDashboards.php`, `sweethome3d/rootfs/etc/php82/php-fpm.conf`
- **Suggested Thesis Target**: `Chapters/3. Development.tex`, `Chapters/6. Discussion.tex`, `Figures/diagrams/dashboard-integration-flow.puml`

### 2026-11 — Direct Blob Export Pipeline, Deduplicated `fetch()` & Ingress-Safe Dialogs
- **Status**: `[x] Covered`
- **Before → After**: Global `URL.createObjectURL` / `HTMLAnchorElement.prototype.click` monkey-patching + `ZIPTools.getZIP` + native `window.confirm()`/`alert()` + `piece.getCatalogId()`-only device detection → direct `{ download: false }` Blob return from `OBJExporter`/`UnityExportUtilities`, `fetch()` with `AbortController` timeout and per-export ZIP deduplication (`URLContent` fallback for `indexeddb://`/`localstorage://`), unified multi-source HA `catalogId` resolution, in-DOM Vue confirmation modals/toasts, and atomic validated writes in `writeData.php`.
- **Rationale / Trade-off**: Eliminates intermittent silent cancellations inside HA Ingress iframes, double-click prototype corruption, `ZIPTools.runningRequests` Promise hangs, and missed renamed HA devices; keeps `{ download: true }` as the default for backward compatibility with console/local downloads.
- **Affected Files**: `www-vue/src/components/ExportButtons.vue`, `sweethome3d/www/lib/objExporter.js`, `sweethome3d/www/lib/unity-export-utils.js`, `sweethome3d/www/writeData.php`, `www-vue/src/views/UnityView.vue`, `sweethome3d/rootfs/etc/nginx/nginx.conf`
- **Suggested Thesis Target**: `Chapters/5.1.3 Authoring Tool.tex`, `Figures/diagrams/authoring-export-flow.puml`, `Figures/diagrams/frontend-tier-detail.puml`, `Figures/diagrams/three-tier-component.puml`

### 2026-11 — Hardened HA Sidebar Ingress & Custom Vector Icon Pipeline (v1.1.3–1.1.4)
- **Status**: `[x] Covered`
- **Before → After**: Broken `panel_icon: custom:ha-sweethome3d:logo` + legacy `config:rw` mount + unclosed SVG strokes + HA `<ha-icon>` `_legacy = true` latch + non-idempotent WS registration + absolute `/ha-sweethome3d-logo.svg` → single-colon `panel_icon: hasweethome3d:logo`, `homeassistant_config:rw` mount, closed 24×24 monochrome isometric smart-home SVG path registered on `window.customIcons` & `window.customIconsets` with explicit `_legacy = false` unlatch (`mdi:blank` rAF fallback), same-origin Ingress cold-reload bootstrap (`ensureParentSidebarIcon`), idempotent `lovelace/resources/update` + Core-boot retry (`registerIcon.php` exit codes `0`/`1`/`2`), first-boot `ingress_panel` activation under `hassio_role: default`, `panel_admin: false` locked in CI, and Ingress-safe relative `64×64` PNG branding.
- **Rationale / Trade-off**: Home Assistant `<ha-icon>` splits icons on `:` into 2 segments, renders monochrome `nonzero`-filled `<path>`s without strokes, and latches `_legacy = true` if evaluated before Lovelace resources load; clearing `_legacy` plus same-origin Ingress parent-window bootstrapping works for both admin and non-admin users without mutating `configuration.yaml`, while preserving `hassio_role: default` avoids a Supervisor security-rating penalty.
- **Affected Files**: `sweethome3d/config.yaml`, `sweethome3d/www/ha-sweethome3d-icons.js`, `www-vue/src/utils/ensureSidebarIcon.ts`, `www-vue/src/main.ts`, `sweethome3d/www/lib/LovelaceWs.php`, `sweethome3d/www/lib/registerIcon.php`, `sweethome3d/rootfs/etc/cont-init.d/00-sweethome3d.sh`, `www-vue/src/components/layout/TabBar.vue`
- **Suggested Thesis Target**: `Chapters/5.1.2 Deployment.tex`, `Chapters/7. Conclusion.tex`, `Figures/diagrams/addon-initialization.puml`, `user-testing/USER_STUDY_FACILITATOR_GUIDE*.md`

### 2026-12-06 — Smart Air Conditioner Catalog Asset & Domain-Prioritized Climate Authoring
- **Status**: `[ ] Pending`
- **Before → After**: Sensor/light/switch-only HA catalog + domain-agnostic entity autocomplete → multi-material decimated 3D wall-mounted AC catalog asset (`#113 ha_climate_ac`, 2.8k faces, ~40 KB ZIP, authentic 80×25×30 cm at 210 cm elevation), `air_conditioner` export contract in `unity-export-utils.js`, and domain-prioritized `EntitySelector` (`climate.*` for ACs, `light.*` for switches) in `FurnitureDialogEnhancer.vue`.
- **Rationale / Trade-off**: Baking 3 clean MTL materials (`ac_body`/`ac_trim`/`ac_vent`) sampled from the Meshy texture avoids shipping a 3.7 MB PNG inside every exported home ZIP while preserving dark louver detail; domain-prioritized sorting speeds up Mitsubishi AY pairing without blocking non-standard entity IDs.
- **Affected Files**: `sweethome3d/www/lib/resources/DefaultFurnitureCatalog.json`, `sweethome3d/www/lib/resources/models/ha-air-conditioner.{zip,png}`, `sweethome3d/www/lib/unity-export-utils.js`, `www-vue/src/utils/deviceDetection.ts`, `www-vue/src/stores/furnitureStore.ts`, `www-vue/src/components/common/EntitySelector.vue`, `www-vue/src/components/dialogs/FurnitureDialogEnhancer.vue`
- **Suggested Thesis Target**: `Chapters/5.1.3 Authoring Tool.tex`, `Paper-1-Authoring/Paper-1-Authoring.tex`

### 2026-12-06: Multi-Entity BLE Motion/Illuminance/Battery Authoring & Watertight Catalog Assets (Shelly BLU Motion `SBMO-003Z`)
- **Status**: `[x] Synced`
- **Before → After**: Single-entity `haEntityId` sensor authoring + ~3 MB uncompressed PNG catalog ZIPs (`#104`/`#106` with stale `modelSize` and a stray non-manifold face on `#106`) → watertight, JPEG-compressed motion catalog assets (~95% smaller, `boundary_edges == 0`), explicit split between motion-only `#104 ha_sensor_motion` (`motion_sensor`: `haEntityId` + optional `batteryEntityId`) and combo `#106 ha_sensor_motion_light` (`motion_light_sensor`: `haEntityId` + optional `illuminanceEntityId` & `batteryEntityId`) with sibling auto-suggestion (`suggestSiblingMotionEntities`), and uniform OBJ + multi-entity `_devices.json` export matching all other devices.
- **Rationale / Trade-off**: Validates Bluetooth BLE / BTHome (Shelly BLU Motion `SBMO-003Z`) as a 4th transport protocol alongside Zigbee, Wi-Fi, and Cloud MELCloud without adding protocol-specific code or device-specific exporter branches; gating illuminance strictly to `#106` keeps standalone `#104` PIR sensors free of unused lux fields while sharing motion and battery mechanics.
- **Affected Files**: `sweethome3d/www/lib/resources/DefaultFurnitureCatalog.json`, `sweethome3d/www/lib/resources/models/ha-sensor-motion*.zip`, `sweethome3d/www/lib/unity-export-utils.js`, `www-vue/src/utils/deviceDetection.ts`, `www-vue/src/stores/furnitureStore.ts`, `www-vue/src/components/common/EntitySelector.vue`, `www-vue/src/components/dialogs/FurnitureDialogEnhancer.vue`
- **Suggested Thesis Target**: `Chapters/5.1.3 Authoring Tool.tex`, `Chapters/6. Discussion.tex`, `Paper-1-Authoring/Paper-1-Authoring.tex`

### 2026-12-08 — Uniform 1024px JPEG Catalog Texture Pipeline, 1,829-Face AC Remesh & Optimized WebGL Build Sync
- **Status**: `[x] Covered`
- **Before → After**: 10 legacy HA catalog ZIPs embedding 2048×2048 uncompressed PNGs (1.8–3.2 MB each) + 5,000-face `ha-air-conditioner.zip` (`26.55 MB` total across 11 catalog ZIPs; `8.97 MB` sample `_geometry.zip`; `14.69 MB` Brotli Unity build) → uniform `1024×1024` RGB JPEG (`quality=88`) catalog textures + normalized 1,829-face `ha-air-conditioner.zip` (`1.68 MB` total across 11 catalog ZIPs, **-93.7%**; `892 KB` sample `_geometry.zip`, **-90.1%**), synced DPR-capped (`<=2`) `index.html`, and synced `11.75 MB` (**-20.0%**) verified Brotli WebGL build across both `unity-build/` and `sweethome3d/www/unity-visualizer/`.
- **Rationale / Trade-off**: All 10 legacy models use opaque `d 1.0` materials (RGBA alpha was only Meshy UV-gutter padding); preserving `1024×1024` resolution and leaving all external SweetHome3D sidebar UI icon PNGs untouched keeps device look and UI feel visually indistinguishable while cutting exported home download sizes by ~10×.
- **Affected Files**: `sweethome3d/www/lib/resources/models/ha-*.zip`, `unity-build/{index.html,Build/*}`, `sweethome3d/www/unity-visualizer/{index.html,Build/*}`
- **Suggested Thesis Target**: `Chapters/5.1.3 Authoring Tool.tex`, `Chapters/6. Discussion.tex`

### 2026-12-09 — Lightweight LLM Authoring Assistant, Calibrated `HomeSpec` Engine & MCP Evaluation (v1.2.0)
- **Status**: `[x] Covered`
- **Before → After**: Manual wall/room/furniture drawing, per-device entity pairing, and ceiling-clipping light defaults (`#107`/`#112` at `250 cm`) → end-to-end AI-assisted smart-home authoring (text/voice, 2-stage vision floor-plan import, zero-LLM HA Quick Auto-Layout, and Co-Editor with selection IDs & conversational memory) backed by a canonical meter-based `HomeSpec`/`HomePatch` DSL, calibrated device-grouped HA context + 4-layer deterministic validator (ceiling-headroom clamping `elevation + height <= wallHeight`, inward wall-normal rules, `#107` at `225 cm` / `#112` at `240 cm`) + 2-retry repair loop, live SweetHome3D `CompoundEdit` compiler, Ingress-native dual-source BYOK + HA `ai_task` PHP SSE proxy (`LlmClient.php`, `LlmConfigStore.php`, `ToolSearch.php`), and hardened `PathGuard.php` + 32-bit-safe `LovelaceWs.php`.
- **Rationale / Trade-off**: Keeps the entire authoring stack inside Alpine 3.20 + Nginx + PHP 8.2-FPM + Vue 3.5 with zero Python/Node container runtime and strict Ingress-only port `8099`; an opt-in isolated `:8100` MCP Streamable HTTP (`2025-03-26`) server was prototyped and empirically evaluated, then excluded from the production add-on (and documented as thesis evaluation/future work) because headless `.sh3x` generation breaks the browser-backed Unity OBJ/JSON export loop, risks clobbering live SH3D canvases, and introduces ~1,300 LOC of dual-compiler drift until Unity supports native `HomeSpec` loading.
- **Affected Files**: `www-vue/src/ai/*`, `www-vue/src/components/ai/*`, `www-vue/src/stores/aiStore.ts`, `www-vue/src/composables/useUnityExport.ts`, `sweethome3d/www/lib/{PathGuard,LlmConfigStore,LlmClient,ToolSearch,LovelaceWs}.php`, `sweethome3d/www/{llmConfig,llmStream,haRegistry,homeSnapshot}.php`, `sweethome3d/www/lib/resources/DefaultFurnitureCatalog.json`, `sweethome3d/rootfs/etc/nginx/nginx.conf`, `sweethome3d/config.yaml`
- **Suggested Thesis Target**: `Chapters/5.1 Technical Investigation.tex`, `Chapters/5.1.2 Deployment.tex`, `Chapters/5.1.3 Authoring Tool.tex`, `Chapters/6. Discussion.tex`, `Chapters/7. Conclusion.tex`

### 2026-12-13 — Multi-Provider BYOK Vault, Provider Protocol Hardening & Unified Neutral Authoring UI
- **Status**: `[x] Covered`
- **Before → After**: Single-dropdown provider selector, vault-wide key wipe, `devAiMiddleware.ts` schema/Anthropic parity gaps, and violet-tinted emoji-decorated AI panels → simultaneous multi-key AES-256-GCM vault (`savedKeys`, provider-scoped `DELETE ?provider=`, per-provider `providerModels` memory, and `OPENROUTER_API_KEY`/`GEMINI_API_KEY`/`ANTHROPIC_API_KEY` dev fallbacks), hardened OpenRouter/Gemini/Anthropic adapters (Anthropic recursive schema normalization + direct `forced_tool` routing + `8192` `max_tokens` + turn coalescing + HTTP `529` mapping; Gemini `models/` stripping + direct Tier 2 `json_object` bypass for unconstrained `HomePatch` schemas + array-wrapped `400 API_KEY_INVALID` → `AUTH_INVALID`; OpenRouter modality/pricing parsing + mid-stream SSE error abort), and a unified neutral dark-slate token UI (`ai-tokens.css`, `ProviderIcon.vue`, first-class BYOK provider selector grid).
- **Rationale / Trade-off**: Keeping `sweethome3d/config.yaml` compact while persisting simultaneous BYOK keys in `/data/llm/secrets.enc` avoids bloating the Home Assistant Supervisor configuration schema while letting users switch freely between OpenRouter, Gemini, and Claude without re-entering credentials or losing per-provider model selections.
- **Affected Files**: `sweethome3d/www/lib/{LlmConfigStore,LlmClient}.php`, `sweethome3d/www/llmConfig.php`, `www-vue/devAiMiddleware.ts`, `www-vue/src/ai/{llmService,errors}.ts`, `www-vue/src/styles/ai-tokens.css`, `www-vue/src/components/ai/{ProviderIcon,AiSettingsSection,AiOnboardingWizard,AiCoEditorDrawer,AiProgressStepper,AiErrorBanner,BlueprintPreview}.vue`, `www-vue/src/views/SettingsView.vue`, `www-vue/src/components/layout/TabBar.vue`, `tests/php/run.php`, `.github/workflows/ci-checks.yml`
- **Suggested Thesis Target**: `Chapters/5.1.2 Deployment.tex`, `Chapters/5.1.3 Authoring Tool.tex`, `Chapters/5.1.6 CI-CD Pipeline.tex`, `Figures/diagrams/ai-authoring-architecture.tex`
