<?php
declare(strict_types=1);

/**
 * Zero-dependency PHP 8.2 runtime security & behavioral test suite for HASweetHome3D.
 * Runs in CI (`php tests/php/run.php`) without Composer or external frameworks.
 */

$repoRoot = dirname(__DIR__, 2);
$libDir = $repoRoot . '/sweethome3d/www/lib';

require_once $libDir . '/PathGuard.php';
require_once $libDir . '/LlmConfigStore.php';
require_once $libDir . '/LlmClient.php';
require_once $libDir . '/ToolSearch.php';
require_once $libDir . '/LovelaceWs.php';

$passed = 0;
$failed = 0;

function assertTrue(bool $cond, string $msg): void
{
    if (!$cond) {
        throw new RuntimeException("Assertion failed: {$msg}");
    }
}

function assertSame($expected, $actual, string $msg): void
{
    if ($expected !== $actual) {
        $e = var_export($expected, true);
        $a = var_export($actual, true);
        throw new RuntimeException("Assertion failed ({$msg}): expected {$e}, got {$a}");
    }
}

function assertThrows(string $exceptionClass, callable $fn, string $msg): void
{
    try {
        $fn();
    } catch (Throwable $e) {
        if ($e instanceof $exceptionClass) {
            return;
        }
        throw new RuntimeException(
            "Assertion failed ({$msg}): expected {$exceptionClass}, got " . get_class($e) . ': ' . $e->getMessage()
        );
    }
    throw new RuntimeException("Assertion failed ({$msg}): expected {$exceptionClass} to be thrown");
}

function test(string $name, callable $fn): void
{
    global $passed, $failed;
    try {
        $fn();
        $passed++;
        echo "  PASS  {$name}\n";
    } catch (Throwable $e) {
        $failed++;
        echo "  FAIL  {$name}\n        {$e->getMessage()}\n";
    }
}

function removeDirRecursive(string $dir): void
{
    if (!is_dir($dir)) {
        return;
    }
    $it = new RecursiveIteratorIterator(
        new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS),
        RecursiveIteratorIterator::CHILD_FIRST
    );
    foreach ($it as $item) {
        if ($item->isDir()) {
            @rmdir($item->getPathname());
        } else {
            @unlink($item->getPathname());
        }
    }
    @rmdir($dir);
}

echo "==> Running HASweetHome3D PHP 8.2 Runtime Tests\n";

$tmpRoot = sys_get_temp_dir() . '/hasweethome3d-php-test-' . bin2hex(random_bytes(4));
mkdir($tmpRoot, 0700, true);
$tmpDataDir = $tmpRoot . '/homes';
mkdir($tmpDataDir, 0755, true);
putenv("SH3D_DATA_DIR={$tmpDataDir}");

