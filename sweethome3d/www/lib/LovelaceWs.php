<?php
// Minimal client for Home Assistant's Core WebSocket API, proxied through
// Supervisor (ws://supervisor/core/websocket) with fallback to ha-config.json
// (ws:// or wss://) for local Docker/standalone setups.
//
// Implements RFC6455 (client handshake, text frames, fragmentation, ping/pong,
// 32-bit-safe 64-bit length framing, partial-write loop, and 16 MB frame cap)
// over a raw stream socket with zero external dependencies.

class LovelaceWsError extends RuntimeException
{
}

class LovelaceWsTransientError extends LovelaceWsError
{
}

class LovelaceWsConn
{
    public const MAX_FRAME_BYTES = 16777216; // 16 MB safety cap

    private $sock;
    private $buf = '';
    private $nextId = 1;

    public function __construct($sock)
    {
        $this->sock = $sock;
    }

    public function close(): void
    {
        if (is_resource($this->sock)) {
            @fclose($this->sock);
        }
        $this->sock = null;
    }

    /**
     * 32-bit-safe RFC6455 64-bit big-endian payload length encoder.
     * Avoids pack('J') which throws/fails on 32-bit armhf/armv7/i386 PHP builds.
     */
    public static function encodeFrameLength64(int $length): string
    {
        if ($length < 0 || $length > self::MAX_FRAME_BYTES) {
            throw new LovelaceWsError("frame_length_out_of_bounds: {$length}");
        }
        return pack('NN', 0, $length);
    }

    /**
     * 32-bit-safe RFC6455 64-bit big-endian payload length decoder.
     * Avoids unpack('J') which fails on 32-bit armhf/armv7/i386 PHP builds.
     */
    public static function decodeFrameLength64(string $bytes): int
    {
        if (strlen($bytes) !== 8) {
            throw new LovelaceWsTransientError('invalid_extended_frame_header');
        }
        $parts = unpack('N2', $bytes);
        $hi = $parts[1] ?? 0;
        $lo = $parts[2] ?? 0;
        if ($hi !== 0 || $lo < 0 || $lo > self::MAX_FRAME_BYTES) {
            throw new LovelaceWsError("frame_too_large: hi={$hi} lo={$lo}");
        }
        return (int)$lo;
    }

    private function writeAll(string $data): void
    {
        $total = strlen($data);
        $written = 0;
        while ($written < $total) {
            $n = @fwrite($this->sock, $written === 0 ? $data : substr($data, $written));
            if ($n === false || $n === 0) {
                $meta = stream_get_meta_data($this->sock);
                throw new LovelaceWsTransientError(!empty($meta['timed_out']) ? 'socket_write_timeout' : 'socket_write_failed');
            }
            $written += $n;
        }
    }

    private function fill(): void
    {
        $chunk = @fread($this->sock, 65536);
        if ($chunk === false || $chunk === '') {
            $meta = stream_get_meta_data($this->sock);
            throw new LovelaceWsTransientError(!empty($meta['timed_out']) ? 'socket_timeout' : 'socket_closed');
        }
        $this->buf .= $chunk;
    }

    private function readExact(int $n): string
    {
        if ($n < 0 || $n > self::MAX_FRAME_BYTES) {
            throw new LovelaceWsError("frame_too_large: {$n}");
        }
        while (strlen($this->buf) < $n) {
            $this->fill();
        }
        $data = substr($this->buf, 0, $n);
        $this->buf = substr($this->buf, $n);
        return $data;
    }

    public function readUntil(string $sep): string
    {
        while (($pos = strpos($this->buf, $sep)) === false) {
            $this->fill();
            if (strlen($this->buf) > 65536) {
                throw new LovelaceWsTransientError('handshake_header_too_large');
            }
        }
        $idx = $pos + strlen($sep);
        $data = substr($this->buf, 0, $idx);
        $this->buf = substr($this->buf, $idx);
        return $data;
    }

    private static function mask(string $payload, string $maskKey): string
    {
        $len = strlen($payload);
        if ($len === 0) {
            return '';
        }
        $repeated = str_repeat($maskKey, (int)ceil($len / 4));
        return $payload ^ substr($repeated, 0, $len);
    }

    private function sendFrame(int $opcode, string $payload): void
    {
        $length = strlen($payload);
        if ($length > self::MAX_FRAME_BYTES) {
            throw new LovelaceWsError("outbound_frame_too_large: {$length}");
        }
        $maskKey = random_bytes(4);
        $header = chr(0x80 | $opcode);
        if ($length < 126) {
            $header .= chr(0x80 | $length);
        } elseif ($length < 65536) {
            $header .= chr(0x80 | 126) . pack('n', $length);
        } else {
            $header .= chr(0x80 | 127) . self::encodeFrameLength64($length);
        }
        $header .= $maskKey;
        $this->writeAll($header . self::mask($payload, $maskKey));
    }

