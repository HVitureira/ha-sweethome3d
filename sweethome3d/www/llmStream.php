<?php
/**
 * llmStream.php
 *
 * Streaming Server-Sent Events (SSE) proxy endpoint for AI authoring requests.
 * Accepts POST JSON:
 *   { task?, role?: "architect"|"editor", sessionId?, messages, responseSchema?, enableTools?, topology? }
 *
 * Emits normalized SSE events: delta, json, tool_call, usage, error, done.
 */

require_once __DIR__ . '/lib/LlmConfigStore.php';
require_once __DIR__ . '/lib/LlmClient.php';
require_once __DIR__ . '/lib/ToolSearch.php';

if (strtoupper((string)($_SERVER['REQUEST_METHOD'] ?? 'GET')) !== 'POST') {
    header('Content-Type: application/json');
    http_response_code(405);
    echo json_encode(['ok' => false, 'error' => ['code' => 'METHOD_NOT_ALLOWED', 'message' => 'POST required']]);
    exit;
}

$raw = (string)file_get_contents('php://input');
$request = json_decode($raw, true);
if (!is_array($request) || !is_array($request['messages'] ?? null)) {
    header('Content-Type: application/json');
    http_response_code(400);
    echo json_encode(['ok' => false, 'error' => ['code' => 'BAD_REQUEST', 'message' => 'Expected JSON body with messages array']]);
    exit;
}

// Disable PHP output buffering & allow client disconnect detection
@ini_set('zlib.output_compression', 'Off');
@ini_set('output_buffering', 'Off');
@set_time_limit(180);
ignore_user_abort(false);
while (ob_get_level() > 0) {
    @ob_end_flush();
}

header('Content-Type: text/event-stream; charset=utf-8');
header('Cache-Control: no-cache, no-transform');
header('Connection: keep-alive');
header('X-Accel-Buffering: no');

$emitSse = static function (string $event, array $data): void {
    if (connection_aborted()) {
        return;
    }
    echo "event: {$event}\n";
    echo 'data: ' . json_encode($data, JSON_UNESCAPED_SLASHES) . "\n\n";
    @flush();
};

$store = new LlmConfigStore();
$config = $store->getEffectiveConfig();

// Auto-activate server-side BM25 tool grounding for large homes (>250 HA entities)
$toolSearch = null;
if (!empty($request['enableTools'])) {
    $topology = is_array($request['topology'] ?? null) ? $request['topology'] : null;
    if ($topology === null) {
        require_once __DIR__ . '/haRegistry.php';
        $topology = ha_registry_build_topology();
    }
    if (is_array($topology) && ToolSearch::shouldActivate($topology)) {
        $toolSearch = new ToolSearch($topology);
    }
}

try {
    LlmClient::streamCompletion($config, $request, $emitSse, $toolSearch);
} catch (LlmClientException $e) {
    $err = $e->toArray();
    $err['apiKeySource'] = $config['apiKeySource'];
    $err['provider'] = $config['provider'];
    $emitSse('error', $err);
} catch (Throwable $e) {
    $emitSse('error', [
        'code' => 'STREAM_INTERRUPTED',
        'message' => 'Unexpected server error while contacting the AI provider.',
        'detail' => $e->getMessage(),
        'httpStatus' => 500,
    ]);
}
