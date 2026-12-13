<?php
/**
 * LlmClient.php
 *
 * Zero-dependency PHP 8.2 cURL + WebSocket LLM proxy client supporting:
 *   1. OpenAI-compatible adapter (OpenRouter, OpenAI, Gemini, OpenCode, Ollama, custom)
 *   2. Anthropic Messages API adapter (Claude)
 *   3. Home Assistant native `ai_task.generate_data` adapter (via LovelaceWs.php)
 *
 * Security & Resilience:
 *   - Strict SSRF guard rejecting supervisor, 172.30.32.0/23, 169.254.0.0/16,
 *     non-http(s) schemes, and DNS-resolved blocked IPs.
 *   - Never forwards SUPERVISOR_TOKEN to any external provider.
 *   - Checks connection_aborted() inside CURLOPT_WRITEFUNCTION to stop billing immediately.
 *   - Emits SSE `: keepalive` comments every 15s during silent reasoning periods.
 *   - Auto-downgrades structured outputs: Tier 1 (json_schema) -> Tier 2 (json_object) -> Tier 3 (plain).
 */

require_once __DIR__ . '/LlmConfigStore.php';
require_once __DIR__ . '/LovelaceWs.php';
require_once __DIR__ . '/ToolSearch.php';

class LlmClientException extends RuntimeException
{
    public string $errorCode;
    public int $httpStatus;
    public ?int $retryAfterSec;
    public string $detail;

    public function __construct(
        string $errorCode,
        string $message,
        int $httpStatus = 502,
        ?int $retryAfterSec = null,
        string $detail = ''
    ) {
        parent::__construct($message, $httpStatus);
        $this->errorCode = $errorCode;
        $this->httpStatus = $httpStatus;
        $this->retryAfterSec = $retryAfterSec;
        $this->detail = $detail !== '' ? $detail : $message;
    }

    public function toArray(): array
    {
        return [
            'code' => $this->errorCode,
            'message' => $this->getMessage(),
            'httpStatus' => $this->httpStatus,
            'retryAfterSec' => $this->retryAfterSec,
            'detail' => $this->detail,
        ];
    }
}

class LlmClient
{
    public const USER_AGENT = 'HASweetHome3D/1.2.0';

    private const NOISE_MODEL_PATTERNS = [
        'whisper',
        'tts',
        'embedding',
        'embed',
        'dall-e',
        'moderation',
        'realtime',
        'transcribe',
        'speech',
        'rerank',
        'bge-',
        'audio-preview',
        'imagen',
        'veo-',
        'sora',
        'omni-moderation',
        'aqa',
        'learnlm',
        'image-generation',
        'robotics',
        'computer-use',
        'lyria',
        'nano-banana',
        '-live',
        '-image',
        'native-audio',
        'genie-',
        'antigravity-',
        'deep-research-',
        'decision-',
    ];

    public static function normalizeModelId(string $id): string
    {
        $trimmed = trim($id);
        if (str_starts_with($trimmed, 'models/')) {
            return substr($trimmed, 7);
        }
        return $trimmed;
    }