    public function sendText(string $text): void
    {
        $this->sendFrame(0x1, $text);
    }

    private function recvFrame(): array
    {
        $b = $this->readExact(2);
        $b1 = ord($b[0]);
        $b2 = ord($b[1]);
        $fin = ($b1 & 0x80) !== 0;
        $opcode = $b1 & 0x0F;
        $masked = ($b2 & 0x80) !== 0;
        $length = $b2 & 0x7F;
        if ($length === 126) {
            $length = unpack('n', $this->readExact(2))[1];
        } elseif ($length === 127) {
            $length = self::decodeFrameLength64($this->readExact(8));
        }
        $maskKey = $masked ? $this->readExact(4) : null;
        $payload = $length > 0 ? $this->readExact($length) : '';
        if ($masked && $maskKey !== null) {
            $payload = self::mask($payload, $maskKey);
        }
        return [$fin, $opcode, $payload];
    }

    public function recvMessage(): string
    {
        $chunks = [];
        $totalLen = 0;
        while (true) {
            [$fin, $opcode, $payload] = $this->recvFrame();
            if ($opcode === 0x9) { // ping -> reply pong
                $this->sendFrame(0xA, $payload);
                continue;
            }
            if ($opcode === 0xA) { // pong, ignore
                continue;
            }
            if ($opcode === 0x8) { // close
                throw new LovelaceWsTransientError('ws_closed_by_server');
            }
            $totalLen += strlen($payload);
            if ($totalLen > self::MAX_FRAME_BYTES) {
                throw new LovelaceWsError("message_too_large: {$totalLen}");
            }
            $chunks[] = $payload;
            if ($fin) {
                break;
            }
        }
        return implode('', $chunks);
    }

    /** @return mixed */
    public function call(string $type, array $extra = [])
    {
        $msgId = $this->nextId++;
        $this->sendText(json_encode(array_merge(['id' => $msgId, 'type' => $type], $extra)));
        while (true) {
            $msg = json_decode($this->recvMessage(), true);
            if (!is_array($msg)) {
                throw new LovelaceWsError("{$type}_failed: invalid_json_response");
            }
            if (($msg['id'] ?? null) === $msgId && ($msg['type'] ?? null) === 'result') {
                if (empty($msg['success'])) {
                    $err = $msg['error'] ?? [];
                    throw new LovelaceWsError("{$type}_failed: " . ($err['message'] ?? json_encode($err)));
                }
                return $msg['result'] ?? null;
            }
            // ignore unrelated events and keep waiting for our response
        }
    }
}

/**
 * Resolve HA WebSocket connection parameters:
 * 1. Supervisor proxy (SUPERVISOR_TOKEN) -> tcp://supervisor:80 /core/websocket
 * 2. Fallback to ha-config.json (for local Docker/standalone setups) -> tcp:// or tls:// /api/websocket
 */
function lovelace_ws_resolve_target(): array
{
    $supervisorToken = getenv('SUPERVISOR_TOKEN');
    if (is_string($supervisorToken) && $supervisorToken !== '') {
        return [
            'scheme' => 'tcp',
            'host' => 'supervisor',
            'port' => 80,
            'hostHeader' => 'supervisor',
            'path' => '/core/websocket',
            'token' => $supervisorToken,
        ];
    }

    $configFile = dirname(__DIR__) . '/ha-config.json';
    if (!is_file($configFile)) {
        throw new LovelaceWsError('SUPERVISOR_TOKEN not set and ha-config.json not found');
    }

    $cfg = json_decode((string)@file_get_contents($configFile), true);
    $address = is_array($cfg) ? trim((string)($cfg['homeAssistantAddress'] ?? '')) : '';
    $token = is_array($cfg) ? trim((string)($cfg['homeAssistantAccessToken'] ?? '')) : '';
    $useSSL = is_array($cfg) ? (bool)($cfg['useSSL'] ?? true) : true;

    if ($address === '' || $token === '') {
        throw new LovelaceWsError('SUPERVISOR_TOKEN not set and ha-config.json missing address or token');
    }

    $clean = preg_replace('#^https?://#i', '', $address);
    $clean = rtrim((string)$clean, '/');
    $parsed = parse_url(($useSSL ? 'https://' : 'http://') . $clean);
    $host = $parsed['host'] ?? '';
    $port = (int)($parsed['port'] ?? ($useSSL ? 443 : 8123));
    if ($host === '') {
        throw new LovelaceWsError('Invalid homeAssistantAddress in ha-config.json');
    }

    return [
        'scheme' => $useSSL ? 'tls' : 'tcp',
        'host' => $host,
        'port' => $port,
        'hostHeader' => $port ? "{$host}:{$port}" : $host,
        'path' => '/api/websocket',
        'token' => $token,
    ];
}