try {
    // -------------------------------------------------------------------------
    // 1. PathGuard tests
    // -------------------------------------------------------------------------
    test('PathGuard allows valid public home files inside SH3D_DATA_DIR', function () use ($tmpDataDir) {
        $resolved = path_guard_resolve_public('my_house.sh3x');
        assertTrue(str_starts_with($resolved, realpath($tmpDataDir) . DIRECTORY_SEPARATOR), 'must stay inside data dir');
        assertTrue(str_ends_with($resolved, 'my_house.sh3x'), 'must keep filename');

        $nested = path_guard_resolve_public('exports/my_house_devices.json');
        assertTrue(str_contains($nested, 'exports' . DIRECTORY_SEPARATOR . 'my_house_devices.json'), 'nested relative path allowed');
    });

    test('PathGuard blocks traversal, dotfiles, null bytes, and absolute paths', function () {
        $badPaths = [
            '',
            '../etc/passwd',
            'foo/../../etc/passwd',
            '/etc/passwd',
            '.snapshots/home.sh3x',
            'subdir/.htaccess',
            "home\0.sh3x",
            "bad\nname.sh3x",
        ];
        foreach ($badPaths as $bad) {
            assertThrows(PathGuardException::class, fn() => path_guard_resolve_public($bad), "path '{$bad}'");
        }
    });

    test('PathGuard validates home IDs strictly', function () {
        assertSame('living_room_v2', path_guard_validate_home_id('  living_room_v2  '), 'valid home ID');
        assertThrows(PathGuardException::class, fn() => path_guard_validate_home_id('../escape'), 'traversal home ID');
        assertThrows(PathGuardException::class, fn() => path_guard_validate_home_id('.hidden'), 'dotfile home ID');
        assertThrows(PathGuardException::class, fn() => path_guard_validate_home_id('a/b'), 'slash in home ID');
    });

    // -------------------------------------------------------------------------
    // 2. LlmConfigStore tests (AES-256-GCM, dual-source precedence, masking)
    // -------------------------------------------------------------------------
    test('LlmConfigStore encrypts/decrypts secrets via AES-256-GCM and masks public output', function () use ($tmpRoot) {
        $llmDir = $tmpRoot . '/llm-store-1';
        $optionsPath = $tmpRoot . '/options-1.json';
        file_put_contents($optionsPath, json_encode([
            'llm_provider' => 'openrouter',
            'llm_api_key' => 'sk-or-addon-baseline-secret-9999',
            'llm_model' => 'anthropic/claude-sonnet-4',
        ]));

        $store = new LlmConfigStore($llmDir, $optionsPath);

        // Baseline from add-on options.json
        $pubBaseline = $store->getPublicConfig();
        assertSame('openrouter', $pubBaseline['provider'], 'baseline provider');
        assertSame('addon-options', $pubBaseline['source'], 'baseline source');
        assertTrue($pubBaseline['hasApiKey'], 'baseline key present');
        assertTrue(!str_contains($pubBaseline['maskedApiKey'], 'baseline-secret'), 'masked key must redact body');

        // In-app override takes precedence and persists encrypted secrets.enc
        $pubOverride = $store->saveInAppConfig([
            'provider' => 'opencode_go',
            'apiKey' => 'oc-go-super-secret-token-1234',
            'model' => 'deepseek-v4.1-flash',
            'anonymizeLabels' => true,
        ]);
        assertSame('opencode_go', $pubOverride['provider'], 'override provider');
        assertSame('in-app', $pubOverride['source'], 'override source');
        assertTrue($pubOverride['anonymizeLabels'], 'anonymizeLabels persisted');

        $rawEnc = (string)file_get_contents($llmDir . '/secrets.enc');
        assertTrue(!str_contains($rawEnc, 'oc-go-super-secret-token-1234'), 'secrets.enc must not contain plaintext key');

        $eff = $store->getEffectiveConfig();
        assertSame('oc-go-super-secret-token-1234', $eff['apiKey'], 'decrypted key matches');

        // OpenCode family key sharing
        assertTrue(LlmConfigStore::sharesApiKeyFamily('opencode', 'opencode_go'), 'opencode family shares key');
        assertTrue(!LlmConfigStore::sharesApiKeyFamily('openai', 'anthropic'), 'unrelated providers do not share key');

        // Clear in-app secret and reset to add-on baseline
        $store->clearInAppSecret();
        assertTrue(!is_file($llmDir . '/secrets.enc'), 'secrets.enc deleted');
        $pubReset = $store->resetToAddon();
        assertSame('openrouter', $pubReset['provider'], 'reset restores add-on provider');
        assertSame('addon-options', $pubReset['source'], 'reset restores add-on source');
    });

    test('LlmConfigStore supports multi-key vault savedKeys, providerModels memory, and provider-scoped revocation', function () use ($tmpRoot) {
        $llmDir = $tmpRoot . '/llm-store-multi';
        $optionsPath = $tmpRoot . '/options-multi.json';
        file_put_contents($optionsPath, json_encode([
            'llm_provider' => 'openrouter',
            'llm_api_key' => 'sk-or-addon-key-0000',
            'llm_model' => 'anthropic/claude-sonnet-4',
        ]));

        $store = new LlmConfigStore($llmDir, $optionsPath);
        $store->saveInAppConfig([
            'provider' => 'openrouter',
            'apiKey' => 'sk-or-inapp-key-1111',
            'model' => 'openai/gpt-4.1-mini',
            'editorModel' => 'google/gemini-2.5-flash',
        ]);
        $store->saveInAppConfig([
            'provider' => 'gemini',
            'apiKey' => 'AIzaSy-gemini-key-2222',
            'model' => 'gemini-2.5-pro',
        ]);
        $pub = $store->saveInAppConfig([
            'provider' => 'anthropic',
            'apiKey' => 'sk-ant-claude-key-3333',
            'model' => 'claude-sonnet-4-5',
        ]);

        // Public config exposes masked savedKeys with zero raw secret leakage
        $encoded = json_encode($pub);
        assertTrue(!str_contains($encoded, 'inapp-key-1111'), 'no raw openrouter key in public config');
        assertTrue(!str_contains($encoded, 'gemini-key-2222'), 'no raw gemini key in public config');
        assertTrue(!str_contains($encoded, 'claude-key-3333'), 'no raw anthropic key in public config');
        assertTrue($pub['savedKeys']['openrouter']['hasApiKey'], 'openrouter savedKey flagged');
        assertTrue($pub['savedKeys']['gemini']['hasApiKey'], 'gemini savedKey flagged');
        assertTrue($pub['savedKeys']['anthropic']['hasApiKey'], 'anthropic savedKey flagged');
        assertTrue(!$pub['savedKeys']['openai']['hasApiKey'], 'openai has no key');

        // Provider model memory recalls openrouter model when switching back omitting model
        $backOr = $store->saveInAppConfig(['provider' => 'openrouter']);
        assertSame('openai/gpt-4.1-mini', $backOr['model'], 'recalled openrouter primary model');
        assertSame('google/gemini-2.5-flash', $backOr['editorModel'], 'recalled openrouter editor model');

        // Scoped revocation deletes ONLY gemini while keeping secrets.enc and openrouter/anthropic intact
        $afterDelGem = $store->clearInAppSecret('gemini');
        assertTrue(is_file($llmDir . '/secrets.enc'), 'secrets.enc kept while other keys remain');
        assertTrue(!$afterDelGem['savedKeys']['gemini']['hasApiKey'], 'gemini key removed');
        assertTrue($afterDelGem['savedKeys']['openrouter']['hasApiKey'], 'openrouter key preserved');
        assertTrue($afterDelGem['savedKeys']['anthropic']['hasApiKey'], 'anthropic key preserved');

        // Removing remaining keys unlinks secrets.enc completely
        $store->clearInAppSecret('openrouter');
        $store->clearInAppSecret('anthropic');
        assertTrue(!is_file($llmDir . '/secrets.enc'), 'secrets.enc unlinked when vault empties');
    });

    // -------------------------------------------------------------------------
    // 3. LlmClient SSRF, header, model-filter & JSON fence tests
    // -------------------------------------------------------------------------
    test('LlmClient SSRF guard blocks Supervisor, metadata, IPv4-mapped IPv6, and non-HTTP schemes', function () {
        $blockedUrls = [
            '',
            'file:///etc/passwd',
            'gopher://127.0.0.1:80/',
            'http://supervisor/core/api/states',
            'http://hassio.local/core',
            'http://metadata.google.internal/computeMetadata/v1/',
            'http://169.254.169.254/latest/meta-data/',
            'http://172.30.32.1/api',
            'http://172.30.33.254/api',
            'http://0.0.0.0:8099/',
            'http://[::]/',
            'http://[fe80::1]/',
            'http://[::ffff:172.30.32.1]/',
            'http://[::ffff:169.254.169.254]/',
            'http://2887655425/',       // decimal IPv4 literal for 172.30.32.1
            'http://0xac1e2001/',       // hex IPv4 literal for 172.30.32.1
        ];
        foreach ($blockedUrls as $u) {
            assertThrows(LlmClientException::class, fn() => LlmClient::validateUrl($u), "SSRF URL '{$u}'");
        }
    });

    test('LlmClient allows valid cloud HTTPS and LAN Ollama endpoints', function () {
        // Use IP literals for deterministic offline CI without DNS dependency
        LlmClient::validateUrl('http://192.168.1.50:11434/v1');
        LlmClient::validateUrl('http://10.0.0.20:11434/v1');
        LlmClient::validateUrl('http://127.0.0.1:11434/v1');
        LlmClient::validateUrl('https://1.1.1.1/v1');
        assertTrue(true, 'allowed endpoints passed');
    });

    test('LlmClient builds honest User-Agent, OpenCode session, and strips markdown JSON fences', function () {
        $headers = LlmClient::buildHeaders([
            'provider' => 'opencode_go',
            'adapter' => 'openai_compat',
            'apiKey' => 'oc-test-key',
        ], 'sess-abc-123');

        assertTrue(in_array('User-Agent: ' . LlmClient::USER_AGENT, $headers, true), 'honest User-Agent header');
        assertTrue(in_array('Authorization: Bearer oc-test-key', $headers, true), 'Bearer auth header');
        assertTrue(in_array('x-opencode-session: sess-abc-123', $headers, true), 'OpenCode session header');

        $anthropicHeaders = LlmClient::buildHeaders([
            'provider' => 'anthropic',
            'adapter' => 'anthropic',
            'apiKey' => 'sk-ant-test',
        ]);
        assertTrue(in_array('x-api-key: sk-ant-test', $anthropicHeaders, true), 'Anthropic x-api-key header');

        $fenced = "```json\n{\"rooms\":[]}\n```";
        assertSame('{"rooms":[]}', LlmClient::stripJsonFences($fenced), 'strips JSON code fences');

        $filtered = LlmClient::filterChatModels([
            ['id' => 'gpt-4o'],
            ['id' => 'whisper-1'],
            ['id' => 'text-embedding-3-large'],
            ['id' => 'tts-1'],
            ['id' => 'dall-e-3'],
            ['id' => 'models/gemini-2.5-flash'],
            ['id' => 'models/imagen-3.0-generate-002'],
            ['id' => 'models/veo-2.0-generate-001'],
            ['id' => 'models/aqa'],
            ['id' => 'models/learnlm-2.0-flash'],
            ['id' => 'models/gemini-2.0-flash-exp-image-generation'],
            ['id' => 'claude-sonnet-4'],
        ]);
        $ids = array_column($filtered, 'id');
        assertSame(['gpt-4o', 'gemini-2.5-flash', 'claude-sonnet-4'], $ids, 'filters non-chat noise models and strips models/ prefix');

        assertSame(
            'claude-sonnet-5-5',
            LlmClient::pickAutoModel('anthropic', [
                ['id' => 'claude-haiku-5-5'],
                ['id' => 'claude-sonnet-5-5'],
                ['id' => 'claude-sonnet-4-6'],
            ]),
            'Anthropic auto-model picks newest listed claude-sonnet-*'
        );
        assertSame(
            'claude-sonnet-4-6',
            LlmClient::pickAutoModel('anthropic', []),
            'Anthropic auto-model falls back to claude-sonnet-4-6 when list is empty'
        );

        // Schema & Anthropic normalization tests
        $strictSchema = [
            'type' => 'object',
            'required' => ['name', 'points'],
            'properties' => [
                'name' => ['type' => 'string'],
                'points' => [
                    'type' => 'array',
                    'items' => ['type' => 'array', 'items' => ['type' => 'number'], 'minItems' => 2, 'maxItems' => 2],
                ],
            ],
        ];
        assertTrue(!LlmClient::schemaHasUnconstrainedObject($strictSchema), 'strict schema has no unconstrained objects');
        $normAnth = LlmClient::normalizeSchemaForAnthropic($strictSchema);
        assertTrue(is_array($normAnth) && ($normAnth['additionalProperties'] ?? null) === false, 'injects additionalProperties: false');
        assertTrue(!isset($normAnth['properties']['points']['items']['maxItems']), 'strips maxItems');
        assertTrue(!isset($normAnth['properties']['points']['items']['minItems']), 'strips minItems > 1');

        $patchSchema = [
            'type' => 'object',
            'properties' => [
                'ops' => ['type' => 'array', 'items' => ['type' => 'object', 'properties' => ['room' => ['type' => 'object']]]],
            ],
        ];
        assertTrue(LlmClient::schemaHasUnconstrainedObject($patchSchema), 'detects unconstrained object node');
        assertSame(null, LlmClient::normalizeSchemaForAnthropic($patchSchema), 'returns null for unconstrained object schema');

        // Anthropic message alternation & empty-block stripping
        $normMsgs = LlmClient::normalizeAnthropicMessages([
            ['role' => 'system', 'content' => 'System prompt'],
            ['role' => 'assistant', 'content' => 'Early assistant'],
            ['role' => 'user', 'content' => 'Hi'],
            ['role' => 'user', 'content' => 'Again'],
            ['role' => 'assistant', 'content' => '   '],
        ]);
        assertSame('System prompt', $normMsgs['system'], 'extracts system prompt');
        assertSame('user', $normMsgs['messages'][0]['role'], 'ensures first turn is user');
        assertSame(3, count($normMsgs['messages']), 'coalesces consecutive user turns and drops empty assistant');

        // Gemini array-wrapped 400 API_KEY_INVALID & Anthropic 529 overloaded_error
        $gemEx = LlmClient::mapHttpError(
            400,
            '[{"error":{"code":400,"message":"API key not valid.","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}]',
            []
        );
        assertSame('AUTH_INVALID', $gemEx->errorCode, 'Gemini 400 API_KEY_INVALID maps to AUTH_INVALID');

        $anthEx = LlmClient::mapHttpError(
            529,
            '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
            []
        );
        assertSame('RATE_LIMITED', $anthEx->errorCode, 'Anthropic 529 overloaded_error maps to RATE_LIMITED');
    });

    // -------------------------------------------------------------------------
    // 4. ToolSearch Okapi BM25 & catalog meter-unit tests
    // -------------------------------------------------------------------------
    test('ToolSearch activates strictly above 250 entities and ranks HA entities with BM25', function () {
        $small = ['entities' => array_fill(0, 250, ['entity_id' => 'light.a'])];
        $large = ['entities' => array_fill(0, 251, ['entity_id' => 'light.a'])];
        assertTrue(!ToolSearch::shouldActivate($small), '250 entities stays inline');
        assertTrue(ToolSearch::shouldActivate($large), '251 entities activates ToolSearch');

        $topology = [
            'floors' => [['floor_id' => 'ground', 'name' => 'Ground Floor']],
            'areas' => [
                ['area_id' => 'living_room', 'name' => 'Living Room', 'floor_id' => 'ground'],
                ['area_id' => 'kitchen', 'name' => 'Kitchen', 'floor_id' => 'ground'],
            ],
            'entities' => [
                ['entity_id' => 'climate.living_room_ac', 'name' => 'Living Room AC', 'domain' => 'climate', 'area_id' => 'living_room', 'area_name' => 'Living Room'],
                ['entity_id' => 'light.kitchen_ceiling', 'name' => 'Kitchen Ceiling', 'domain' => 'light', 'area_id' => 'kitchen', 'area_name' => 'Kitchen'],
                ['entity_id' => 'sensor.living_room_battery', 'name' => 'Battery', 'domain' => 'sensor', 'device_class' => 'battery', 'area_id' => 'living_room'],
                ['entity_id' => 'automation.night_mode', 'name' => 'Night Mode', 'domain' => 'automation', 'area_id' => 'living_room'],
            ],
        ];
        $ts = new ToolSearch($topology);

        $res = $ts->execute('search_entities', ['query' => 'living room ac', 'limit' => 5]);
        assertSame(1, $res['count'] >= 1 ? 1 : 0, 'finds matching entity');
        assertSame('climate.living_room_ac', $res['entities'][0]['entity_id'], 'BM25 ranks climate.living_room_ac first');

        // Diagnostic battery & unsupported automation domain must be filtered out
        $all = $ts->execute('search_entities', ['query' => 'battery automation', 'limit' => 10]);
        foreach ($all['entities'] as $e) {
            assertTrue($e['entity_id'] !== 'sensor.living_room_battery', 'battery diagnostic filtered');
            assertTrue($e['entity_id'] !== 'automation.night_mode', 'automation domain filtered');
        }

        // Catalog search returns meter-unit dimensions and omits invisible light sources
        $catRes = $ts->execute('search_catalog', ['query' => 'ceiling light', 'limit' => 5]);
        assertTrue($catRes['count'] >= 1, 'catalog search returns smart light items');
        $first = $catRes['items'][0];
        assertTrue(isset($first['widthM'], $first['depthM'], $first['heightM'], $first['elevationM']), 'catalog item uses meter dimensions');
        assertTrue($first['elevationM'] + $first['heightM'] <= 2.5001, 'ceiling clearance respected in meters');
    });

    // -------------------------------------------------------------------------
    // 5. LovelaceWs 32-bit-safe RFC6455 64-bit length framing tests
    // -------------------------------------------------------------------------
    test('LovelaceWsConn encodes/decodes 64-bit frame lengths safely across boundaries', function () {
        $lengths = [0, 125, 126, 65535, 65536, 1048576, LovelaceWsConn::MAX_FRAME_BYTES];
        foreach ($lengths as $len) {
            $bytes = LovelaceWsConn::encodeFrameLength64($len);
            assertSame(8, strlen($bytes), "8-byte frame length for {$len}");
            assertSame($len, LovelaceWsConn::decodeFrameLength64($bytes), "round-trip for {$len}");
        }

        assertThrows(
            LovelaceWsError::class,
            fn() => LovelaceWsConn::encodeFrameLength64(LovelaceWsConn::MAX_FRAME_BYTES + 1),
            'rejects oversize frame encode'
        );
        assertThrows(
            LovelaceWsError::class,
            fn() => LovelaceWsConn::decodeFrameLength64(pack('NN', 1, 0)),
            'rejects non-zero high 32-bit word'
        );
    });
} finally {
    removeDirRecursive($tmpRoot);
}

echo "\n==> PHP Runtime Tests Summary: {$passed} passed, {$failed} failed\n";
exit($failed > 0 ? 1 : 0);