    /**
     * Check whether a JSON Schema contains any unconstrained object node
     * (type: "object" with missing or empty properties), which Gemini's
     * response_schema and Anthropic's output_config.format reject with HTTP 400.
     */
    public static function schemaHasUnconstrainedObject(array $schema): bool
    {
        $type = $schema['type'] ?? null;
        $isObj = ($type === 'object') || (is_array($type) && in_array('object', $type, true));
        if ($isObj) {
            $props = $schema['properties'] ?? null;
            if (!is_array($props) || count($props) === 0) {
                return true;
            }
            foreach ($props as $propSchema) {
                if (is_array($propSchema) && self::schemaHasUnconstrainedObject($propSchema)) {
                    return true;
                }
            }
        }
        if (isset($schema['items']) && is_array($schema['items'])) {
            if (self::schemaHasUnconstrainedObject($schema['items'])) {
                return true;
            }
        }
        foreach (['anyOf', 'oneOf', 'allOf'] as $comb) {
            if (isset($schema[$comb]) && is_array($schema[$comb])) {
                foreach ($schema[$comb] as $sub) {
                    if (is_array($sub) && self::schemaHasUnconstrainedObject($sub)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    /**
     * Normalize a JSON Schema for Anthropic's GA output_config.format (json_schema):
     *   - Inject additionalProperties: false on every object node
     *   - Strip unsupported array/metadata constraints (maxItems, uniqueItems, minItems > 1)
     *   - Return null if any object node is unconstrained (empty/missing properties) so
     *     the caller routes directly to forced_tool without a wasted HTTP 400 round-trip.
     */
    public static function normalizeSchemaForAnthropic(array $schema): ?array
    {
        $out = $schema;
        unset($out['maxItems'], $out['uniqueItems'], $out['$schema'], $out['$id'], $out['title'], $out['default']);
        if (isset($out['minItems']) && (int)$out['minItems'] > 1) {
            unset($out['minItems']);
        }

        $type = $out['type'] ?? null;
        $isObj = ($type === 'object') || (is_array($type) && in_array('object', $type, true));
        if ($isObj) {
            $props = $out['properties'] ?? null;
            if (!is_array($props) || count($props) === 0) {
                return null;
            }
            $normProps = [];
            foreach ($props as $k => $propSchema) {
                if (is_array($propSchema)) {
                    $norm = self::normalizeSchemaForAnthropic($propSchema);
                    if ($norm === null) {
                        return null;
                    }
                    $normProps[$k] = $norm;
                } else {
                    $normProps[$k] = $propSchema;
                }
            }
            $out['properties'] = $normProps;
            $out['additionalProperties'] = false;
        }

        if (isset($out['items']) && is_array($out['items'])) {
            $normItems = self::normalizeSchemaForAnthropic($out['items']);
            if ($normItems === null) {
                return null;
            }
            $out['items'] = $normItems;
        }

        foreach (['anyOf', 'oneOf', 'allOf'] as $comb) {
            if (isset($out[$comb]) && is_array($out[$comb])) {
                $normSubs = [];
                foreach ($out[$comb] as $sub) {
                    if (is_array($sub)) {
                        $norm = self::normalizeSchemaForAnthropic($sub);
                        if ($norm === null) {
                            return null;
                        }
                        $normSubs[] = $norm;
                    }
                }
                $out[$comb] = $normSubs;
            }
        }

        return $out;
    }

    /**
     * Normalize OpenAI-style messages into Anthropic system + strictly alternating user/assistant turns.
     * Strips empty blocks, coalesces consecutive same-role turns, and ensures the first turn is user.
     */
    public static function normalizeAnthropicMessages(array $messages): array
    {
        $systemParts = [];
        $anthMessages = [];

        foreach ($messages as $m) {
            if (!is_array($m)) {
                continue;
            }
            $role = (string)($m['role'] ?? 'user');
            $content = $m['content'] ?? '';
            if ($role === 'system') {
                $sysText = trim(is_string($content) ? $content : (string)json_encode($content, JSON_UNESCAPED_SLASHES));
                if ($sysText !== '') {
                    $systemParts[] = $sysText;
                }
                continue;
            }

            $blocks = [];
            if (is_array($content)) {
                foreach ($content as $part) {
                    if (!is_array($part)) {
                        continue;
                    }
                    if (($part['type'] ?? '') === 'text') {
                        $txt = (string)($part['text'] ?? '');
                        if (trim($txt) !== '') {
                            $blocks[] = ['type' => 'text', 'text' => $txt];
                        }
                    } elseif (($part['type'] ?? '') === 'image_url') {
                        $dataUrl = (string)($part['image_url']['url'] ?? '');
                        if (preg_match('#^data:(image/[a-zA-Z0-9.+-]+);base64,(.+)$#s', $dataUrl, $matches)) {
                            $blocks[] = [
                                'type' => 'image',
                                'source' => [
                                    'type' => 'base64',
                                    'media_type' => $matches[1],
                                    'data' => $matches[2],
                                ],
                            ];
                        }
                    }
                }
            } else {
                $txt = (string)$content;
                if (trim($txt) !== '') {
                    $blocks[] = ['type' => 'text', 'text' => $txt];
                }
            }

            if (count($blocks) === 0) {
                continue;
            }

            $normRole = $role === 'assistant' ? 'assistant' : 'user';
            $lastIdx = count($anthMessages) - 1;
            if ($lastIdx >= 0 && $anthMessages[$lastIdx]['role'] === $normRole) {
                $anthMessages[$lastIdx]['content'] = array_merge($anthMessages[$lastIdx]['content'], $blocks);
            } else {
                $anthMessages[] = [
                    'role' => $normRole,
                    'content' => $blocks,
                ];
            }
        }

        if (count($anthMessages) === 0 || $anthMessages[0]['role'] !== 'user') {
            array_unshift($anthMessages, [
                'role' => 'user',
                'content' => [['type' => 'text', 'text' => 'Continue.']],
            ]);
        }

        return [
            'system' => implode("\n\n", $systemParts),
            'messages' => $anthMessages,
        ];
    }

    /**
     * Validate an outbound LLM URL against SSRF targets.
     * Allows public HTTPS and LAN/RFC1918/.local HTTP(S) (for local Ollama/vLLM),
     * while explicitly blocking HA Supervisor, cloud metadata IPs, and non-HTTP schemes.
     */
    public static function validateUrl(string $url): void
    {
        $trimmed = trim($url);
        if ($trimmed === '') {
            throw new LlmClientException('SSRF_BLOCKED', 'Endpoint URL is empty.', 400);
        }
        $parts = @parse_url($trimmed);
        if (!is_array($parts) || empty($parts['scheme']) || empty($parts['host'])) {
            throw new LlmClientException('SSRF_BLOCKED', 'Malformed endpoint URL.', 400);
        }

        $scheme = strtolower((string)$parts['scheme']);
        if ($scheme !== 'http' && $scheme !== 'https') {
            throw new LlmClientException(
                'SSRF_BLOCKED',
                "Blocked unsupported URL scheme '{$scheme}://'. Only http:// and https:// are allowed.",
                400
            );
        }

        $host = strtolower(trim((string)$parts['host'], '[]'));
        $blockedHosts = [
            'supervisor',
            'hassio',
            'supervisor.local',
            'hassio.local',
            'metadata.google.internal',
            'metadata',
            '169.254.169.254',
            '0.0.0.0',
        ];
        if (in_array($host, $blockedHosts, true) || str_ends_with($host, '.supervisor') || str_ends_with($host, '.hassio')) {
            throw new LlmClientException(
                'SSRF_BLOCKED',
                "Blocked protected internal host '{$host}'.",
                400
            );
        }

        if (filter_var($host, FILTER_VALIDATE_IP) !== false) {
            self::assertIpAllowed($host);
            return;
        }

        // Reject non-canonical numeric / hex / octal IPv4 hostnames (e.g. 2887655425, 0xac1e2001, 0254.0.0.1)
        // that bypass FILTER_VALIDATE_IP but are parsed as IPv4 literals by libcurl.
        if (
            preg_match('/^(?:0x[0-9a-f]+|\d+)$/i', $host) === 1
            || preg_match('/^(?:0[0-7]+|0x[0-9a-f]+|\d+)(?:\.(?:0[0-7]+|0x[0-9a-f]+|\d+)){1,3}$/i', $host) === 1
        ) {
            throw new LlmClientException(
                'SSRF_BLOCKED',
                "Blocked non-canonical numeric IP hostname '{$host}'.",
                400
            );
        }

        // Resolve DNS and inspect all A/AAAA records so DNS rebinding to supervisor/metadata is blocked
        $ips = [];
        $aRecords = @gethostbynamel($host);
        if (is_array($aRecords)) {
            $ips = array_merge($ips, $aRecords);
        }
        if (function_exists('dns_get_record')) {
            $aaaa = @dns_get_record($host, DNS_AAAA);
            if (is_array($aaaa)) {
                foreach ($aaaa as $rec) {
                    if (!empty($rec['ipv6'])) {
                        $ips[] = (string)$rec['ipv6'];
                    }
                }
            }
        }
        foreach ($ips as $ip) {
            self::assertIpAllowed($ip);
        }
    }

    private static function assertIpAllowed(string $ip): void
    {
        // IPv4 checks
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
            $long = ip2long($ip);
            if ($long === false) {
                throw new LlmClientException('SSRF_BLOCKED', "Invalid IP address '{$ip}'.", 400);
            }
            $blockedRanges = [
                ['172.30.32.0', 23],   // Home Assistant Supervisor docker network (172.30.32.0 - 172.30.33.255)
                ['169.254.0.0', 16],   // Link-local / AWS/GCP/Azure metadata (169.254.169.254)
                ['0.0.0.0', 8],        // Unspecified network
            ];
            foreach ($blockedRanges as [$net, $maskBits]) {
                $netLong = ip2long($net);
                $mask = ~((1 << (32 - $maskBits)) - 1);
                if (($long & $mask) === ($netLong & $mask)) {
                    throw new LlmClientException(
                        'SSRF_BLOCKED',
                        "Endpoint resolves to blocked address '{$ip}' ({$net}/{$maskBits}).",
                        400
                    );
                }
            }
            return;
        }

        // IPv6 checks (IPv4-mapped ::ffff:x.x.x.x, link-local fe80::/10, unspecified ::)
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false) {
            $bin = @inet_pton($ip);
            if ($bin === false || strlen($bin) !== 16) {
                throw new LlmClientException('SSRF_BLOCKED', "Invalid IPv6 address '{$ip}'.", 400);
            }
            // Unspecified :: (all 16 zero bytes)
            if ($bin === str_repeat("\0", 16)) {
                throw new LlmClientException('SSRF_BLOCKED', "Endpoint resolves to blocked IPv6 address '{$ip}'.", 400);
            }
            // Link-local fe80::/10 (first byte 0xfe, top 2 bits of second byte 0x80..0xbf)
            $b0 = ord($bin[0]);
            $b1 = ord($bin[1]);
            if ($b0 === 0xFE && ($b1 & 0xC0) === 0x80) {
                throw new LlmClientException('SSRF_BLOCKED', "Endpoint resolves to blocked IPv6 address '{$ip}'.", 400);
            }
            // IPv4-mapped IPv6 ::ffff:0:0/96 or deprecated IPv4-compatible ::/96 (excluding ::1 loopback)
            $prefix10 = substr($bin, 0, 10);
            $bytes10_11 = substr($bin, 10, 2);
            if ($prefix10 === str_repeat("\0", 10) && ($bytes10_11 === "\xFF\xFF" || ($bytes10_11 === "\x00\x00" && substr($bin, 12, 4) !== "\x00\x00\x00\x01"))) {
                $mappedV4 = @inet_ntop(substr($bin, 12, 4));
                if (is_string($mappedV4) && $mappedV4 !== '') {
                    self::assertIpAllowed($mappedV4);
                }
            }
        }
    }

    /**
     * Filter non-chat noise models (whisper, tts, embedding, dall-e, moderation, realtime).
     */
    public static function filterChatModels(array $models): array
    {
        $out = [];
        $seen = [];
        foreach ($models as $m) {
            $rawId = is_array($m) ? trim((string)($m['id'] ?? '')) : trim((string)$m);
            $id = self::normalizeModelId($rawId);
            if ($id === '' || isset($seen[$id])) {
                continue;
            }
            $lower = strtolower($id);
            $isNoise = false;
            foreach (self::NOISE_MODEL_PATTERNS as $pat) {
                if (str_contains($lower, $pat)) {
                    $isNoise = true;
                    break;
                }
            }
            if ($isNoise) {
                continue;
            }
            $seen[$id] = true;
            $label = is_array($m) ? (string)($m['name'] ?? $id) : $id;
            $vision = is_array($m) && array_key_exists('vision', $m)
                ? (bool)$m['vision']
                : self::inferVisionSupport($lower);
            $free = is_array($m) && array_key_exists('free', $m)
                ? (bool)$m['free']
                : str_contains($lower, ':free');
            $out[] = [
                'id' => $id,
                'name' => $label,
                'vision' => $vision,
                'free' => $free,
            ];
        }
        return $out;
    }

    private static function inferVisionSupport(string $lowerId): bool
    {
        foreach (['gpt-4o', 'gpt-4.1', 'gpt-5', 'claude-3', 'claude-4', 'claude-sonnet', 'claude-opus', 'claude-haiku', 'gemini-', 'llava', 'qwen2.5-vl', 'qwen-vl', 'pixtral', 'llama-3.2-11b-vision', 'llama-3.2-90b-vision', 'openrouter/auto'] as $k) {
            if (str_contains($lowerId, $k)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Resolve effective base URL and adapter for a config array.
     */
    public static function resolveProviderEndpoint(array $config): array
    {
        $provider = (string)($config['provider'] ?? 'none');
        $presets = LlmConfigStore::getProviderPresets();
        if ($provider === 'none' || !isset($presets[$provider])) {
            throw new LlmClientException('NOT_CONFIGURED', 'No AI provider is configured yet.', 400);
        }
        $preset = $presets[$provider];
        if ($preset['requiresKey'] && trim((string)($config['apiKey'] ?? '')) === '') {
            throw new LlmClientException('NOT_CONFIGURED', "An API key is required for {$preset['label']}.", 400);
        }

        $baseUrl = trim((string)($config['baseUrl'] ?? ''));
        if ($baseUrl === '') {
            $baseUrl = (string)$preset['defaultBaseUrl'];
        }
        $baseUrl = rtrim($baseUrl, '/');

        // Normalize Ollama URLs if user entered http://host:11434 without /v1
        if ($provider === 'ollama' && $baseUrl !== '' && !str_ends_with($baseUrl, '/v1')) {
            $baseUrl .= '/v1';
        }

        if ($preset['adapter'] !== 'home_assistant') {
            if ($baseUrl === '') {
                throw new LlmClientException('NOT_CONFIGURED', "Base URL is required for {$preset['label']}.", 400);
            }
            self::validateUrl($baseUrl);
        }

        return [
            'provider' => $provider,
            'adapter' => $preset['adapter'],
            'baseUrl' => $baseUrl,
            'defaultModel' => (string)$preset['defaultModel'],
            'apiKey' => trim((string)($config['apiKey'] ?? '')),
            'label' => $preset['label'],
        ];
    }

    /**
     * Pick the automatic default model from a provider's `/models` list.
     * - anthropic: prefer the newest `claude-sonnet-*` model (Anthropic returns newest first),
     *   then `claude-haiku-*`, else first listed model, or 'claude-sonnet-4-6' fallback when list is empty.
     * - opencode_go: prefer a Qwen/GLM flash model if present, else any Qwen/GLM model, else first available.
     * - opencode: first available chat model, or 'gpt-5.4-mini' fallback when list is empty.
     * - others: first available chat model.
     */
    public static function pickAutoModel(string $provider, array $models): string
    {
        if ($provider === 'anthropic') {
            foreach ($models as $m) {
                $id = trim((string)($m['id'] ?? ''));
                if ($id !== '' && str_contains(strtolower($id), 'claude-sonnet')) {
                    return $id;
                }
            }
            foreach ($models as $m) {
                $id = trim((string)($m['id'] ?? ''));
                if ($id !== '' && str_contains(strtolower($id), 'claude-haiku')) {
                    return $id;
                }
            }
            if (!empty($models[0]['id'])) {
                return trim((string)$models[0]['id']);
            }
            return 'claude-sonnet-4-6';
        }
        if ($provider === 'opencode_go') {
            foreach ($models as $m) {
                $id = trim((string)($m['id'] ?? ''));
                $lower = strtolower($id);
                if ($id !== '' && str_contains($lower, 'deepseek') && str_contains($lower, 'flash')) {
                    return $id;
                }
            }
            foreach ($models as $m) {
                $id = trim((string)($m['id'] ?? ''));
                $lower = strtolower($id);
                if ($id !== '' && str_contains($lower, 'flash') && (str_contains($lower, 'qwen') || str_contains($lower, 'glm'))) {
                    return $id;
                }
            }
            foreach ($models as $m) {
                $id = trim((string)($m['id'] ?? ''));
                $lower = strtolower($id);
                if ($id !== '' && (str_contains($lower, 'qwen') || str_contains($lower, 'glm'))) {
                    return $id;
                }
            }
        }
        if (!empty($models[0]['id'])) {
            return trim((string)$models[0]['id']);
        }
        if ($provider === 'opencode') {
            return 'gpt-5.4-mini';
        }
        return '';
    }

    /**
     * Resolve the active model ID (supports Automatic-by-default + editor role override).
     */
    public static function resolveModelId(array $config, string $role = 'architect', ?array $preloadedModels = null): string
    {
        $ep = self::resolveProviderEndpoint($config);
        $editorModel = trim((string)($config['editorModel'] ?? ''));
        $primaryModel = trim((string)($config['model'] ?? ''));

        if ($role === 'editor' && $editorModel !== '') {
            return $editorModel;
        }
        if ($primaryModel !== '') {
            return $primaryModel;
        }
        if ($ep['defaultModel'] !== '') {
            return $ep['defaultModel'];
        }

        // Dynamic auto-detection for home_assistant, opencode, opencode_go, ollama, openai_compatible
        if ($ep['adapter'] === 'home_assistant') {
            if ($preloadedModels !== null) {
                if (!empty($preloadedModels[0]['id'])) {
                    return (string)$preloadedModels[0]['id'];
                }
            } else {
                require_once dirname(__DIR__) . '/haRegistry.php';
                $topo = ha_registry_build_topology();
                if (!empty($topo['aiTasks'][0]['entity_id'])) {
                    return (string)$topo['aiTasks'][0]['entity_id'];
                }
            }
            throw new LlmClientException(
                'MODEL_NOT_FOUND',
                'No ai_task.* entity found in Home Assistant. Configure an AI Task integration in HA Settings -> Devices & Services.',
                404
            );
        }

        $models = $preloadedModels !== null ? $preloadedModels : self::listModels($config);
        $picked = self::pickAutoModel($ep['provider'], $models);
        if ($picked !== '') {
            return $picked;
        }
        throw new LlmClientException(
            'MODEL_NOT_FOUND',
            "No models detected from {$ep['label']}. Enter a model ID in AI Settings.",
            404
        );
    }

    /**
     * List available chat-capable models (noise-filtered).
     */
    public static function listModels(array $config): array
    {
        $ep = self::resolveProviderEndpoint($config);

        if ($ep['adapter'] === 'home_assistant') {
            require_once dirname(__DIR__) . '/haRegistry.php';
            $topo = ha_registry_build_topology();
            $out = [];
            foreach (($topo['aiTasks'] ?? []) as $t) {
                $out[] = [
                    'id' => (string)$t['entity_id'],
                    'name' => (string)($t['name'] ?? $t['entity_id']),
                    'vision' => false,
                    'free' => false,
                ];
            }
            return $out;
        }

        // Ollama native /api/tags fallback if /v1/models fails or returns empty
        if ($ep['provider'] === 'ollama') {
            try {
                $tagsUrl = preg_replace('#/v1$#', '', $ep['baseUrl']) . '/api/tags';
                self::validateUrl($tagsUrl);
                $res = self::httpJson('GET', $tagsUrl, ['User-Agent: ' . self::USER_AGENT], null, 12);
                $rawModels = [];
                foreach (($res['body']['models'] ?? []) as $m) {
                    if (!empty($m['name'])) {
                        $rawModels[] = ['id' => (string)$m['name'], 'name' => (string)$m['name']];
                    }
                }
                if (count($rawModels) > 0) {
                    return self::filterChatModels($rawModels);
                }
            } catch (Throwable $ignored) {
                // fall through to /v1/models
            }
        }

        $headers = self::buildHeaders($ep);
        $url = $ep['baseUrl'] . '/models';
        self::validateUrl($url);

        try {
            $res = self::httpJson('GET', $url, $headers, null, 15);
            $list = $res['body']['data'] ?? $res['body']['models'] ?? [];
            $mapped = [];
            if (is_array($list)) {
                foreach ($list as $item) {
                    if (!is_array($item)) {
                        continue;
                    }
                    $id = self::normalizeModelId((string)($item['id'] ?? $item['name'] ?? ''));
                    if ($id === '') {
                        continue;
                    }
                    $arch = is_array($item['architecture'] ?? null) ? $item['architecture'] : [];
                    $modality = strtolower((string)($arch['modality'] ?? ''));
                    $inputMods = is_array($arch['input_modalities'] ?? null) ? $arch['input_modalities'] : [];
                    $hasVision = str_contains($modality, 'image')
                        || in_array('image', $inputMods, true)
                        || self::inferVisionSupport(strtolower($id));
                    $pricing = is_array($item['pricing'] ?? null) ? $item['pricing'] : [];
                    $isFree = str_contains(strtolower($id), ':free')
                        || (isset($pricing['prompt'], $pricing['completion'])
                            && (float)$pricing['prompt'] === 0.0
                            && (float)$pricing['completion'] === 0.0);

                    $mapped[] = [
                        'id' => $id,
                        'name' => (string)($item['display_name'] ?? $item['name'] ?? $id),
                        'vision' => $hasVision,
                        'free' => $isFree,
                    ];
                }
            }
            return self::filterChatModels($mapped);
        } catch (LlmClientException $e) {
            // Anthropic older keys or some custom proxies may not expose GET /models
            if ($ep['adapter'] === 'anthropic' && $e->httpStatus === 404) {
                return self::filterChatModels([
                    ['id' => 'claude-sonnet-4-6', 'name' => 'Claude Sonnet 4.6', 'vision' => true],
                    ['id' => 'claude-haiku-4-5-20251001', 'name' => 'Claude Haiku 4.5', 'vision' => true],
                    ['id' => 'claude-opus-4-6', 'name' => 'Claude Opus 4.6', 'vision' => true],
                ]);
            }
            throw $e;
        }
    }

    /**
     * Live health & capability probe for AI Settings ("Test Connection").
     */
    public static function testConnection(array $config): array
    {
        $start = microtime(true);
        $ep = self::resolveProviderEndpoint($config);
        $models = self::listModels($config);
        $latencyMs = (int)round((microtime(true) - $start) * 1000);
        $explicitModel = trim((string)($config['model'] ?? ''));

        $resolvedModel = '';
        try {
            $resolvedModel = self::resolveModelId($config, 'architect', $models);
        } catch (LlmClientException $e) {
            if (count($models) === 0) {
                throw $e;
            }
            $resolvedModel = self::pickAutoModel($ep['provider'], $models);
        }

        $modelCount = count($models);
        $modelFound = true;
        $modelWarning = null;
        if ($explicitModel !== '' && $modelCount > 0) {
            $normExplicit = self::normalizeModelId($explicitModel);
            $found = false;
            foreach ($models as $m) {
                if (self::normalizeModelId((string)($m['id'] ?? '')) === $normExplicit) {
                    $found = true;
                    break;
                }
            }
            if (!$found) {
                $modelFound = false;
                $modelWarning = "Model '{$explicitModel}' was not found in the {$ep['label']} model list ({$modelCount} available). Reset to Automatic or pick a listed model.";
            }
        }

        $visionReady = false;
        $normResolved = self::normalizeModelId($resolvedModel);
        foreach ($models as $m) {
            if (self::normalizeModelId((string)($m['id'] ?? '')) === $normResolved && !empty($m['vision'])) {
                $visionReady = true;
                break;
            }
        }
        if (!$visionReady && $ep['adapter'] !== 'home_assistant') {
            $visionReady = self::inferVisionSupport(strtolower($resolvedModel));
        }

        return [
            'ok' => true,
            'provider' => $ep['provider'],
            'resolvedModel' => $resolvedModel,
            'modelFound' => $modelFound,
            'modelWarning' => $modelWarning,
            'latencyMs' => $latencyMs,
            'modelCount' => $modelCount,
            'visionReady' => $visionReady,
            'structuredOutputTier' => $ep['adapter'] === 'home_assistant' ? 2 : 1,
            'checkedAt' => gmdate('c'),
        ];
    }

    /**
     * Stream a chat/authoring completion to the client as normalized SSE events:
     *   event: delta | json | tool_call | usage | error | done
     */
    public static function streamCompletion(
        array $config,
        array $request,
        callable $emitSse,
        ?ToolSearch $toolSearch = null
    ): void {
        $ep = self::resolveProviderEndpoint($config);
        $role = (($request['role'] ?? 'architect') === 'editor') ? 'editor' : 'architect';
        $model = self::resolveModelId($config, $role);
        $messages = is_array($request['messages'] ?? null) ? $request['messages'] : [];
        $responseSchema = is_array($request['responseSchema'] ?? null) ? $request['responseSchema'] : null;
        $sessionId = is_string($request['sessionId'] ?? null) ? $request['sessionId'] : null;

        if ($ep['adapter'] === 'home_assistant') {
            self::runHomeAssistantAiTask($model, $messages, $responseSchema, $emitSse);
            return;
        }

        if ($ep['adapter'] === 'anthropic') {
            self::runAnthropicStream($ep, $model, $messages, $responseSchema, $emitSse, $sessionId);
            return;
        }

        self::runOpenAiCompatStream($ep, $model, $messages, $responseSchema, $emitSse, $toolSearch, $sessionId);
    }

    private static function runHomeAssistantAiTask(
        string $entityId,
        array $messages,
        ?array $responseSchema,
        callable $emitSse
    ): void {
        // Combine system + user messages into instructions for ai_task.generate_data
        $parts = [];
        foreach ($messages as $msg) {
            $r = strtoupper((string)($msg['role'] ?? 'user'));
            $content = $msg['content'] ?? '';
            if (is_array($content)) {
                foreach ($content as $part) {
                    if (is_array($part) && ($part['type'] ?? '') === 'image_url') {
                        throw new LlmClientException(
                            'VISION_UNSUPPORTED',
                            'Home Assistant AI Task does not accept floor-plan images via this bridge. Switch to a vision-capable BYOK provider or describe your home in text.',
                            400
                        );
                    }
                    if (is_array($part) && isset($part['text'])) {
                        $parts[] = "[{$r}] " . (string)$part['text'];
                    }
                }
            } else {
                $parts[] = "[{$r}] " . (string)$content;
            }
        }
        $instructions = implode("\n\n", $parts);
        if ($responseSchema !== null) {
            $instructions .= "\n\nRespond ONLY with valid raw JSON matching the requested schema. Do not wrap in markdown code fences.";
        }

        try {
            $res = ha_ws_call_ai_task($entityId, $instructions, null, 120);
        } catch (LovelaceWsTransientError $e) {
            $isTimeout = str_contains($e->getMessage(), 'timeout');
            throw new LlmClientException(
                $isTimeout ? 'TIMEOUT' : 'NETWORK_UNREACHABLE',
                'Home Assistant AI Task request failed: ' . $e->getMessage(),
                $isTimeout ? 504 : 502
            );
        } catch (LovelaceWsError $e) {
            throw new LlmClientException('MODEL_NOT_FOUND', $e->getMessage(), 502);
        }

        $data = $res['response']['data'] ?? $res['data'] ?? $res['response'] ?? $res;
        $text = is_string($data) ? $data : json_encode($data, JSON_UNESCAPED_SLASHES);

        $emitSse('delta', ['text' => $text]);
        $decoded = is_array($data) ? $data : json_decode(self::stripJsonFences($text), true);
        if (is_array($decoded)) {
            $emitSse('json', ['data' => $decoded]);
        }
        $emitSse('done', ['model' => $entityId, 'provider' => 'home_assistant']);
    }

    private static function runOpenAiCompatStream(
        array $ep,
        string $model,
        array $messages,
        ?array $responseSchema,
        callable $emitSse,
        ?ToolSearch $toolSearch,
        ?string $sessionId = null
    ): void {
        $url = $ep['baseUrl'] . '/chat/completions';
        self::validateUrl($url);
        $headers = self::buildHeaders($ep, $sessionId);

        // Optional server-side tool-grounding loop for large homes (>250 HA entities)
        $workingMessages = $messages;
        if ($toolSearch !== null) {
            $tools = ToolSearch::getToolDefinitions();
            for ($turn = 0; $turn < 4; $turn++) {
                if (connection_aborted()) {
                    return;
                }
                $toolPayload = [
                    'model' => $model,
                    'messages' => $workingMessages,
                    'tools' => $tools,
                    'tool_choice' => 'auto',
                    'stream' => false,
                ];
                try {
                    $toolRes = self::httpJson('POST', $url, $headers, $toolPayload, 90);
                } catch (LlmClientException $e) {
                    // If model/provider doesn't support tools, break cleanly to direct generation
                    // but never swallow hard model/quota/rate-limit errors
                    if (
                        ($e->httpStatus === 400 || $e->httpStatus === 422)
                        && !in_array($e->errorCode, ['MODEL_NOT_FOUND', 'QUOTA_EXCEEDED', 'RATE_LIMITED', 'VISION_UNSUPPORTED'], true)
                    ) {
                        break;
                    }
                    throw $e;
                }
                $choiceMsg = $toolRes['body']['choices'][0]['message'] ?? null;
                $toolCalls = is_array($choiceMsg['tool_calls'] ?? null) ? $choiceMsg['tool_calls'] : [];
                if (count($toolCalls) === 0) {
                    // Model answered directly without needing more tool calls
                    $directText = (string)($choiceMsg['content'] ?? '');
                    if ($directText !== '') {
                        $emitSse('delta', ['text' => $directText]);
                        $parsed = json_decode(self::stripJsonFences($directText), true);
                        if (is_array($parsed)) {
                            $emitSse('json', ['data' => $parsed]);
                        }
                        if (!empty($toolRes['body']['usage'])) {
                            $emitSse('usage', $toolRes['body']['usage']);
                        }
                        $emitSse('done', ['model' => $model, 'provider' => $ep['provider']]);
                        return;
                    }
                    break;
                }

                $workingMessages[] = $choiceMsg;
                foreach ($toolCalls as $tc) {
                    $fnName = (string)($tc['function']['name'] ?? '');
                    $fnArgs = json_decode((string)($tc['function']['arguments'] ?? '{}'), true);
                    if (!is_array($fnArgs)) {
                        $fnArgs = [];
                    }
                    $emitSse('tool_call', ['name' => $fnName, 'arguments' => $fnArgs]);
                    $result = $toolSearch->execute($fnName, $fnArgs);
                    $workingMessages[] = [
                        'role' => 'tool',
                        'tool_call_id' => (string)($tc['id'] ?? ('call_' . $turn)),
                        'content' => json_encode($result, JSON_UNESCAPED_SLASHES),
                    ];
                }
            }
        }

        // Tier 1 (json_schema) -> Tier 2 (json_object) -> Tier 3 (plain prompt) auto-downgrade
        // Gemini rejects unconstrained `{ type: "object" }` nodes in response_schema with HTTP 400;
        // bypass Tier 1 straight to Tier 2 when detected to avoid a wasted round-trip.
        if ($responseSchema === null) {
            $tiers = [3];
        } elseif ($ep['provider'] === 'gemini' && self::schemaHasUnconstrainedObject($responseSchema)) {
            $tiers = [2, 3];
        } else {
            $tiers = [1, 2, 3];
        }
        $lastErr = null;

        foreach ($tiers as $tier) {
            $payload = [
                'model' => $model,
                'messages' => $workingMessages,
                'stream' => true,
            ];
            if ($tier === 1 && $responseSchema !== null) {
                $payload['response_format'] = [
                    'type' => 'json_schema',
                    'json_schema' => [
                        'name' => 'home_authoring_response',
                        'strict' => false,
                        'schema' => $responseSchema,
                    ],
                ];
            } elseif ($tier === 2) {
                $payload['response_format'] = ['type' => 'json_object'];
            }

            try {
                $accText = '';
                $usage = null;
                $streamError = null;
                self::streamCurlSse(
                    $url,
                    $headers,
                    $payload,
                    function (string $dataLine) use ($emitSse, &$accText, &$usage, &$streamError) {
                        if ($dataLine === '[DONE]') {
                            return true;
                        }
                        $chunk = json_decode($dataLine, true);
                        if (!is_array($chunk)) {
                            return true;
                        }
                        if (!empty($chunk['error'])) {
                            $errCode = is_array($chunk['error']) ? (int)($chunk['error']['code'] ?? 502) : 502;
                            $httpStatus = ($errCode >= 400 && $errCode < 600) ? $errCode : 502;
                            $streamError = self::mapHttpError($httpStatus, $dataLine, []);
                            return false;
                        }
                        $delta = $chunk['choices'][0]['delta']['content'] ?? null;
                        if (is_string($delta) && $delta !== '') {
                            $accText .= $delta;
                            $emitSse('delta', ['text' => $delta]);
                        }
                        if (!empty($chunk['usage']) && is_array($chunk['usage'])) {
                            $usage = $chunk['usage'];
                        }
                        return true;
                    },
                    function (string $rawBody) use ($emitSse, &$accText, &$usage, &$streamError): void {
                        // Buffered non-SSE JSON fallback
                        $decoded = json_decode($rawBody, true);
                        if (is_array($decoded)) {
                            if (!empty($decoded['error'])) {
                                $errCode = is_array($decoded['error']) ? (int)($decoded['error']['code'] ?? 502) : 502;
                                $httpStatus = ($errCode >= 400 && $errCode < 600) ? $errCode : 502;
                                $streamError = self::mapHttpError($httpStatus, $rawBody, []);
                                return;
                            }
                            $text = (string)($decoded['choices'][0]['message']['content'] ?? '');
                            if ($text !== '') {
                                $accText = $text;
                                $emitSse('delta', ['text' => $text]);
                            }
                            if (!empty($decoded['usage']) && is_array($decoded['usage'])) {
                                $usage = $decoded['usage'];
                            }
                        }
                    }
                );

                if ($streamError !== null) {
                    throw $streamError;
                }

                if ($accText !== '') {
                    $parsed = json_decode(self::stripJsonFences($accText), true);
                    if (is_array($parsed)) {
                        $emitSse('json', ['data' => $parsed]);
                    }
                }
                if ($usage !== null) {
                    $emitSse('usage', $usage);
                }
                $emitSse('done', ['model' => $model, 'provider' => $ep['provider'], 'tier' => $tier]);
                return;
            } catch (LlmClientException $e) {
                $lastErr = $e;
                // Downgrade structured output tier only on 400/422 schema/format rejections
                $lowerMsg = strtolower($e->detail);
                $isFormatReject = ($e->httpStatus === 400 || $e->httpStatus === 422)
                    && !in_array($e->errorCode, ['AUTH_INVALID', 'MODEL_NOT_FOUND', 'QUOTA_EXCEEDED', 'RATE_LIMITED', 'VISION_UNSUPPORTED'], true)
                    && (($tier === 1 && $ep['provider'] === 'gemini')
                        || str_contains($lowerMsg, 'response_format')
                        || str_contains($lowerMsg, 'json_schema')
                        || str_contains($lowerMsg, 'json_object')
                        || str_contains($lowerMsg, 'structured')
                        || str_contains($lowerMsg, 'response_schema')
                        || str_contains($lowerMsg, 'generation_config')
                        || str_contains($lowerMsg, 'invalid json payload')
                        || str_contains($lowerMsg, 'schema')
                        || str_contains($lowerMsg, 'properties: should be non-empty')
                        || str_contains($lowerMsg, 'invalid_argument')
                        || str_contains($lowerMsg, 'additionalproperties')
                        || str_contains($lowerMsg, 'nullable'));
                if ($tier < 3 && $isFormatReject) {
                    continue;
                }
                throw $e;
            }
        }

        if ($lastErr !== null) {
            throw $lastErr;
        }
    }

    private static function runAnthropicStream(
        array $ep,
        string $model,
        array $messages,
        ?array $responseSchema,
        callable $emitSse,
        ?string $sessionId = null
    ): void {
        $url = $ep['baseUrl'] . '/messages';
        self::validateUrl($url);
        $headers = self::buildHeaders($ep, $sessionId);

        // Convert and normalize OpenAI-style messages into Anthropic system + strictly alternating messages
        $normalized = self::normalizeAnthropicMessages($messages);
        $basePayload = [
            'model' => $model,
            'max_tokens' => 8192,
            'messages' => $normalized['messages'],
            'stream' => true,
        ];
        if ($normalized['system'] !== '') {
            $basePayload['system'] = $normalized['system'];
        }

        // Try GA output_config.format (normalized json_schema) when schema has no unconstrained objects,
        // otherwise skip straight to forced_tool to avoid a wasted HTTP 400 round-trip.
        $normalizedSchema = $responseSchema !== null ? self::normalizeSchemaForAnthropic($responseSchema) : null;
        if ($responseSchema === null) {
            $modes = ['plain'];
        } elseif ($normalizedSchema !== null) {
            $modes = ['output_config', 'forced_tool', 'plain'];
        } else {
            $modes = ['forced_tool', 'plain'];
        }

        foreach ($modes as $mode) {
            $payload = $basePayload;
            if ($mode === 'output_config' && $normalizedSchema !== null) {
                $payload['output_config'] = [
                    'format' => [
                        'type' => 'json_schema',
                        'schema' => $normalizedSchema,
                    ],
                ];
            } elseif ($mode === 'forced_tool' && $responseSchema !== null) {
                $payload['tools'] = [[
                    'name' => 'emit_home_authoring',
                    'description' => 'Return the structured HomeSpec or HomePatch JSON output.',
                    'input_schema' => $responseSchema,
                ]];
                $payload['tool_choice'] = ['type' => 'tool', 'name' => 'emit_home_authoring'];
            }

            try {
                $accText = '';
                $accToolJson = '';
                $usage = [];
                $streamError = null;
                self::streamCurlSse(
                    $url,
                    $headers,
                    $payload,
                    function (string $dataLine) use ($emitSse, &$accText, &$accToolJson, &$usage, &$streamError) {
                        $evt = json_decode($dataLine, true);
                        if (!is_array($evt)) {
                            return true;
                        }
                        $type = (string)($evt['type'] ?? '');
                        if ($type === 'error') {
                            $errType = strtolower((string)($evt['error']['type'] ?? ''));
                            $httpStatus = $errType === 'overloaded_error' ? 529 : ($errType === 'rate_limit_error' ? 429 : 502);
                            $streamError = self::mapHttpError($httpStatus, $dataLine, []);
                            return false;
                        }
                        if ($type === 'message_start' && !empty($evt['message']['usage']) && is_array($evt['message']['usage'])) {
                            $usage = array_merge($usage, $evt['message']['usage']);
                        } elseif ($type === 'content_block_delta') {
                            $delta = $evt['delta'] ?? [];
                            if (($delta['type'] ?? '') === 'text_delta' && isset($delta['text'])) {
                                $accText .= (string)$delta['text'];
                                $emitSse('delta', ['text' => (string)$delta['text']]);
                            } elseif (($delta['type'] ?? '') === 'input_json_delta' && isset($delta['partial_json'])) {
                                $accToolJson .= (string)$delta['partial_json'];
                                $emitSse('delta', ['text' => (string)$delta['partial_json']]);
                            }
                        } elseif ($type === 'message_delta' && !empty($evt['usage']) && is_array($evt['usage'])) {
                            $usage = array_merge($usage, $evt['usage']);
                        }
                        return true;
                    },
                    function (string $rawBody) use ($emitSse, &$accText, &$accToolJson, &$usage, &$streamError): void {
                        $decoded = json_decode($rawBody, true);
                        if (!is_array($decoded)) {
                            return;
                        }
                        if (($decoded['type'] ?? '') === 'error' || !empty($decoded['error'])) {
                            $errType = strtolower((string)($decoded['error']['type'] ?? ''));
                            $httpStatus = $errType === 'overloaded_error' ? 529 : 502;
                            $streamError = self::mapHttpError($httpStatus, $rawBody, []);
                            return;
                        }
                        if (!empty($decoded['usage']) && is_array($decoded['usage'])) {
                            $usage = array_merge($usage, $decoded['usage']);
                        }
                        if (!is_array($decoded['content'] ?? null)) {
                            return;
                        }
                        foreach ($decoded['content'] as $blk) {
                            if (($blk['type'] ?? '') === 'text' && isset($blk['text'])) {
                                $accText .= (string)$blk['text'];
                                $emitSse('delta', ['text' => (string)$blk['text']]);
                            } elseif (($blk['type'] ?? '') === 'tool_use' && isset($blk['input'])) {
                                $json = json_encode($blk['input'], JSON_UNESCAPED_SLASHES);
                                $accToolJson .= $json;
                                $emitSse('delta', ['text' => $json]);
                            }
                        }
                    }
                );

                if ($streamError !== null) {
                    throw $streamError;
                }

                $jsonCandidate = $accToolJson !== '' ? $accToolJson : $accText;
                if ($jsonCandidate !== '') {
                    $parsed = json_decode(self::stripJsonFences($jsonCandidate), true);
                    if (is_array($parsed)) {
                        $emitSse('json', ['data' => $parsed]);
                    }
                }
                if (count($usage) > 0) {
                    if (isset($usage['input_tokens'], $usage['output_tokens']) && !isset($usage['total_tokens'])) {
                        $usage['total_tokens'] = (int)$usage['input_tokens'] + (int)$usage['output_tokens'];
                    }
                    $emitSse('usage', $usage);
                }
                $emitSse('done', ['model' => $model, 'provider' => 'anthropic', 'mode' => $mode]);
                return;
            } catch (LlmClientException $e) {
                if (
                    $mode !== 'plain'
                    && !in_array($e->errorCode, ['AUTH_INVALID', 'VISION_UNSUPPORTED', 'MODEL_NOT_FOUND', 'QUOTA_EXCEEDED', 'RATE_LIMITED'], true)
                    && ($e->httpStatus === 400 || $e->httpStatus === 422)
                ) {
                    continue;
                }
                throw $e;
            }
        }
    }

    private static function resolveSessionId(?string $sessionId = null): string
    {
        if (is_string($sessionId)) {
            $cleaned = trim((string)preg_replace('/[\r\n\t\x00-\x1f\x7f]+/', '', $sessionId));
            if ($cleaned !== '') {
                return substr($cleaned, 0, 128);
            }
        }
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
        return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($bytes), 4));
    }

    public static function buildHeaders(array $ep, ?string $sessionId = null): array
    {
        $headers = [
            'Content-Type: application/json',
            'User-Agent: ' . self::USER_AGENT,
        ];
        if ($ep['adapter'] === 'anthropic') {
            $headers[] = 'x-api-key: ' . $ep['apiKey'];
            $headers[] = 'anthropic-version: 2023-06-01';
        } else {
            if ($ep['apiKey'] !== '') {
                $headers[] = 'Authorization: Bearer ' . $ep['apiKey'];
            }
            if ($ep['provider'] === 'openrouter') {
                $headers[] = 'HTTP-Referer: https://github.com/HVitureira/ha-sweethome3d';
                $headers[] = 'X-Title: HASweetHome3D AI Authoring Assistant';
            }
        }
        if ($ep['provider'] === 'opencode' || $ep['provider'] === 'opencode_go') {
            $headers[] = 'x-opencode-session: ' . self::resolveSessionId($sessionId);
        }
        return $headers;
    }

    private static function httpJson(
        string $method,
        string $url,
        array $headers,
        ?array $body,
        int $timeoutSec
    ): array {
        $ch = curl_init($url);
        $respHeaders = [];
        $opts = [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => $timeoutSec,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_HEADERFUNCTION => function ($ch, $line) use (&$respHeaders) {
                $len = strlen($line);
                $parts = explode(':', $line, 2);
                if (count($parts) === 2) {
                    $respHeaders[strtolower(trim($parts[0]))] = trim($parts[1]);
                }
                return $len;
            },
        ];
        if ($body !== null) {
            $opts[CURLOPT_POSTFIELDS] = json_encode($body, JSON_UNESCAPED_SLASHES);
        }
        curl_setopt_array($ch, $opts);
        $raw = curl_exec($ch);
        $httpCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $curlErrno = curl_errno($ch);
        $curlErr = curl_error($ch);
        curl_close($ch);

        if ($curlErrno !== 0) {
            throw self::mapCurlError($curlErrno, $curlErr);
        }
        if ($httpCode < 200 || $httpCode >= 300) {
            throw self::mapHttpError($httpCode, (string)$raw, $respHeaders);
        }
        $decoded = json_decode((string)$raw, true);
        return ['status' => $httpCode, 'headers' => $respHeaders, 'body' => is_array($decoded) ? $decoded : []];
    }

    private static function streamCurlSse(
        string $url,
        array $headers,
        array $body,
        callable $onDataLine,
        callable $onNonSseBody
    ): void {
        $ch = curl_init($url);
        $respHeaders = [];
        $httpStatus = 0;
        $isSse = false;
        $lineBuf = '';
        $nonSseBuf = '';
        $lastFlushAt = time();
        $abortedByCallback = false;

        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_HTTPHEADER => array_merge($headers, ['Accept: text/event-stream, application/json']),
            CURLOPT_POSTFIELDS => json_encode($body, JSON_UNESCAPED_SLASHES),
            CURLOPT_RETURNTRANSFER => false,
            CURLOPT_TIMEOUT => 170,
            CURLOPT_CONNECTTIMEOUT => 15,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_NOPROGRESS => false,
            CURLOPT_PROGRESSFUNCTION => function () use (&$lastFlushAt): int {
                if (connection_aborted()) {
                    return 1; // abort upstream cURL immediately
                }
                $now = time();
                if ($now - $lastFlushAt >= 15) {
                    echo ": keepalive\n\n";
                    if (ob_get_level() > 0) {
                        @ob_flush();
                    }
                    @flush();
                    $lastFlushAt = $now;
                }
                return 0;
            },
            CURLOPT_HEADERFUNCTION => function ($ch, $line) use (&$respHeaders, &$httpStatus, &$isSse) {
                $len = strlen($line);
                if (preg_match('#^HTTP/\S+\s+(\d{3})#', $line, $m)) {
                    $httpStatus = (int)$m[1];
                } else {
                    $parts = explode(':', $line, 2);
                    if (count($parts) === 2) {
                        $k = strtolower(trim($parts[0]));
                        $v = trim($parts[1]);
                        $respHeaders[$k] = $v;
                        if ($k === 'content-type' && str_contains(strtolower($v), 'text/event-stream')) {
                            $isSse = true;
                        }
                    }
                }
                return $len;
            },
            CURLOPT_WRITEFUNCTION => function ($ch, $chunk) use (&$httpStatus, &$isSse, &$lineBuf, &$nonSseBuf, &$lastFlushAt, &$abortedByCallback, $onDataLine): int {
                if (connection_aborted()) {
                    return 0; // triggers CURLE_WRITE_ERROR and closes upstream socket
                }
                $lastFlushAt = time();
                if ($httpStatus >= 400) {
                    $nonSseBuf .= $chunk;
                    return strlen($chunk);
                }
                if (!$isSse) {
                    $leading = ltrim($nonSseBuf . $chunk);
                    $looksLikeSse = $nonSseBuf === ''
                        && (str_starts_with($leading, 'data:') || str_starts_with($leading, 'event:'));
                    if (!$looksLikeSse) {
                        $nonSseBuf .= $chunk;
                        return strlen($chunk);
                    }
                    $isSse = true;
                }
                $lineBuf .= $chunk;
                while (($pos = strpos($lineBuf, "\n")) !== false) {
                    $line = trim(substr($lineBuf, 0, $pos));
                    $lineBuf = substr($lineBuf, $pos + 1);
                    if ($line === '' || str_starts_with($line, ':')) {
                        continue;
                    }
                    if (str_starts_with($line, 'data:')) {
                        $data = ltrim(substr($line, 5));
                        if ($onDataLine($data) === false) {
                            $abortedByCallback = true;
                            return 0;
                        }
                    }
                }
                return strlen($chunk);
            },
        ]);

        curl_exec($ch);
        $curlErrno = curl_errno($ch);
        $curlErr = curl_error($ch);
        $finalCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);

        if (connection_aborted() || $abortedByCallback) {
            return;
        }
        if ($curlErrno !== 0) {
            throw self::mapCurlError($curlErrno, $curlErr);
        }
        $code = $finalCode ?: $httpStatus;
        if ($code < 200 || $code >= 300) {
            throw self::mapHttpError($code, $nonSseBuf, $respHeaders);
        }
        if (!$isSse && $nonSseBuf !== '') {
            $onNonSseBody($nonSseBuf);
        } elseif ($isSse && trim($lineBuf) !== '' && str_starts_with(trim($lineBuf), 'data:')) {
            $onDataLine(ltrim(substr(trim($lineBuf), 5)));
        }
    }

    private static function mapCurlError(int $errno, string $err): LlmClientException
    {
        if ($errno === CURLE_OPERATION_TIMEDOUT) {
            return new LlmClientException('TIMEOUT', 'The AI provider took too long to respond.', 504, null, $err);
        }
        if ($errno === CURLE_PARTIAL_FILE || $errno === CURLE_RECV_ERROR) {
            return new LlmClientException('STREAM_INTERRUPTED', 'Connection was interrupted while receiving the AI response.', 502, null, $err);
        }
        return new LlmClientException('NETWORK_UNREACHABLE', "Could not reach AI provider: {$err}", 502, null, $err);
    }

    public static function mapHttpError(int $status, string $rawBody, array $headers): LlmClientException
    {
        $detail = '';
        $errType = '';
        $errCode = '';
        $decoded = json_decode($rawBody, true);
        // Unwrap Gemini array-wrapped error payloads: [{"error": {...}}]
        if (is_array($decoded) && array_is_list($decoded) && isset($decoded[0]) && is_array($decoded[0])) {
            $decoded = $decoded[0];
        }
        if (is_array($decoded)) {
            $err = $decoded['error'] ?? null;
            if (is_array($err)) {
                if (!empty($err['message'])) {
                    $detail = trim((string)$err['message']);
                }
                if (!empty($err['type'])) {
                    $errType = trim((string)$err['type']);
                }
                if (!empty($err['status']) && is_string($err['status'])) {
                    $errType = trim($errType . ' ' . $err['status']);
                }
                if (!empty($err['code'])) {
                    $errCode = trim((string)$err['code']);
                }
                if (is_array($err['details'] ?? null)) {
                    foreach ($err['details'] as $detItem) {
                        if (is_array($detItem) && !empty($detItem['reason'])) {
                            $errCode = trim($errCode . ' ' . (string)$detItem['reason']);
                        }
                    }
                }
            } elseif (is_string($err)) {
                $detail = trim($err);
            }
            if ($detail === '' && !empty($decoded['message']) && is_string($decoded['message'])) {
                $detail = trim($decoded['message']);
            }
            if ($detail === '' && !empty($decoded['detail']) && is_string($decoded['detail'])) {
                $detail = trim($decoded['detail']);
            }
            if ($errType === '' && !empty($decoded['type']) && is_string($decoded['type'])) {
                $errType = trim($decoded['type']);
            }
            if ($errCode === '' && !empty($decoded['code']) && (is_string($decoded['code']) || is_int($decoded['code']))) {
                $errCode = trim((string)$decoded['code']);
            }
        }
        if ($detail === '') {
            $detail = trim($rawBody) !== '' ? trim($rawBody) : "HTTP {$status}";
        }
        if (function_exists('mb_strlen') && function_exists('mb_substr')) {
            if (mb_strlen($detail, 'UTF-8') > 600) {
                $detail = mb_substr($detail, 0, 597, 'UTF-8') . '...';
            }
        } elseif (strlen($detail) > 600) {
            $detail = substr($detail, 0, 597) . '...';
        }
        $lower = strtolower(trim($detail . ' ' . $errType . ' ' . $errCode));

        $retryAfter = null;
        if (!empty($headers['retry-after']) && is_numeric($headers['retry-after'])) {
            $retryAfter = max(1, min(300, (int)$headers['retry-after']));
        }

        if (
            $status === 401
            || $status === 403
            || str_contains($lower, 'api_key_invalid')
            || str_contains($lower, 'api key not valid')
            || str_contains($lower, 'invalid api key')
        ) {
            return new LlmClientException('AUTH_INVALID', 'API key was rejected by the provider.', $status ?: 401, null, $detail);
        }
        if (str_contains($lower, 'freeusagelimiterror')) {
            return new LlmClientException('RATE_LIMITED', 'Provider rate limit or free usage limit reached. Please wait before retrying.', $status ?: 429, $retryAfter ?? 15, $detail);
        }
        if (
            $status === 402
            || str_contains($lower, 'balance is empty')
            || str_contains($lower, 'insufficient_quota')
            || str_contains($lower, 'credit balance')
            || str_contains($lower, 'billing')
            || ($status !== 429 && str_contains($lower, 'quota'))
        ) {
            return new LlmClientException('QUOTA_EXCEEDED', 'Provider account quota or credits exhausted.', $status ?: 402, null, $detail);
        }
        if ($status === 429 || $status === 529 || str_contains($lower, 'overloaded_error') || str_contains($lower, 'overloaded')) {
            return new LlmClientException('RATE_LIMITED', 'Provider rate limit or temporary overload reached. Please wait before retrying.', $status ?: 429, $retryAfter ?? 15, $detail);
        }
        if (
            $status === 404
            || (
                ($status === 400 || $status === 404 || $status === 422)
                && (
                    str_contains($lower, 'model is unavailable')
                    || str_contains($lower, 'modeldeprecated')
                    || str_contains($lower, 'model_not_found')
                    || str_contains($lower, 'model not found')
                    || str_contains($lower, 'does not exist')
                )
            )
        ) {
            return new LlmClientException('MODEL_NOT_FOUND', 'The selected model was not found or is unavailable on the provider.', $status ?: 404, null, $detail);
        }
        if (str_contains($lower, 'vision') || str_contains($lower, 'image_url') || str_contains($lower, 'does not support image') || str_contains($lower, 'multimodal')) {
            return new LlmClientException('VISION_UNSUPPORTED', 'The active model does not support image analysis.', 400, null, $detail);
        }
        if ($status === 504 || $status === 408) {
            return new LlmClientException('TIMEOUT', 'The AI provider timed out.', $status, null, $detail);
        }
        if ($status === 400 || $status === 422) {
            return new LlmClientException('PROVIDER_REJECTED', "AI Provider Rejected Request (HTTP {$status}).", $status, $retryAfter, $detail);
        }
        return new LlmClientException('NETWORK_UNREACHABLE', "Provider returned HTTP {$status}.", $status, $retryAfter, $detail);
    }

    public static function stripJsonFences(string $text): string
    {
        $trimmed = trim($text);
        if (preg_match('/^```(?:json)?\s*\n(.*?)\n```$/s', $trimmed, $m)) {
            return trim($m[1]);
        }
        return $trimmed;
    }
}