function lovelace_ws_connect_and_auth(int $timeoutSec = 8): LovelaceWsConn
{
    $target = lovelace_ws_resolve_target();
    $connectTimeout = max(5, min($timeoutSec, 15));
    $context = null;
    if ($target['scheme'] === 'tls') {
        $context = stream_context_create([
            'ssl' => [
                'verify_peer' => false,
                'verify_peer_name' => false,
                'allow_self_signed' => true,
            ],
        ]);
    }

    $remote = "{$target['scheme']}://{$target['host']}:{$target['port']}";
    $sock = $context
        ? @stream_socket_client($remote, $errno, $errstr, $connectTimeout, STREAM_CLIENT_CONNECT, $context)
        : @stream_socket_client($remote, $errno, $errstr, $connectTimeout);

    if (!$sock) {
        throw new LovelaceWsTransientError("connect_failed: {$errstr}");
    }
    stream_set_timeout($sock, max(5, $timeoutSec));

    $key = base64_encode(random_bytes(16));
    $request = "GET {$target['path']} HTTP/1.1\r\n" .
        "Host: {$target['hostHeader']}\r\n" .
        "Upgrade: websocket\r\n" .
        "Connection: Upgrade\r\n" .
        "Sec-WebSocket-Key: {$key}\r\n" .
        "Sec-WebSocket-Version: 13\r\n" .
        "\r\n";

    $conn = new LovelaceWsConn($sock);
    $written = @fwrite($sock, $request);
    if ($written === false || $written < strlen($request)) {
        $conn->close();
        throw new LovelaceWsTransientError('ws_handshake_write_failed');
    }

    $statusLine = strtok($conn->readUntil("\r\n\r\n"), "\r\n");
    if (strpos((string)$statusLine, ' 101 ') === false) {
        $conn->close();
        throw new LovelaceWsTransientError("ws_handshake_failed: {$statusLine}");
    }

    $first = json_decode($conn->recvMessage(), true);
    if (($first['type'] ?? null) === 'auth_required') {
        $conn->sendText(json_encode(['type' => 'auth', 'access_token' => $target['token']]));
        $authResult = json_decode($conn->recvMessage(), true);
        if (($authResult['type'] ?? null) !== 'auth_ok') {
            $conn->close();
            throw new LovelaceWsError('auth_failed: ' . json_encode($authResult));
        }
    } elseif (($first['type'] ?? null) !== 'auth_ok') {
        $conn->close();
        throw new LovelaceWsError('unexpected_first_message: ' . json_encode($first));
    }

    return $conn;
}

function lovelace_ws_list_dashboards(): array
{
    $conn = lovelace_ws_connect_and_auth(8);
    try {
        $dashboards = $conn->call('lovelace/dashboards/list') ?? [];

        $hasDefault = false;
        foreach ($dashboards as $d) {
            if (($d['url_path'] ?? null) === null) {
                $hasDefault = true;
                break;
            }
        }
        if (!$hasDefault) {
            array_unshift($dashboards, ['url_path' => null, 'title' => 'Overview']);
        }

        $result = [];
        foreach ($dashboards as $dashboard) {
            $urlPath = $dashboard['url_path'] ?? null;
            try {
                $config = $conn->call('lovelace/config', $urlPath ? ['url_path' => $urlPath] : []);
                $viewList = [];
                foreach (($config['views'] ?? []) as $i => $v) {
                    $viewList[] = ['index' => $i, 'title' => $v['title'] ?? ('View ' . ($i + 1))];
                }
            } catch (LovelaceWsError $e) {
                $viewList = [];
            }
            $result[] = [
                'url_path' => $urlPath,
                'title' => $dashboard['title'] ?? 'Overview',
                'views' => $viewList,
            ];
        }
        return $result;
    } finally {
        $conn->close();
    }
}

