<?php
/**
 * llmConfig.php
 *
 * Configuration, model listing, and live connection probe endpoint for the
 * LLM Authoring Assistant.
 *
 *   GET    -> masked active config, presets, capabilities, source, MCP status
 *   POST   -> save in-app config | reset_to_addon | models | test | mcp_snippet
 *   DELETE -> wipe in-app stored API key secret
 */

header('Content-Type: application/json');

require_once __DIR__ . '/lib/LlmConfigStore.php';
require_once __DIR__ . '/lib/LlmClient.php';

$store = new LlmConfigStore();
$method = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));

try {
    if ($method === 'GET') {
        echo json_encode(['ok' => true, 'config' => $store->getPublicConfig()], JSON_UNESCAPED_SLASHES);
        exit;
    }

    if ($method === 'DELETE') {
        $pub = $store->clearInAppSecret();
        echo json_encode(['ok' => true, 'config' => $pub], JSON_UNESCAPED_SLASHES);
        exit;
    }

    if ($method !== 'POST') {
        http_response_code(405);
        echo json_encode(['ok' => false, 'error' => ['code' => 'METHOD_NOT_ALLOWED', 'message' => 'Use GET, POST, or DELETE']]);
        exit;
    }

    $raw = (string)file_get_contents('php://input');
    $body = json_decode($raw, true);
    if (!is_array($body)) {
        http_response_code(400);
        echo json_encode(['ok' => false, 'error' => ['code' => 'BAD_REQUEST', 'message' => 'Invalid JSON payload']]);
        exit;
    }

    $action = (string)($body['action'] ?? 'save');

    if ($action === 'save') {
        $pub = $store->saveInAppConfig($body);
        echo json_encode(['ok' => true, 'config' => $pub], JSON_UNESCAPED_SLASHES);
        exit;
    }

    if ($action === 'reset_to_addon') {
        $pub = $store->resetToAddon();
        echo json_encode(['ok' => true, 'config' => $pub], JSON_UNESCAPED_SLASHES);
        exit;
    }

    if ($action === 'mcp_snippet') {
        $mcp = $store->getMcpConfig(true);
        if (!$mcp['enabled']) {
            echo json_encode(['ok' => true, 'enabled' => false, 'snippets' => null]);
            exit;
        }
        $host = trim((string)($body['host'] ?? 'homeassistant.local'));
        $host = preg_replace('/[^A-Za-z0-9.\-:\[\]]/', '', $host) ?: 'homeassistant.local';
        $url = "http://{$host}:8100/mcp";
        $token = (string)$mcp['token'];
        echo json_encode([
            'ok' => true,
            'enabled' => true,
            'token' => $token,
            'tokenSource' => $mcp['tokenSource'],
            'endpointUrl' => $url,
            'snippets' => [
                'streamableHttp' => [
                    'mcpServers' => [
                        'hasweethome3d' => [
                            'type' => 'http',
                            'url' => $url,
                            'headers' => [
                                'Authorization' => "Bearer {$token}",
                            ],
                        ],
                    ],
                ],
                'mcpRemote' => [
                    'mcpServers' => [
                        'hasweethome3d' => [
                            'command' => 'npx',
                            'args' => [
                                '-y',
                                'mcp-remote',
                                $url,
                                '--header',
                                "Authorization: Bearer {$token}",
                            ],
                        ],
                    ],
                ],
            ],
        ], JSON_UNESCAPED_SLASHES);
        exit;
    }

    // Build effective config merged with optional draft overrides for 'models' or 'test'
    $savedEff = $store->getEffectiveConfig();
    $eff = $savedEff;
    $hasDraftOverride = false;
    if (!empty($body['draft']) && is_array($body['draft'])) {
        $draft = $body['draft'];
        $draftProvider = !empty($draft['provider']) ? (string)$draft['provider'] : $savedEff['provider'];
        if ($draftProvider !== $savedEff['provider']) {
            $hasDraftOverride = true;
            $eff['provider'] = $draftProvider;
            // Resolve provider-scoped key (including shared OpenCode Zen <-> Go fallback) without leaking unrelated keys
            $resolvedKey = $store->resolveApiKeyForProvider($draftProvider);
            $eff['apiKey'] = $resolvedKey['apiKey'];
            $eff['apiKeySource'] = $resolvedKey['apiKeySource'];
            $eff['baseUrl'] = '';
        }
        if (array_key_exists('model', $draft)) {
            $dm = trim((string)$draft['model']);
            if ($dm !== $savedEff['model']) {
                $hasDraftOverride = true;
            }
            $eff['model'] = $dm;
        }
        if (array_key_exists('editorModel', $draft)) {
            $eff['editorModel'] = trim((string)$draft['editorModel']);
        }
        if (array_key_exists('baseUrl', $draft)) {
            $db = trim((string)$draft['baseUrl']);
            if ($db !== $savedEff['baseUrl']) {
                $hasDraftOverride = true;
            }
            $eff['baseUrl'] = $db;
        }
        if (isset($draft['apiKey']) && is_string($draft['apiKey']) && trim($draft['apiKey']) !== '') {
            $eff['apiKey'] = trim($draft['apiKey']);
            $eff['apiKeySource'] = 'in-app';
            $hasDraftOverride = true;
        }
    }

    if ($action === 'models') {
        $models = LlmClient::listModels($eff);
        echo json_encode(['ok' => true, 'models' => $models], JSON_UNESCAPED_SLASHES);
        exit;
    }

    if ($action === 'test') {
        $probe = LlmClient::testConnection($eff);
        // Persist cached capabilities when testing active saved config (even if UI sent matching draft fields)
        if (!$hasDraftOverride) {
            $store->saveCapabilities($probe);
        }
        echo json_encode(['ok' => true, 'probe' => $probe], JSON_UNESCAPED_SLASHES);
        exit;
    }

    http_response_code(400);
    echo json_encode(['ok' => false, 'error' => ['code' => 'BAD_REQUEST', 'message' => "Unknown action: {$action}"]]);
} catch (LlmClientException $e) {
    $fallbackEff = isset($eff) && is_array($eff) ? $eff : $store->getEffectiveConfig();
    $err = $e->toArray();
    $err['apiKeySource'] = $fallbackEff['apiKeySource'] ?? 'none';
    $err['provider'] = $fallbackEff['provider'] ?? 'none';
    http_response_code($e->httpStatus ?: 502);
    echo json_encode(['ok' => false, 'error' => $err], JSON_UNESCAPED_SLASHES);
} catch (InvalidArgumentException $e) {
    http_response_code(400);
    echo json_encode(['ok' => false, 'error' => ['code' => 'BAD_REQUEST', 'message' => $e->getMessage()]]);
} catch (Throwable $e) {
    http_response_code(500);
    echo json_encode(['ok' => false, 'error' => ['code' => 'INTERNAL_ERROR', 'message' => $e->getMessage()]]);
}
