<?php
/**
 * mcp.php
 *
 * Opt-in stateless MCP Streamable HTTP (2025-03-26 / 2025-06-18 JSON-RPC 2.0)
 * server exposed exclusively on isolated Nginx port 8100 (`location = /mcp`).
 *
 * Security invariants:
 *   - Disabled by default (`mcp_enabled !== true` -> HTTP 503).
 *   - Mandatory `Origin` header guard (`403 Forbidden` on untrusted browser origins)
 *     to defeat DNS rebinding attacks.
 *   - Constant-time (`hash_equals`) `Authorization: Bearer <token>` validation.
 *   - Strict `Content-Type: application/json` enforcement.
 *   - Uses PathGuard.php + pre-write safety snapshots before mutating any `.sh3x`.
 */

header('Content-Type: application/json; charset=utf-8');

require_once __DIR__ . '/lib/LlmConfigStore.php';
require_once __DIR__ . '/lib/PathGuard.php';
require_once __DIR__ . '/lib/HomeSpecSh3x.php';
require_once __DIR__ . '/homeSnapshot.php';
require_once __DIR__ . '/haRegistry.php';

$store = new LlmConfigStore();
$mcpCfg = $store->getMcpConfig(true);

if (!$mcpCfg['enabled']) {
    http_response_code(503);
    echo json_encode(['error' => 'MCP server is disabled. Enable mcp_enabled in HASweetHome3D add-on configuration.']);
    exit;
}

// 1. DNS-rebinding defense: reject untrusted browser Origin headers with 403
$origin = trim((string)($_SERVER['HTTP_ORIGIN'] ?? ''));
if ($origin !== '') {
    $parsedOrigin = @parse_url($origin);
    $oHost = strtolower((string)($parsedOrigin['host'] ?? ''));
    $oScheme = strtolower((string)($parsedOrigin['scheme'] ?? ''));
    $isLocalOrigin = ($oScheme === 'http' || $oScheme === 'https')
        && in_array($oHost, ['localhost', '127.0.0.1', '[::1]', '::1'], true);
    if (!$isLocalOrigin) {
        http_response_code(403);
        echo json_encode(['error' => 'Forbidden Origin header']);
        exit;
    }
}

// 2. HTTP Method & Content-Type checks
$method = strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET'));
if ($method !== 'POST') {
    http_response_code(405);
    header('Allow: POST');
    echo json_encode(['error' => 'Method Not Allowed; use POST with JSON-RPC 2.0']);
    exit;
}

$contentType = strtolower((string)($_SERVER['CONTENT_TYPE'] ?? ''));
if (!str_contains($contentType, 'application/json')) {
    http_response_code(415);
    echo json_encode(['error' => 'Content-Type must be application/json']);
    exit;
}

// 3. Constant-time Bearer token auth
$authHeader = (string)($_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '');
$providedToken = '';
if (preg_match('/^Bearer\s+(.+)$/i', trim($authHeader), $m)) {
    $providedToken = trim($m[1]);
}
$expectedToken = (string)($mcpCfg['token'] ?? '');
if ($expectedToken === '' || $providedToken === '' || !hash_equals($expectedToken, $providedToken)) {
    http_response_code(401);
    header('WWW-Authenticate: Bearer realm="hasweethome3d-mcp"');
    echo json_encode(['error' => 'Unauthorized: invalid or missing Bearer token']);
    exit;
}

// 4. Parse JSON-RPC 2.0 request
$raw = (string)file_get_contents('php://input');
$rpc = json_decode($raw, true);
if (!is_array($rpc) || ($rpc['jsonrpc'] ?? '') !== '2.0' || !isset($rpc['method'])) {
    http_response_code(400);
    echo json_encode([
        'jsonrpc' => '2.0',
        'id' => is_array($rpc) ? ($rpc['id'] ?? null) : null,
        'error' => ['code' => -32600, 'message' => 'Invalid JSON-RPC 2.0 request'],
    ]);
    exit;
}

$id = $rpc['id'] ?? null;
$rpcMethod = (string)$rpc['method'];
$params = is_array($rpc['params'] ?? null) ? $rpc['params'] : [];

