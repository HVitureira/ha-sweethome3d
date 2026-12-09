# SweetHome3D Home Assistant Add-ons Repository

This repository contains Home Assistant add-ons for SweetHome3D integration.

## Add-ons

### SweetHome3D

SweetHome3D is a free interior design application that helps you place your furniture on a house 2D plan, with a 3D preview. This add-on brings the JavaScript version of SweetHome3D directly to your Home Assistant installation.

## Installation

1. In Home Assistant, go to **Supervisor** > **Add-on Store**
2. Click the three dots menu (⋮) in the top right
3. Select **Repositories**
4. Add this repository URL: `https://github.com/HVitureira/ha-sweethome3d`
5. Click **Add**
6. Find "SweetHome3D" in the add-on store and click **Install**

## Local Deployment (without publishing)

To deploy this addon directly to a Home Assistant instance **without publishing** to GitHub or any addon store, see the [Local Deployment Guide](LOCAL_DEPLOYMENT.md). This uses the Samba Share addon to copy the built addon files into HA's local addons directory.

## Usage

After installation:
1. Start the SweetHome3D add-on
2. Click "SweetHome3D" in the Home Assistant sidebar
3. Begin designing your home interior

## Publishing to GitHub (Open Source Release)

Home Assistant Add-ons are installed via the **Supervisor Add-on Store** (not HACS). When a user adds your GitHub repository to their Add-on Store, their Home Assistant instance clones the repository and builds the Docker image locally.

Because the Docker image is built locally on the user's machine, **all compiled web assets must be committed to the repository**.

Before pushing a new release to GitHub:
1. Run the `setup.sh` script (or `deploy-local.ps1` on Windows) to build the latest Vue frontend and sync the Unity assets into the `sweethome3d/www/` folder.
2. Commit the changes in `sweethome3d/www/assets/` and `sweethome3d/www/unity-visualizer/`.
3. Push to GitHub.

Users can then install your add-on by adding `https://github.com/HVitureira/ha-sweethome3d` to their Add-on Store repositories.

## Development

### Prerequisites

- Node.js 18+
- Docker (for local container testing)

### Project Structure

```
ha-sweethome3d/
├── www-vue/                  # Vue 3.5 frontend source (TypeScript 5.9 + Pinia)
│   ├── src/
│   │   ├── ai/               # HomeSpec/Patch engine, 113-item catalogIndex, haMatcher, 4-layer validator, SH3D compiler, multimodal & repair loop
│   │   ├── components/ai/    # AI Onboarding Wizard, Co-Editor Drawer, Settings, BlueprintPreview, ProgressStepper & ErrorBanner
│   │   ├── composables/      # Shared useUnityExport, useFurnitureDialog
│   │   └── stores/           # aiStore, furnitureStore, settingsStore
│   ├── devAiMiddleware.ts    # Vite dev middleware emulating llmConfig/llmStream/haRegistry/homeSnapshot/llms.txt
│   ├── tests/                # Vitest unit & contract suites
│   ├── dist/                 # Build output (generated)
│   └── package.json
├── sweethome3d/
│   ├── www/                  # Served by the container (SH3D + built Vue assets)
│   │   ├── assets/           # ← Vue build output goes here
│   │   ├── index.html        # Main HTML (references Vue bundle)
│   │   ├── haApiProxy.php    # HA API proxy for entity selector
│   │   ├── haRegistry.php    # Normalized HA floors/areas/devices/entities/aiTasks
│   │   ├── llmConfig.php     # Dual-source AI config, noise-filtered /models & live test probe
│   │   ├── llmStream.php     # SSE streaming proxy + BM25 large-home tool loop
│   │   ├── homeSnapshot.php  # Rolling pre-apply .sh3x safety snapshots
│   │   ├── mcp.php           # Opt-in isolated :8100 MCP Streamable HTTP server
│   │   ├── llms.php          # /llms.txt agent discovery guide
│   │   ├── unity-visualizer/ # ← Unity WebGL files baked into Docker image (see below)
│   │   └── lib/              # SweetHome3D JS + PHP libraries (PathGuard, LlmClient, LlmConfigStore, LovelaceWs, ToolSearch, HomeSpecSh3x)
│   ├── Dockerfile            # Build context is ./sweethome3d — cannot reach unity-build/
│   ├── config.yaml           # HA addon manifest
│   └── rootfs/               # Container filesystem (nginx :8099 + isolated :8100, PHP 8.2-FPM, init scripts)
├── unity-build/              # Unity WebGL output target (dev server reads from here)
├── test-data/                # Local test files (.sh3x homes, device JSONs)
├── test-config.example       # Example addon options
└── docker-compose.yml        # Local Docker testing
```

### Building the Application

We use automation scripts to handle building the Vue frontend, copying Unity assets, and preparing the files for Docker or HA deployment.

**For Windows (PowerShell):**
```powershell
.\scripts\deploy-local.ps1
```

**For Linux / macOS:**
```bash
./scripts/setup.sh
```

These scripts will automatically:
1. Build the Vue application.
2. Sync the compiled `dist/` into `sweethome3d/www/assets/`.
3. Sync Unity WebGL builds into `sweethome3d/www/unity-visualizer/`.
4. Fix script execution line endings.