function lovelace_ws_add_card(array $args): array
{
    $urlPath = $args['url_path'] ?? null;
    $viewIndex = $args['view_index'];
    $card = $args['card'];

    $conn = lovelace_ws_connect_and_auth(8);
    try {
        $config = $conn->call('lovelace/config', $urlPath ? ['url_path' => $urlPath] : []);

        $views = $config['views'] ?? [];
        if ($viewIndex < 0 || $viewIndex >= count($views)) {
            return ['ok' => false, 'reason' => 'invalid_view', 'card' => $card];
        }

        $view = $views[$viewIndex];
        $isUnsupportedLayout = isset($config['strategy'])
            || isset($view['strategy'])
            || isset($view['sections'])
            || ($view['type'] ?? null) === 'sections';
        if ($isUnsupportedLayout) {
            return ['ok' => false, 'reason' => 'unsupported_view_layout', 'card' => $card];
        }

        if (!isset($view['cards']) || !is_array($view['cards'])) {
            $view['cards'] = [];
        }
        $view['cards'][] = $card;
        $views[$viewIndex] = $view;
        $config['views'] = $views;

        $saveArgs = ['config' => $config];
        if ($urlPath) {
            $saveArgs['url_path'] = $urlPath;
        }
        try {
            $conn->call('lovelace/config/save', $saveArgs);
        } catch (LovelaceWsError $e) {
            return ['ok' => false, 'reason' => 'save_failed: ' . $e->getMessage(), 'card' => $card];
        }

        return ['ok' => true];
    } finally {
        $conn->close();
    }
}

function lovelace_ws_register_resource(string $url, string $marker): string
{
    $conn = lovelace_ws_connect_and_auth(8);
    try {
        $existing = $conn->call('lovelace/resources') ?? [];
        $matches = [];
        foreach ($existing as $resource) {
            $resUrl = $resource['url'] ?? '';
            $resId = $resource['id'] ?? null;
            if ($resId !== null && strpos($resUrl, $marker) !== false) {
                $matches[] = $resource;
            }
        }

        if (
            count($matches) === 1
            && ($matches[0]['url'] ?? '') === $url
            && ($matches[0]['type'] ?? '') === 'module'
        ) {
            return 'unchanged';
        }

        if (count($matches) >= 1) {
            $primary = array_shift($matches);
            foreach ($matches as $dup) {
                try {
                    $conn->call('lovelace/resources/delete', ['resource_id' => $dup['id']]);
                } catch (LovelaceWsTransientError $e) {
                    throw $e;
                } catch (LovelaceWsError $e) {
                    // Best-effort cleanup of duplicate stale entries.
                }
            }

            if (($primary['url'] ?? '') === $url && ($primary['type'] ?? '') === 'module') {
                return 'updated';
            }

            try {
                $conn->call('lovelace/resources/update', [
                    'resource_id' => $primary['id'],
                    'res_type' => 'module',
                    'url' => $url,
                ]);
                return 'updated';
            } catch (LovelaceWsTransientError $e) {
                throw $e;
            } catch (LovelaceWsError $e) {
                try {
                    $conn->call('lovelace/resources/delete', ['resource_id' => $primary['id']]);
                } catch (LovelaceWsTransientError $te) {
                    throw $te;
                } catch (LovelaceWsError $ignored) {
                    // Keep going and create the current entry.
                }
            }
        }

        $conn->call('lovelace/resources/create', [
            'res_type' => 'module',
            'url' => $url,
        ]);
        return 'created';
    } finally {
        $conn->close();
    }
}

/**
 * Fetch Home Assistant floor, area, device, and entity registries over a single WS session.
 */
function ha_ws_fetch_registries(int $timeoutSec = 10): array
{
    $conn = lovelace_ws_connect_and_auth($timeoutSec);
    try {
        $floors = [];
        try {
            $floors = $conn->call('config/floor_registry/list') ?? [];
        } catch (LovelaceWsError $e) {
            // Older HA Core builds may not expose floor_registry; degrade gracefully.
            $floors = [];
        }

        $areas = $conn->call('config/area_registry/list') ?? [];
        $devices = $conn->call('config/device_registry/list') ?? [];
        $entities = $conn->call('config/entity_registry/list') ?? [];

        return [
            'floors' => is_array($floors) ? $floors : [],
            'areas' => is_array($areas) ? $areas : [],
            'devices' => is_array($devices) ? $devices : [],
            'entities' => is_array($entities) ? $entities : [],
        ];
    } finally {
        $conn->close();
    }
}

/**
 * Invoke Home Assistant's native `ai_task.generate_data` service with `return_response: true`.
 */
function ha_ws_call_ai_task(
    string $entityId,
    string $instructions,
    ?array $structure = null,
    int $timeoutSec = 120
): array {
    $conn = lovelace_ws_connect_and_auth($timeoutSec);
    try {
        $serviceData = [
            'task_name' => 'hasweethome3d_authoring',
            'instructions' => $instructions,
        ];
        if (trim($entityId) !== '') {
            $serviceData['entity_id'] = trim($entityId);
        }
        if ($structure !== null && count($structure) > 0) {
            $serviceData['structure'] = $structure;
        }

        $result = $conn->call('call_service', [
            'domain' => 'ai_task',
            'service' => 'generate_data',
            'service_data' => $serviceData,
            'return_response' => true,
        ]);

        return is_array($result) ? $result : ['response' => $result];
    } finally {
        $conn->close();
    }
}
