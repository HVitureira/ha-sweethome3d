#!/usr/bin/with-contenv bashio

bashio::log.info "Starting HASweetHome3D addon..."

# Clean up any existing sockets and pid files
rm -f /var/run/php82-fpm.sock
rm -f /var/run/php82-fpm.pid
rm -f /var/run/nginx.pid

# Get addon options
PHP_MAX_EXECUTION_TIME=$(bashio::config 'php_max_execution_time')
PHP_MEMORY_LIMIT=$(bashio::config 'php_memory_limit')
PHP_UPLOAD_MAX_FILESIZE=$(bashio::config 'php_upload_max_filesize')
PHP_POST_MAX_SIZE=$(bashio::config 'php_post_max_size')

# Update PHP configuration with user options
if bashio::config.has_value 'php_max_execution_time'; then
    sed -i "s/php_admin_value\[max_execution_time\] = .*/php_admin_value[max_execution_time] = ${PHP_MAX_EXECUTION_TIME}/" /etc/php82/php-fpm.conf
fi

if bashio::config.has_value 'php_memory_limit'; then
    sed -i "s/php_admin_value\[memory_limit\] = .*/php_admin_value[memory_limit] = ${PHP_MEMORY_LIMIT}/" /etc/php82/php-fpm.conf
fi

if bashio::config.has_value 'php_upload_max_filesize'; then
    sed -i "s/php_admin_value\[upload_max_filesize\] = .*/php_admin_value[upload_max_filesize] = ${PHP_UPLOAD_MAX_FILESIZE}/" /etc/php82/php-fpm.conf
fi

if bashio::config.has_value 'php_post_max_size'; then
    sed -i "s/php_admin_value\[post_max_size\] = .*/php_admin_value[post_max_size] = ${PHP_POST_MAX_SIZE}/" /etc/php82/php-fpm.conf
fi

# Ensure persistent home storage, snapshot storage, and isolated LLM secret store exist
chown -R nginx:nginx /var/www/html
chmod 755 /var/www/html
mkdir -p /data/homes /data/homes/.snapshots /data/llm
chown nginx:nginx /data/homes /data/homes/.snapshots /data/llm
chmod 755 /data/homes /data/homes/.snapshots
chmod 700 /data/llm

# Create log directories
mkdir -p /var/log/nginx
mkdir -p /var/log/php

# ── Generate HA configuration JSON for the frontend & Unity visualizer ──
HA_CONFIG_FILE="/var/www/html/ha-config.json"

HA_ADDRESS=""
HA_TOKEN=""
HA_USE_SSL="true"

if bashio::config.has_value 'homeassistant_address'; then
    HA_ADDRESS=$(bashio::config 'homeassistant_address')
fi

if bashio::config.has_value 'homeassistant_token'; then
    HA_TOKEN=$(bashio::config 'homeassistant_token')
fi

if bashio::config.has_value 'use_ssl'; then
    HA_USE_SSL=$(bashio::config 'use_ssl')
fi

# Auto-detect HA address via Supervisor API if not configured (uses jq, guaranteed by bashio)
if [ -z "${HA_ADDRESS}" ] && [ -n "${SUPERVISOR_TOKEN:-}" ]; then
    bashio::log.info "No HA address configured, attempting auto-detection via Supervisor API..."
    HA_CORE_CONFIG=$(curl -sSf \
        -H "Authorization: Bearer ${SUPERVISOR_TOKEN}" \
        http://supervisor/core/api/config 2>/dev/null || true)

    if [ -n "${HA_CORE_CONFIG}" ]; then
        DETECTED_URL=$(printf '%s' "${HA_CORE_CONFIG}" | jq -r \
            '(.external_url // .internal_url // "") | sub("^https?://"; "") | sub("/+$"; "")' \
            2>/dev/null || true)

        if [ -n "${DETECTED_URL}" ] && [ "${DETECTED_URL}" != "null" ]; then
            HA_ADDRESS="${DETECTED_URL}"
            bashio::log.info "Auto-detected HA address: ${HA_ADDRESS}"
        fi
    fi
fi

# Normalize boolean for jq --argjson
if [ "${HA_USE_SSL}" != "true" ] && [ "${HA_USE_SSL}" != "false" ]; then
    HA_USE_SSL="true"
fi

jq -n \
    --arg addr "${HA_ADDRESS}" \
    --arg token "${HA_TOKEN}" \
    --argjson use_ssl "${HA_USE_SSL}" \
    '{
        homeAssistantAddress: $addr,
        homeAssistantAccessToken: $token,
        useSSL: $use_ssl,
        trackedEntities: [],
        source: "addon-options"
    }' > "${HA_CONFIG_FILE}"