> **Note**: For Linux/Mac users, `setup.sh` only prepares the files. If you want to transfer them directly to a local Home Assistant instance, use `deploy-local.sh` instead.

### Vite Dev Server (fast iteration)

For frontend development without Docker:

```bash
cd www-vue
npm run dev
```

This starts a Vite dev server with hot-reload. SH3D library files are served
from `sweethome3d/www/` (configured as `publicDir`), and PHP endpoints are
emulated by Vite middleware using `test-data/`.

To enable the HA entity selector in dev mode, configure your HA address and
long-lived access token in the Settings tab of the app (or `test-data/ha-config.json`).

To test the **AI Authoring Assistant** in `npm run dev` without Docker, configure a provider in the in-app **Settings** tab (saved to gitignored `.llm-dev-config.json`) or export environment variables (`LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_BASE_URL`) before running `npm run dev`. `devAiMiddleware.ts` emulates `llmConfig.php`, `llmStream.php`, `haRegistry.php` (with a built-in dev sample topology fallback), `homeSnapshot.php`, and `/llms.txt`.

### Unity WebGL Build — Two Folders Explained

There are **two separate Unity-related folders** with different purposes:

| Folder | Used by | Role |
|--------|---------|------|
| `unity-build/` | Vite dev server (`npm run dev`) | **Unity output target.** Set this as your Unity WebGL build path. The Vite dev server reads directly from here and serves it at `/unity-visualizer/`. |
| `sweethome3d/www/unity-visualizer/` | Docker / production | **What gets baked into the Docker image.** The Dockerfile uses `COPY www/ /var/www/html/` — its build context is `./sweethome3d`, so it cannot reach `unity-build/` at the repo root. |

**Why the split?** The Dockerfile's build context is `./sweethome3d` for security/portability reasons. `unity-build/` lives at the repo root and is outside that context, so it can never be directly copied by Docker.

**Workflow after every Unity build:**

```bash
# From ha-sweethome3d/ root — sync unity-build/ → sweethome3d/www/unity-visualizer/
# (PowerShell)
Copy-Item -Path "unity-build\Build\*"          -Destination "sweethome3d\www\unity-visualizer\Build\"          -Recurse -Force
Copy-Item -Path "unity-build\StreamingAssets\*" -Destination "sweethome3d\www\unity-visualizer\StreamingAssets\" -Recurse -Force
Copy-Item -Path "unity-build\index.html"        -Destination "sweethome3d\www\unity-visualizer\index.html"      -Force

# (bash/macOS/Linux)
cp -r unity-build/Build/*          sweethome3d/www/unity-visualizer/Build/
cp -r unity-build/StreamingAssets/* sweethome3d/www/unity-visualizer/StreamingAssets/
cp    unity-build/index.html        sweethome3d/www/unity-visualizer/index.html
```

Then rebuild Docker so it picks up the new files:

```bash
docker-compose up --build
```

> **Dev server does not need this step** — `npm run dev` reads from `unity-build/` directly via the `unity-visualizer-static` Vite plugin.

### Local Docker Testing

```bash
# 1. Create local config from example
cp test-config.example test-config.local

# 2. Edit test-config.local with your HA credentials (and optional llm_* / mcp_* options):
#    "homeassistant_address": "192.168.1.100:8123"
#    "homeassistant_token": "YOUR_LONG_LIVED_TOKEN"
#    "llm_provider": "openrouter", "llm_api_key": "sk-or-...", "llm_model": ""
#    "mcp_enabled": false, "mcp_token": ""

# 3. Sync Unity build to Docker folder (see above)

# 4. Build and run
docker-compose up --build

# 5. Open http://localhost:8099
```

### Preparing a Merge to Master

Run these steps to ensure the built assets are up to date:

```bash
# From the repo root (ha-sweethome3d/)

# 1. Build the Vue frontend
cd www-vue && npm run build && cd ..

# 2. Sync built assets
rm -f sweethome3d/www/assets/index-*.js sweethome3d/www/assets/index-*.css
cp www-vue/dist/assets/* sweethome3d/www/assets/

# 3. Update index.html references (get the new filenames)
NEW_JS=$(ls sweethome3d/www/assets/index-*.js | xargs -n1 basename)
NEW_CSS=$(ls sweethome3d/www/assets/index-*.css | xargs -n1 basename)
echo "Update sweethome3d/www/index.html with:"
echo "  JS:  ./assets/$NEW_JS"
echo "  CSS: ./assets/$NEW_CSS"

# 4. Verify Docker build works
docker-compose up --build
```

After verifying locally, commit the updated files:
- `sweethome3d/www/assets/index-*.js`
- `sweethome3d/www/assets/index-*.css`
- `sweethome3d/www/index.html` (updated script/link tags)
- Any changed source files in `www-vue/src/`

## AI Agent Setup

This repository is standalone and pre-configured for **Antigravity**, **Claude Code**, **Cursor**, **OpenCode**, and **GitHub Copilot / Codex** using a 3-tier Progressive Disclosure layout and **CodeGraph MCP** (`@colbymchenry/codegraph`).