function mcp_reply($id, array $result): void
{
    echo json_encode(['jsonrpc' => '2.0', 'id' => $id, 'result' => $result], JSON_UNESCAPED_SLASHES);
    exit;
}

function mcp_error($id, int $code, string $message): void
{
    echo json_encode([
        'jsonrpc' => '2.0',
        'id' => $id,
        'error' => ['code' => $code, 'message' => $message],
    ], JSON_UNESCAPED_SLASHES);
    exit;
}

$compiler = new HomeSpecSh3x();

try {
    switch ($rpcMethod) {
        case 'initialize':
            mcp_reply($id, [
                'protocolVersion' => '2025-03-26',
                'capabilities' => [
                    'resources' => ['listChanged' => false],
                    'tools' => ['listChanged' => false],
                ],
                'serverInfo' => [
                    'name' => 'hasweethome3d-mcp',
                    'version' => '1.2.0',
                ],
            ]);

        case 'notifications/initialized':
            http_response_code(202);
            exit;

        case 'ping':
            mcp_reply($id, []);

        case 'resources/list':
            $dataDir = path_guard_data_dir(false);
            $homes = [];
            if (is_dir($dataDir)) {
                foreach ((@scandir($dataDir) ?: []) as $f) {
                    if (str_ends_with($f, '.sh3x') && !str_starts_with($f, '.')) {
                        $hid = substr($f, 0, -5);
                        $homes[] = [
                            'uri' => 'homes://' . rawurlencode($hid) . '/spec',
                            'name' => "HomeSpec: {$hid}",
                            'mimeType' => 'application/json',
                            'description' => "Canonical HomeSpec JSON for saved home '{$hid}'",
                        ];
                    }
                }
            }
            $resources = array_merge([
                [
                    'uri' => 'homes://list',
                    'name' => 'Saved Homes List',
                    'mimeType' => 'application/json',
                    'description' => 'List of all saved .sh3x homes and sidecar flags.',
                ],
                [
                    'uri' => 'catalog://furniture',
                    'name' => 'Furniture & Smart Device Catalog',
                    'mimeType' => 'application/json',
                    'description' => 'All 113 SweetHome3D + Home Assistant smart-device catalog entries.',
                ],
                [
                    'uri' => 'ha://topology',
                    'name' => 'Home Assistant Topology',
                    'mimeType' => 'application/json',
                    'description' => 'Live HA floors, areas, devices, and entities.',
                ],
            ], $homes);
            mcp_reply($id, ['resources' => $resources]);

        case 'resources/read':
            $uri = (string)($params['uri'] ?? '');
            if ($uri === 'homes://list') {
                $dataDir = path_guard_data_dir(false);
                $list = [];
                foreach ((@scandir($dataDir) ?: []) as $f) {
                    if (str_ends_with($f, '.sh3x') && !str_starts_with($f, '.')) {
                        $hid = substr($f, 0, -5);
                        $list[] = [
                            'id' => $hid,
                            'hasDevices' => is_file($dataDir . DIRECTORY_SEPARATOR . "{$hid}_devices.json"),
                            'hasGeometry' => is_file($dataDir . DIRECTORY_SEPARATOR . "{$hid}_geometry.zip"),
                            'hasSpec' => is_file($dataDir . DIRECTORY_SEPARATOR . "{$hid}.homespec.json"),
                        ];
                    }
                }
                mcp_reply($id, ['contents' => [[
                    'uri' => $uri,
                    'mimeType' => 'application/json',
                    'text' => json_encode($list, JSON_UNESCAPED_SLASHES),
                ]]]);
            }
            if ($uri === 'catalog://furniture') {
                mcp_reply($id, ['contents' => [[
                    'uri' => $uri,
                    'mimeType' => 'application/json',
                    'text' => json_encode($compiler->getCatalog(), JSON_UNESCAPED_SLASHES),
                ]]]);
            }
            if ($uri === 'ha://topology') {
                mcp_reply($id, ['contents' => [[
                    'uri' => $uri,
                    'mimeType' => 'application/json',
                    'text' => json_encode(ha_registry_build_topology(), JSON_UNESCAPED_SLASHES),
                ]]]);
            }
            if (preg_match('#^homes://([^/]+)/spec$#', $uri, $m)) {
                $spec = $compiler->readHomeSpec(rawurldecode($m[1]));
                mcp_reply($id, ['contents' => [[
                    'uri' => $uri,
                    'mimeType' => 'application/json',
                    'text' => json_encode($spec, JSON_UNESCAPED_SLASHES),
                ]]]);
            }
            mcp_error($id, -32602, "Unknown resource URI: {$uri}");

        case 'tools/list':
            mcp_reply($id, ['tools' => [
                [
                    'name' => 'create_home_from_spec',
                    'description' => 'Compile a canonical HomeSpec JSON (meters) into a valid SweetHome3D .sh3x archive with deduplicated 3D models and pre-write snapshot.',
                    'inputSchema' => [
                        'type' => 'object',
                        'properties' => [
                            'homeId' => ['type' => 'string', 'description' => 'Target home filename stem (no .sh3x extension)'],
                            'spec' => ['type' => 'object', 'description' => 'Canonical HomeSpec JSON object'],
                        ],
                        'required' => ['homeId', 'spec'],
                    ],
                ],
                [
                    'name' => 'patch_home',
                    'description' => 'Apply incremental HomePatch operations to an existing saved home and recompile its .sh3x archive (with automatic pre-write snapshot).',
                    'inputSchema' => [
                        'type' => 'object',
                        'properties' => [
                            'homeId' => ['type' => 'string'],
                            'ops' => ['type' => 'array', 'items' => ['type' => 'object']],
                        ],
                        'required' => ['homeId', 'ops'],
                    ],
                ],
                [
                    'name' => 'validate_home',
                    'description' => 'Validate either a saved homeId or an inline HomeSpec JSON object without writing to disk.',
                    'inputSchema' => [
                        'type' => 'object',
                        'properties' => [
                            'homeId' => ['type' => 'string'],
                            'spec' => ['type' => 'object'],
                        ],
                    ],
                ],
                [
                    'name' => 'bind_ha_entity',
                    'description' => 'Bind a Home Assistant entity ID (and optional controlsEntityId / switchType) to a smart device item in a saved home.',
                    'inputSchema' => [
                        'type' => 'object',
                        'properties' => [
                            'homeId' => ['type' => 'string'],
                            'itemId' => ['type' => 'string'],
                            'haEntityId' => ['type' => 'string'],
                            'controlsEntityId' => ['type' => 'string'],
                            'switchType' => ['type' => 'string'],
                        ],
                        'required' => ['homeId', 'itemId', 'haEntityId'],
                    ],
                ],
                [
                    'name' => 'rollback_home',
                    'description' => 'Restore a saved home to a previous pre-write safety snapshot (defaults to most recent snapshot if snapshot name is omitted).',
                    'inputSchema' => [
                        'type' => 'object',
                        'properties' => [
                            'homeId' => ['type' => 'string'],
                            'snapshot' => ['type' => 'string', 'description' => 'Optional snapshot filename; defaults to newest'],
                        ],
                        'required' => ['homeId'],
                    ],
                ],
            ]]);

        case 'tools/call':
            $toolName = (string)($params['name'] ?? '');
            $args = is_array($params['arguments'] ?? null) ? $params['arguments'] : [];

            if ($toolName === 'create_home_from_spec') {
                $homeId = (string)($args['homeId'] ?? '');
                $spec = is_array($args['spec'] ?? null) ? $args['spec'] : [];
                $val = $compiler->validateSpec($spec);
                if (!$val['valid']) {
                    mcp_reply($id, [
                        'content' => [['type' => 'text', 'text' => json_encode(['ok' => false, 'errors' => $val['errors']], JSON_UNESCAPED_SLASHES)]],
                        'isError' => true,
                    ]);
                }
                $snap = home_snapshot_create($homeId, 'mcp-create');
                $result = $compiler->writeHomeSpec($homeId, $spec);
                $result['snapshot'] = $snap['snapshot'] ?? null;
                mcp_reply($id, [
                    'content' => [['type' => 'text', 'text' => json_encode($result, JSON_UNESCAPED_SLASHES)]],
                    'isError' => false,
                ]);
            }

            if ($toolName === 'patch_home') {
                $homeId = (string)($args['homeId'] ?? '');
                $ops = is_array($args['ops'] ?? null) ? $args['ops'] : [];
                $current = $compiler->readHomeSpec($homeId);
                $updated = $compiler->applyPatch($current, $ops);
                $val = $compiler->validateSpec($updated);
                if (!$val['valid']) {
                    mcp_reply($id, [
                        'content' => [['type' => 'text', 'text' => json_encode(['ok' => false, 'errors' => $val['errors']], JSON_UNESCAPED_SLASHES)]],
                        'isError' => true,
                    ]);
                }
                $snap = home_snapshot_create($homeId, 'mcp-patch');
                $result = $compiler->writeHomeSpec($homeId, $updated);
                $result['snapshot'] = $snap['snapshot'] ?? null;
                mcp_reply($id, [
                    'content' => [['type' => 'text', 'text' => json_encode($result, JSON_UNESCAPED_SLASHES)]],
                    'isError' => false,
                ]);
            }

            if ($toolName === 'validate_home') {
                $spec = is_array($args['spec'] ?? null)
                    ? $args['spec']
                    : $compiler->readHomeSpec((string)($args['homeId'] ?? ''));
                $val = $compiler->validateSpec($spec);
                mcp_reply($id, [
                    'content' => [['type' => 'text', 'text' => json_encode($val, JSON_UNESCAPED_SLASHES)]],
                    'isError' => !$val['valid'],
                ]);
            }

            if ($toolName === 'bind_ha_entity') {
                $homeId = (string)($args['homeId'] ?? '');
                $itemId = (string)($args['itemId'] ?? '');
                $current = $compiler->readHomeSpec($homeId);
                $found = false;
                foreach (($current['items'] ?? []) as $it) {
                    if (($it['id'] ?? '') === $itemId) {
                        $found = true;
                        break;
                    }
                }
                if (!$found) {
                    mcp_reply($id, [
                        'content' => [['type' => 'text', 'text' => json_encode(['ok' => false, 'error' => "Item '{$itemId}' not found in home '{$homeId}'"], JSON_UNESCAPED_SLASHES)]],
                        'isError' => true,
                    ]);
                }
                $updated = $compiler->applyPatch($current, [[
                    'op' => 'bind_ha_entity',
                    'itemId' => $itemId,
                    'haEntityId' => (string)($args['haEntityId'] ?? ''),
                    'controlsEntityId' => $args['controlsEntityId'] ?? null,
                    'switchType' => $args['switchType'] ?? null,
                ]]);
                $snap = home_snapshot_create($homeId, 'mcp-bind');
                $result = $compiler->writeHomeSpec($homeId, $updated);
                $result['snapshot'] = $snap['snapshot'] ?? null;
                mcp_reply($id, [
                    'content' => [['type' => 'text', 'text' => json_encode($result, JSON_UNESCAPED_SLASHES)]],
                    'isError' => false,
                ]);
            }

            if ($toolName === 'rollback_home') {
                $homeId = (string)($args['homeId'] ?? '');
                $snapName = trim((string)($args['snapshot'] ?? ''));
                if ($snapName === '') {
                    $snaps = home_snapshot_list($homeId);
                    if (count($snaps) === 0) {
                        mcp_reply($id, [
                            'content' => [['type' => 'text', 'text' => json_encode(['ok' => false, 'error' => 'No snapshots available for this home'])]],
                            'isError' => true,
                        ]);
                    }
                    $snapName = (string)$snaps[0]['name'];
                }
                $res = home_snapshot_restore($homeId, $snapName);
                mcp_reply($id, [
                    'content' => [['type' => 'text', 'text' => json_encode($res, JSON_UNESCAPED_SLASHES)]],
                    'isError' => false,
                ]);
            }

            mcp_error($id, -32601, "Unknown tool: {$toolName}");

        default:
            mcp_error($id, -32601, "Method not found: {$rpcMethod}");
    }
} catch (PathGuardException|InvalidArgumentException $e) {
    mcp_error($id, -32602, $e->getMessage());
} catch (Throwable $e) {
    mcp_error($id, -32603, $e->getMessage());
}