chown nginx:nginx "${HA_CONFIG_FILE}"
chmod 644 "${HA_CONFIG_FILE}"

if [ -n "${HA_ADDRESS}" ]; then
    bashio::log.info "HA config written (address: ${HA_ADDRESS}, token length: ${#HA_TOKEN})"
else
    bashio::log.warning "HA address not configured — set in Add-on Configuration or it will be auto-detected from the browser"
fi

# ── Best-effort first-boot sidebar activation (ingress_panel: true) ───────
# ingress_panel is a runtime Supervisor option (not allowed in static config.yaml).
# Guarded by a persistent /data sentinel so if a user later toggles "Show in sidebar"
# OFF, subsequent restarts never override their preference.
SIDEBAR_SENTINEL="/data/.sidebar_panel_initialized"
if [ -n "${SUPERVISOR_TOKEN:-}" ] && [ ! -f "${SIDEBAR_SENTINEL}" ]; then
    ADDON_INFO=$(curl -sSf \
        -H "Authorization: Bearer ${SUPERVISOR_TOKEN}" \
        http://supervisor/addons/self/info 2>/dev/null || true)
    CURRENT_PANEL=$(printf '%s' "${ADDON_INFO}" | jq -r 'if ((.data? // {}) | type == "object" and has("ingress_panel")) then (.data.ingress_panel | tostring) else "unknown" end' 2>/dev/null || echo "unknown")

    if [ "${CURRENT_PANEL}" = "true" ]; then
        touch "${SIDEBAR_SENTINEL}"
        bashio::log.info "Sidebar panel already enabled (ingress_panel=true)"
    elif [ "${CURRENT_PANEL}" = "false" ]; then
        HTTP_CODE=$(curl -sS -o /dev/null -w '%{http_code}' -X POST \
            -H "Authorization: Bearer ${SUPERVISOR_TOKEN}" \
            -H "Content-Type: application/json" \
            -d '{"ingress_panel":true}' \
            http://supervisor/addons/self/options 2>/dev/null || echo "000")

        if [ "${HTTP_CODE}" = "200" ]; then
            touch "${SIDEBAR_SENTINEL}"
            bashio::log.info "Enabled Home Assistant sidebar entry automatically (ingress_panel=true)"
        elif [ "${HTTP_CODE}" = "403" ]; then
            touch "${SIDEBAR_SENTINEL}"
            bashio::log.info "Supervisor requires manual sidebar opt-in (HTTP 403 under default role) — enable 'Show in sidebar' once on the HASweetHome3D add-on info page"
        else
            bashio::log.warning "Could not check/enable sidebar panel (HTTP ${HTTP_CODE}); will retry on next start or enable 'Show in sidebar' manually"
        fi
    fi
fi

# ── Deploy custom sidebar icon module -> HA /local/ path ──────────────────
# homeassistant_config:rw maps HA's config dir to /homeassistant (legacy config:rw
# used /config). Files placed in <HA_CONFIG_DIR>/www/ are served at /local/.
HA_CONFIG_DIR=""
if [ -d "/homeassistant" ]; then
    HA_CONFIG_DIR="/homeassistant"
elif [ -d "/config" ] && [ -f "/config/configuration.yaml" ]; then
    HA_CONFIG_DIR="/config"
fi

ICON_JS_SRC="/var/www/html/ha-sweethome3d-icons.js"
ICON_DEPLOYED="false"

if [ -n "${HA_CONFIG_DIR}" ]; then
    HA_WWW_DIR="${HA_CONFIG_DIR}/www"
    mkdir -p "${HA_WWW_DIR}"

    if [ -f "${ICON_JS_SRC}" ]; then
        ICON_TMP="${HA_WWW_DIR}/.ha-sweethome3d-icons.js.tmp"
        cp "${ICON_JS_SRC}" "${ICON_TMP}"
        chmod 644 "${ICON_TMP}"
        mv -f "${ICON_TMP}" "${HA_WWW_DIR}/ha-sweethome3d-icons.js"
        ICON_DEPLOYED="true"
        bashio::log.info "Custom sidebar icon module deployed to ${HA_WWW_DIR}/ha-sweethome3d-icons.js"
    else
        bashio::log.warning "Icon JS not found at ${ICON_JS_SRC}"
    fi
else
    bashio::log.warning "Home Assistant config directory not mounted (/homeassistant) — custom sidebar icon will not load (homeassistant_config:rw missing?)"
fi

# ── Register icon module as Lovelace resource (storage mode, with retry) ──
# Lovelace resource management is WebSocket-only in HA Core, handled via
# www/lib/registerIcon.php (LovelaceWs.php). Exit codes:
#   0 = registered/updated/unchanged
#   2 = transient Core boot/connection error (retry with backoff)
#   1 = non-transient error (e.g., YAML-mode Lovelace — fail fast)
if [ -n "${SUPERVISOR_TOKEN:-}" ] && [ "${ICON_DEPLOYED}" = "true" ]; then
    ADDON_VER=$(bashio::addon.version 2>/dev/null || echo "dev")
    if [ -z "${ADDON_VER}" ] || [ "${ADDON_VER}" = "null" ]; then
        ADDON_VER="dev"
    fi
    ICON_HASH=$(sha256sum "${ICON_JS_SRC}" 2>/dev/null | cut -c1-8 || echo "0")
    RES_URL="/local/ha-sweethome3d-icons.js?v=${ADDON_VER}-${ICON_HASH}"

    REGISTERED="false"
    LAST_ERR=""
    ATTEMPT=1
    MAX_ATTEMPTS=5

    while [ "${ATTEMPT}" -le "${MAX_ATTEMPTS}" ]; do
        RC=0
        REG_OUT=$(php82 /var/www/html/lib/registerIcon.php "${RES_URL}" "ha-sweethome3d-icons" 2>&1) || RC=$?

        if [ "${RC}" -eq 0 ]; then
            bashio::log.info "Lovelace sidebar icon resource (${REG_OUT}): ${RES_URL}"
            REGISTERED="true"
            break
        fi

        LAST_ERR="${REG_OUT}"
        if [ "${RC}" -eq 2 ] && [ "${ATTEMPT}" -lt "${MAX_ATTEMPTS}" ]; then
            DELAY=$((ATTEMPT * 2))
            bashio::log.info "HA Core WebSocket not ready (attempt ${ATTEMPT}/${MAX_ATTEMPTS}: ${LAST_ERR}); retrying in ${DELAY}s..."
            sleep "${DELAY}"
            ATTEMPT=$((ATTEMPT + 1))
        else
            break
        fi
    done

    if [ "${REGISTERED}" != "true" ]; then
        printf '%s\n' "${LAST_ERR}" > /var/log/register-icon.log 2>/dev/null || true
        bashio::log.warning "Could not auto-register Lovelace icon resource (${LAST_ERR})"
        bashio::log.warning "If using YAML-mode Lovelace or for cold-reload on non-Lovelace pages, add to configuration.yaml:"
        bashio::log.warning "  frontend: { extra_module_url: ['/local/ha-sweethome3d-icons.js'] }"
    fi
fi

bashio::log.info "HASweetHome3D addon initialization complete"