### 1. One-Command Bootstrap (macOS/Linux & Windows)

```bash
# macOS / Linux
./scripts/ai-setup.sh
```

```powershell
# Windows (PowerShell)
.\scripts\ai-setup.ps1
```

Running `ai-setup` automatically:
1. Installs pinned public skills from [skills.manifest.json](skills.manifest.json) via `npx skills add`
2. Bridges `.agents/skills/*` → `.claude/skills/*` (symlinks on macOS/Linux, admin-free NTFS Junctions on Windows) for Claude Code
3. Installs `@colbymchenry/codegraph` (if missing) and indexes `www-vue/src/`, PHP endpoints, and custom export JS into `.codegraph/` (excluding `sweethome3d.min.js`, `node_modules/`, and built bundles via [codegraph.json](codegraph.json))
4. Registers the `codegraph` MCP server in Antigravity's global `mcp_config.json` (Claude Code, Cursor, and OpenCode read committed `.mcp.json`, `.cursor/mcp.json`, and `opencode.json`)
5. Runs [scripts/check-ai-setup.py](scripts/check-ai-setup.py) to enforce Progressive Disclosure budgets and LF script endings

### 2. Skills Inventory

| Skill | Type | Source / Location | Purpose |
| :--- | :--- | :--- | :--- |
| `new-ha-device` | Local (committed) | [.agents/skills/new-ha-device/SKILL.md](.agents/skills/new-ha-device/SKILL.md) | Add/replace HA 3D smart device models & update `DefaultFurnitureCatalog.json` |
| `release-and-deploy-addon` | Local (committed) | [.agents/skills/release-and-deploy-addon/SKILL.md](.agents/skills/release-and-deploy-addon/SKILL.md) | Build Vue, sync Unity assets, verify LF/assets, deploy to HA or GitHub |
| `vue-best-practices`, `vue-pinia-best-practices` | Public (manifest) | `npx skills add vuejs-ai/skills --skill vue-best-practices --skill vue-pinia-best-practices -y` | Modern Vue 3 Composition API, TypeScript & Pinia patterns |
| `vite` | Public (manifest) | `npx skills add antfu/skills --skill vite -y` | Vite 6 plugins & middleware patterns |
| `diagnosing-bugs`, `handoff` | Public (manifest) | `npx skills add mattpocock/skills --skill diagnosing-bugs --skill handoff -y` | Structured debugging & session handoff |

### 3. Verification & Maintenance Scripts

| Script | macOS / Linux | Windows | Purpose |
| :--- | :--- | :--- | :--- |
| Verify add-on, Vue & LF endings | `./scripts/verify.sh --full` | `.\scripts\verify.ps1` | Checks config, hashed Vue assets, `vue-tsc`, LF endings, Unity `index.html` sync |
| Audit AI setup & budgets | `python3 scripts/check-ai-setup.py` | `python scripts/check-ai-setup.py` | Enforces Tier 0/1/2 size budgets, valid JSON/frontmatter, LF scripts |
| Refresh CodeGraph index | `codegraph sync` | `codegraph sync` | Updates local `.codegraph/` AST index after refactors |

### 4. Relevant AI Files & Companion Repos

- **Standing Rules**: [AGENTS.md](AGENTS.md) · [CLAUDE.md](CLAUDE.md)
- **Subtree Rules**: [www-vue/AGENTS.md](www-vue/AGENTS.md) · [sweethome3d/AGENTS.md](sweethome3d/AGENTS.md)
- **Cursor Glob Rules**: [.cursor/rules/vue-overlay.mdc](.cursor/rules/vue-overlay.mdc) · [.cursor/rules/php-ha-backend.mdc](.cursor/rules/php-ha-backend.mdc) · [.cursor/rules/sh3d-export.mdc](.cursor/rules/sh3d-export.mdc)
- **MCP & Harness Configs**: [.mcp.json](.mcp.json) · [.cursor/mcp.json](.cursor/mcp.json) · [opencode.json](opencode.json) · [skills.manifest.json](skills.manifest.json)
- **Deep References (Tier 2)**: [docs/ai/addon-practices.md](docs/ai/addon-practices.md) · [docs/ai/vue-overlay.md](docs/ai/vue-overlay.md) · [docs/ai/export-pipeline.md](docs/ai/export-pipeline.md) · [docs/ai/lovelace-ws.md](docs/ai/lovelace-ws.md) · [docs/ai/known-gotchas.md](docs/ai/known-gotchas.md) · [docs/ai/thesis-evolution-log.md](docs/ai/thesis-evolution-log.md) · [docs/ai/mcp-setup.md](docs/ai/mcp-setup.md)
- **Recommended Side-by-Side Sibling Repos**: `../smart-home-visualizer/` (Unity 6 visualizer) · `../smart-home-thesis-intro/` (thesis & papers)

## Support

For issues with these add-ons, please [open an issue](https://github.com/HVitureira/ha-sweethome3d/issues) on GitHub.

## License

This project is licensed under the GPL-2.0 License - see the [LICENSE](LICENSE) file for details.
