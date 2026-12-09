# HASweetHome3D — Home Assistant Add-on

![Supports aarch64 Architecture][aarch64-shield] ![Supports amd64 Architecture][amd64-shield] ![Supports armhf Architecture][armhf-shield] ![Supports armv7 Architecture][armv7-shield] ![Supports i386 Architecture][i386-shield]

[aarch64-shield]: https://img.shields.io/badge/aarch64-yes-green.svg
[amd64-shield]: https://img.shields.io/badge/amd64-yes-green.svg
[armhf-shield]: https://img.shields.io/badge/armhf-yes-green.svg
[armv7-shield]: https://img.shields.io/badge/armv7-yes-green.svg
[i386-shield]: https://img.shields.io/badge/i386-yes-green.svg

## About

**HASweetHome3D** is a Home Assistant–integrated fork of the JavaScript version of [SweetHome3D](http://www.sweethome3d.com/), the free interior design application for placing furniture on a 2D floor plan with a 3D preview.

On top of the upstream editor, this add-on adds a **smart-home device catalog** (sensors, switches, lights) whose pieces can be linked to Home Assistant entity IDs, and an **export pipeline** that produces an OBJ + JSON bundle consumable by a Unity-based digital-twin visualizer. The add-on runs ingress-only and embeds in the HA sidebar.

## Features

- Full SweetHome3D JS floor plan editor (walls, rooms, furniture, 3D preview)
- Smart-home device catalog (`ha_*` IoT pieces) with HA entity-ID binding per device
- **AI Authoring Assistant** — generate or iteratively edit floor plans via text, voice, floor-plan sketches, or room photos, with 2D SVG blueprint previews, atomic `Ctrl+Z` undo, pre-apply snapshots, and deterministic HA device linking
- Zero-API-key **Quick Auto-Layout from HA Areas** and optional native **Home Assistant `ai_task`** integration
- Opt-in isolated **MCP Server** (port `8100`, disabled by default) for authoring from Claude Desktop, Cursor, or OpenCode
- OBJ + MTL geometry and device metadata JSON export for the Unity digital-twin visualizer
- Embedded ingress sidebar entry — `:8099` is never published to the host
- Save and load your home designs
- PHP backend for file operations
- Supports all Home Assistant architectures (amd64, aarch64, armv7, armhf, i386)

## Installation

1. Add this repository to your Home Assistant add-on store
2. Install the **HASweetHome3D** add-on
3. Start the add-on
4. A **HASweetHome3D** entry with its custom icon appears in the Home Assistant sidebar — click it to open the editor inline inside Home Assistant (via Ingress). No host port or external URL is exposed.

> **Sidebar toggle**: On first start, the add-on attempts to enable **Show in sidebar** automatically. If your Home Assistant Supervisor policy restricts automatic sidebar activation under the `default` add-on role, open the **HASweetHome3D** add-on page and toggle **Show in sidebar** on once (your preference is preserved across restarts).

### Custom Sidebar Icon Notes

On startup, the add-on automatically copies `ha-sweethome3d-icons.js` to `/homeassistant/www/` (served at `/local/ha-sweethome3d-icons.js`) and registers it as a Lovelace module resource so `panel_icon: hasweethome3d:logo` renders our custom monochrome isometric smart-home icon in the sidebar.

- **Hard-refresh once** (`Ctrl+Shift+R` / `Cmd+Shift+R`) after first install or upgrade if your browser cached an older sidebar state.
- **YAML-mode Lovelace or cold-reload on non-Lovelace pages (optional)**: Lovelace resources load when a dashboard initializes. If you use Lovelace in YAML mode — or want the custom icon to render immediately on cold page reloads of Settings or `/hasweethome3d` without visiting a dashboard first — add the following 2 lines to your Home Assistant `configuration.yaml` and restart Home Assistant:

```yaml
frontend:
  extra_module_url:
    - /local/ha-sweethome3d-icons.js
```

## Configuration

### Option: `php_max_execution_time`

Sets the maximum execution time for PHP scripts in seconds.

**Default:** `300`

### Option: `php_memory_limit`

Sets the memory limit for PHP scripts.

**Default:** `256M`

### Option: `php_upload_max_filesize`

Sets the maximum allowed size for uploaded files.

**Default:** `200M`

### Option: `php_post_max_size`

Sets the maximum size of POST data that PHP will accept.

**Default:** `200M`

### Option: `homeassistant_address`

Home Assistant host or `host:port` used for API/WebSocket connections.
Leave empty to allow automatic address detection.

**Default:** `""` (auto-detect)

### Option: `homeassistant_token`

Home Assistant long-lived access token used for API and WebSocket authentication.

**Default:** `""`

### Option: `use_ssl`

Use SSL connection for Home Assistant communication.

Enable this when your Home Assistant instance is configured with HTTPS and valid SSL certificates.
This controls WebSocket protocol selection:

- Enabled: `wss://`
- Disabled: `ws://`

**Default:** `true`

### Option: `llm_provider`

Selects the AI provider for the in-app authoring assistant (`none`, `home_assistant`, `openrouter`, `openai`, `anthropic`, `gemini`, `opencode`, `opencode_go`, `ollama`, or `openai_compatible`).

**Default:** `"none"`

### Option: `llm_api_key`

API key for your chosen cloud AI provider. Not required for `home_assistant` (`ai_task`) or local `ollama`. Read directly from `/data/options.json` by PHP and never copied to `/var/www/html/` or exposed to the browser.

**Default:** `""`

### Option: `llm_model`

Optional model identifier override. Leave empty for **Automatic (recommended)** so the provider's smart default (`openrouter/auto`, preset default, first `ai_task.*` entity, or first installed Ollama model) is used.

**Default:** `""`

### Option: `llm_base_url`

Optional base URL for local `ollama` (for example `http://192.168.1.50:11434`) or a custom `openai_compatible` server. Outbound requests are protected by an SSRF guard that blocks Home Assistant Supervisor and cloud metadata addresses.

**Default:** `""`

### Option: `mcp_enabled`

Enables the optional Phase 3 **Model Context Protocol (MCP)** Streamable HTTP server on isolated port `8100` (`POST /mcp`). Disabled by default. To use MCP from external AI clients on your LAN, also map port `8100/tcp` under the add-on's **Network** section.

**Default:** `false`

### Option: `mcp_token`

Bearer token required in `Authorization: Bearer <token>` requests to port `8100`. If `mcp_enabled` is `true` and this field is left empty, HASweetHome3D automatically generates and persists a secure 32-byte random token in `/data/llm/mcp_token` (viewable with copy-paste snippets inside the in-app **Settings** tab).

**Default:** `""`

## AI Authoring Assistant

Click **✨ AI Assistant** in the top tab bar on the Floor Plan tab to launch the **4-Step Onboarding Wizard** (on empty plans) or the collapsible **AI Co-Editing Drawer** (on existing plans).

### Quick Start & Provider Choices

1. **Zero-Key Quick Auto-Layout (No AI required):** Uses your Home Assistant Areas and Devices to deterministically build a multi-room wall-joined layout with smart devices already placed and bound.
2. **Home Assistant Native AI (`home_assistant`):** Uses your existing Home Assistant `ai_task.*` entity over the local Supervisor WebSocket — zero extra API keys needed. Auto-detected in the Wizard when an `ai_task.*` entity exists.
3. **Bring Your Own Key (BYOK):** Supports **OpenRouter**, **OpenAI**, **Anthropic (Claude)**, **Google Gemini**, **OpenCode Zen**, **OpenCode Go (Subscription)**, **Local Ollama**, and any **OpenAI-Compatible** server.

### Add-on Configuration vs. In-App Settings

You can configure your AI provider and API key in **either** place:

- **Home Assistant → Add-ons → HASweetHome3D → Configuration:** Declarative baseline (`llm_provider`, `llm_api_key`, `llm_model`, `llm_base_url`).
- **In-App Settings tab:** Encrypted AES-256-GCM override stored in `/data/llm/` (`chmod 0700`). Saving model or privacy preferences in-app preserves your Add-on Configuration API key automatically, displays an active-source badge, and offers a 1-click **Revert to Add-on Config** button.

The **Model (Automatic by default)** field opens a noise-filtered searchable combobox (stripping `whisper`, `tts`, `embedding`, `dall-e`, `moderation`, `realtime`) while still allowing any custom model ID.

### Multimodal Floor-Plan Import, Co-Editing, Undo & Privacy

- **Floor Plan / Sketch & Room Photo Import:** Uploaded images are automatically downscaled client-side (`≤1536 px` JPEG) and processed via a 2-stage vision pipeline (Stage 1 extracts clean wall/room/opening geometry with an optional 1-dimension scale anchor; Stage 2 deterministically places and binds your HA smart devices).
- **Iterative Co-Editing & Safe Apply:** Every AI edit previews granular diff chips (`+`/`~`/`-`) and a 2D SVG blueprint before mutating the live SweetHome3D canvas inside a single atomic `CompoundEdit` (**one `Ctrl+Z` reverts the entire turn**) plus rolling pre-apply `.sh3x` snapshots in `/data/homes/.snapshots/`.
- **Offline & Privacy Mode:** Enable *"Anonymize personal room names & entity IDs before sending to cloud providers"* under **Settings → Advanced**, or run 100% locally with Ollama or Quick Auto-Layout.

### Optional External MCP Server (Port 8100)

For advanced workflows with **Claude Desktop**, **Cursor**, **Claude Code**, or **OpenCode** (using existing subscriptions, ingesting complex local multi-file inputs like PDFs/DXFs, or scripting headless `create_home_from_spec` / `patch_home` / `validate_home` / `bind_ha_entity` / `rollback_home`):

1. In **Add-on Configuration**, set `mcp_enabled: true` (and optionally set `mcp_token`, or leave blank to auto-generate one).
2. Under **Network**, map port `8100/tcp` to a host port (for example `8100`). Port `8099` remains strictly Ingress-only and is never exposed.
3. Open **HASweetHome3D → Settings** to copy the ready-to-paste **Streamable HTTP** or **`mcp-remote`** JSON snippet.
4. Security guarantees: port `8100` serves *only* `POST /mcp` (all other paths return `404`), enforces constant-time `Authorization: Bearer` authentication (`401`), and rejects untrusted browser `Origin` headers (`403`) to prevent DNS rebinding.
5. After headless `.sh3x` authoring via MCP, open the home in HASweetHome3D and click **Export for Unity** to generate `{homeId}_geometry.zip` for the 3D Visualizer.

## Usage

1. Once the add-on is running, click **HASweetHome3D** in the Home Assistant sidebar — the editor loads inline inside Home Assistant
2. Create new home designs or load existing ones from the editor
3. Your designs are automatically saved to the add-on's data directory

## Support

For issues related to this add-on, please open an issue on the [GitHub repository](https://github.com/HVitureira/ha-sweethome3d).

For SweetHome3D application issues, visit the [official SweetHome3D website](http://www.sweethome3d.com/).

## License

This add-on is licensed under the GPL-2.0 license, same as SweetHome3D.

SweetHome3D is Copyright (c) 2024 Space Mushrooms.
