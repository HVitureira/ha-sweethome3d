<?php
/**
 * LlmConfigStore.php
 *
 * Dual-source configuration and AES-256-GCM encrypted secret store for the
 * LLM Authoring Assistant.
 *
 * Precedence:
 *   1. In-app overrides stored in <llmDir>/config.json + <llmDir>/secrets.enc
 *   2. Add-on Configuration baseline in /data/options.json (or OPTIONS_JSON)
 *
 * Saving model/routing preferences in-app without changing the API key
 * preserves the Add-on Config API key when the provider matches.
 * Raw API keys are NEVER returned by getPublicConfig().
 */

class LlmConfigStore
{
    public const VALID_PROVIDERS = [
        'none',
        'home_assistant',
        'openrouter',
        'openai',
        'anthropic',
        'gemini',
        'opencode',
        'opencode_go',
        'ollama',
        'openai_compatible',
    ];

    public static function sharesApiKeyFamily(string $providerA, string $providerB): bool
    {
        if ($providerA === $providerB) {
            return true;
        }
        $openCodeFamily = ['opencode', 'opencode_go'];
        return in_array($providerA, $openCodeFamily, true) && in_array($providerB, $openCodeFamily, true);
    }

    public static function getKeyLookupProviders(string $provider): array
    {
        if ($provider === 'opencode') {
            return ['opencode', 'opencode_go'];
        }
        if ($provider === 'opencode_go') {
            return ['opencode_go', 'opencode'];
        }
        return [$provider];
    }

    private string $llmDir;
    private string $optionsPath;

    public function __construct(?string $llmDir = null, ?string $optionsPath = null)
    {
        $envLlmDir = getenv('LLM_DATA_DIR');
        if ($llmDir !== null && $llmDir !== '') {
            $this->llmDir = rtrim($llmDir, DIRECTORY_SEPARATOR);
        } elseif (is_string($envLlmDir) && $envLlmDir !== '') {
            $this->llmDir = rtrim($envLlmDir, DIRECTORY_SEPARATOR);
        } elseif ((is_dir('/data/llm') && is_writable('/data/llm')) || (is_dir('/data') && is_writable('/data'))) {
            $this->llmDir = '/data/llm';
        } else {
            $this->llmDir = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'hasweethome3d-llm';
        }

        $envOpts = getenv('OPTIONS_JSON');
        if ($optionsPath !== null && $optionsPath !== '') {
            $this->optionsPath = $optionsPath;
        } elseif (is_string($envOpts) && $envOpts !== '') {
            $this->optionsPath = $envOpts;
        } else {
            $this->optionsPath = '/data/options.json';
        }
    }

    public static function getProviderPresets(): array
    {
        return [
            'home_assistant' => [
                'id' => 'home_assistant',
                'label' => 'Home Assistant AI (ai_task)',
                'adapter' => 'home_assistant',
                'defaultBaseUrl' => '',
                'defaultModel' => '',
                'autoModelLabel' => 'Automatic (first ai_task.* entity)',
                'requiresKey' => false,
                'supportsCustomBaseUrl' => false,
                'supportsVision' => false,
                'supportsModelListing' => true,
            ],
            'openrouter' => [
                'id' => 'openrouter',
                'label' => 'OpenRouter',
                'adapter' => 'openai_compat',
                'defaultBaseUrl' => 'https://openrouter.ai/api/v1',
                'defaultModel' => 'openrouter/auto',
                'autoModelLabel' => 'Automatic (openrouter/auto)',
                'requiresKey' => true,
                'supportsCustomBaseUrl' => false,
                'supportsVision' => true,
                'supportsModelListing' => true,
            ],
            'openai' => [
                'id' => 'openai',
                'label' => 'OpenAI',
                'adapter' => 'openai_compat',
                'defaultBaseUrl' => 'https://api.openai.com/v1',
                'defaultModel' => 'gpt-4.1-mini',
                'autoModelLabel' => 'Automatic (gpt-4.1-mini)',
                'requiresKey' => true,
                'supportsCustomBaseUrl' => false,
                'supportsVision' => true,
                'supportsModelListing' => true,
            ],
            'anthropic' => [
                'id' => 'anthropic',
                'label' => 'Anthropic (Claude)',
                'adapter' => 'anthropic',
                'defaultBaseUrl' => 'https://api.anthropic.com/v1',
                'defaultModel' => 'claude-sonnet-4-5',
                'autoModelLabel' => 'Automatic (claude-sonnet-4-5)',
                'requiresKey' => true,
                'supportsCustomBaseUrl' => false,
                'supportsVision' => true,
                'supportsModelListing' => true,
            ],
            'gemini' => [
                'id' => 'gemini',
                'label' => 'Google Gemini',
                'adapter' => 'openai_compat',
                'defaultBaseUrl' => 'https://generativelanguage.googleapis.com/v1beta/openai',
                'defaultModel' => 'gemini-flash-latest',
                'autoModelLabel' => 'Automatic (gemini-flash-latest)',
                'requiresKey' => true,
                'supportsCustomBaseUrl' => false,
                'supportsVision' => true,
                'supportsModelListing' => true,
            ],
            'opencode' => [
                'id' => 'opencode',
                'label' => 'OpenCode Zen',
                'adapter' => 'openai_compat',
                'defaultBaseUrl' => 'https://opencode.ai/zen/v1',
                'defaultModel' => '',
                'autoModelLabel' => 'Automatic (first available model)',
                'requiresKey' => true,
                'supportsCustomBaseUrl' => true,
                'supportsVision' => true,
                'supportsModelListing' => true,
            ],
            'opencode_go' => [
                'id' => 'opencode_go',
                'label' => 'OpenCode Go (Subscription)',
                'adapter' => 'openai_compat',
                'defaultBaseUrl' => 'https://opencode.ai/zen/go/v1',
                'defaultModel' => '',
                'autoModelLabel' => 'Automatic (first available model)',
                'requiresKey' => true,
                'supportsCustomBaseUrl' => true,
                'supportsVision' => true,
                'supportsModelListing' => true,
            ],
            'ollama' => [
                'id' => 'ollama',
                'label' => 'Ollama (Local / LAN)',
                'adapter' => 'openai_compat',
                'defaultBaseUrl' => 'http://localhost:11434/v1',
                'defaultModel' => '',
                'autoModelLabel' => 'Automatic (first installed model)',
                'requiresKey' => false,
                'supportsCustomBaseUrl' => true,
                'supportsVision' => true,
                'supportsModelListing' => true,
            ],
            'openai_compatible' => [
                'id' => 'openai_compatible',
                'label' => 'OpenAI-Compatible Server',
                'adapter' => 'openai_compat',
                'defaultBaseUrl' => '',
                'defaultModel' => '',
                'autoModelLabel' => 'Automatic (first available model)',
                'requiresKey' => false,
                'supportsCustomBaseUrl' => true,
                'supportsVision' => true,
                'supportsModelListing' => true,
            ],
        ];
    }

    public static function maskSecret(string $secret): string
    {
        $trimmed = trim($secret);
        if ($trimmed === '') {
            return '';
        }
        $len = strlen($trimmed);
        if ($len <= 8) {
            return '••••••';
        }
        return substr($trimmed, 0, 4) . '…' . substr($trimmed, -4);
    }

    private function ensureLlmDir(): void
    {
        if (!is_dir($this->llmDir)) {
            @mkdir($this->llmDir, 0700, true);
        }
        @chmod($this->llmDir, 0700);
    }

    private function getOrCreateMasterKey(): string
    {
        $this->ensureLlmDir();
        $keyFile = $this->llmDir . DIRECTORY_SEPARATOR . '.master.key';
        if (is_file($keyFile)) {
            $raw = @file_get_contents($keyFile);
            if (is_string($raw) && strlen($raw) === 32) {
                return $raw;
            }
        }
        $key = random_bytes(32);
        $tmp = $keyFile . '.tmp.' . bin2hex(random_bytes(4));
        @file_put_contents($tmp, $key);
        @chmod($tmp, 0600);
        @rename($tmp, $keyFile);
        @chmod($keyFile, 0600);
        return $key;
    }

    private function encryptJson(array $data): string
    {
        $key = $this->getOrCreateMasterKey();
        $iv = random_bytes(12);
        $plaintext = json_encode($data, JSON_UNESCAPED_SLASHES);
        $tag = '';
        $ciphertext = openssl_encrypt($plaintext, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag);
        if ($ciphertext === false) {
            throw new RuntimeException('Failed to encrypt LLM secret store');
        }
        return json_encode([
            'v' => 1,
            'alg' => 'aes-256-gcm',
            'iv' => base64_encode($iv),
            'tag' => base64_encode($tag),
            'ct' => base64_encode($ciphertext),
        ], JSON_UNESCAPED_SLASHES);
    }

    private function decryptJson(string $payload): array
    {
        $decoded = json_decode($payload, true);
        if (!is_array($decoded) || empty($decoded['iv']) || empty($decoded['tag']) || empty($decoded['ct'])) {
            return [];
        }
        $keyFile = $this->llmDir . DIRECTORY_SEPARATOR . '.master.key';
        if (!is_file($keyFile)) {
            return [];
        }
        $key = @file_get_contents($keyFile);
        if (!is_string($key) || strlen($key) !== 32) {
            return [];
        }
        $iv = base64_decode((string)$decoded['iv'], true);
        $tag = base64_decode((string)$decoded['tag'], true);
        $ct = base64_decode((string)$decoded['ct'], true);
        if ($iv === false || $tag === false || $ct === false) {
            return [];
        }
        $plain = openssl_decrypt($ct, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag);
        if ($plain === false) {
            return [];
        }
        $out = json_decode($plain, true);
        return is_array($out) ? $out : [];
    }

    public function readAddonOptions(): array
    {
        if (!is_file($this->optionsPath)) {
            return [];
        }
        $decoded = json_decode((string)@file_get_contents($this->optionsPath), true);
        return is_array($decoded) ? $decoded : [];
    }

    private function readInAppConfig(): ?array
    {
        $cfgFile = $this->llmDir . DIRECTORY_SEPARATOR . 'config.json';
        if (!is_file($cfgFile)) {
            return null;
        }
        $decoded = json_decode((string)@file_get_contents($cfgFile), true);
        return is_array($decoded) ? $decoded : null;
    }

    private function readInAppSecrets(): array
    {
        $secFile = $this->llmDir . DIRECTORY_SEPARATOR . 'secrets.enc';
        if (!is_file($secFile)) {
            return [];
        }
        $raw = (string)@file_get_contents($secFile);
        return $this->decryptJson($raw);
    }

    private function readCapabilities(): array
    {
        $capFile = $this->llmDir . DIRECTORY_SEPARATOR . 'capabilities.json';
        if (!is_file($capFile)) {
            return [];
        }
        $decoded = json_decode((string)@file_get_contents($capFile), true);
        return is_array($decoded) ? $decoded : [];
    }

    public function saveCapabilities(array $caps): void
    {
        $this->ensureLlmDir();
        $capFile = $this->llmDir . DIRECTORY_SEPARATOR . 'capabilities.json';
        @file_put_contents($capFile, json_encode($caps, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        @chmod($capFile, 0600);
    }

    /**
     * Resolve stored API key (in-app or Add-on Config baseline) for a given provider,
     * sharing OpenCode keys seamlessly between 'opencode' and 'opencode_go'.
     */
    public function resolveApiKeyForProvider(string $provider): array
    {
        $addon = $this->readAddonOptions();
        $addonProvider = in_array((string)($addon['llm_provider'] ?? 'none'), self::VALID_PROVIDERS, true)
            ? (string)($addon['llm_provider'] ?? 'none')
            : 'none';
        $addonApiKey = trim((string)($addon['llm_api_key'] ?? ''));

        $inAppSecrets = $this->readInAppSecrets();
        $inAppApiKey = '';
        if (is_array($inAppSecrets['keys'] ?? null)) {
            foreach (self::getKeyLookupProviders($provider) as $candidate) {
                if (!empty($inAppSecrets['keys'][$candidate])) {
                    $inAppApiKey = trim((string)$inAppSecrets['keys'][$candidate]);
                    break;
                }
            }
        }
        if ($inAppApiKey === '' && !empty($inAppSecrets['apiKey'])) {
            $keyOwner = (string)($inAppSecrets['apiKeyProvider'] ?? $provider);
            if (self::sharesApiKeyFamily($keyOwner, $provider)) {
                $inAppApiKey = trim((string)$inAppSecrets['apiKey']);
            }
        }

        if ($inAppApiKey !== '') {
            return ['apiKey' => $inAppApiKey, 'apiKeySource' => 'in-app'];
        }
        if ($addonApiKey !== '' && self::sharesApiKeyFamily($provider, $addonProvider)) {
            return ['apiKey' => $addonApiKey, 'apiKeySource' => 'addon-options'];
        }
        return ['apiKey' => '', 'apiKeySource' => 'none'];
    }

    /**
     * Resolve effective runtime configuration (includes raw API key — server-side ONLY).
     */
    public function getEffectiveConfig(): array
    {
        $addon = $this->readAddonOptions();
        $addonProvider = in_array((string)($addon['llm_provider'] ?? 'none'), self::VALID_PROVIDERS, true)
            ? (string)($addon['llm_provider'] ?? 'none')
            : 'none';
        $addonApiKey = trim((string)($addon['llm_api_key'] ?? ''));
        $addonModel = trim((string)($addon['llm_model'] ?? ''));
        $addonBaseUrl = trim((string)($addon['llm_base_url'] ?? ''));
        $hasAddon = ($addonProvider !== 'none');

        $inApp = $this->readInAppConfig();
        $inAppSecrets = $this->readInAppSecrets();

        if ($inApp !== null || !empty($inAppSecrets)) {
            $provider = isset($inApp['provider']) && in_array((string)$inApp['provider'], self::VALID_PROVIDERS, true)
                ? (string)$inApp['provider']
                : ($hasAddon ? $addonProvider : 'none');

            $resolvedKey = $this->resolveApiKeyForProvider($provider);
            $apiKey = $resolvedKey['apiKey'];
            $apiKeySource = $resolvedKey['apiKeySource'];

            $model = array_key_exists('model', $inApp ?? [])
                ? trim((string)($inApp['model'] ?? ''))
                : ($provider === $addonProvider ? $addonModel : '');

            $editorModel = trim((string)($inApp['editorModel'] ?? ''));

            $baseUrl = array_key_exists('baseUrl', $inApp ?? [])
                ? trim((string)($inApp['baseUrl'] ?? ''))
                : ($provider === $addonProvider ? $addonBaseUrl : '');

            $anonymizeLabels = (bool)($inApp['anonymizeLabels'] ?? false);

            return [
                'provider' => $provider,
                'apiKey' => $apiKey,
                'apiKeySource' => $apiKeySource,
                'model' => $model,
                'editorModel' => $editorModel,
                'baseUrl' => $baseUrl,
                'anonymizeLabels' => $anonymizeLabels,
                'source' => 'in-app',
                'hasAddonBaseline' => $hasAddon,
            ];
        }

        if ($hasAddon) {
            return [
                'provider' => $addonProvider,
                'apiKey' => $addonApiKey,
                'apiKeySource' => $addonApiKey !== '' ? 'addon-options' : 'none',
                'model' => $addonModel,
                'editorModel' => '',
                'baseUrl' => $addonBaseUrl,
                'anonymizeLabels' => false,
                'source' => 'addon-options',
                'hasAddonBaseline' => true,
            ];
        }

        return [
            'provider' => 'none',
            'apiKey' => '',
            'apiKeySource' => 'none',
            'model' => '',
            'editorModel' => '',
            'baseUrl' => '',
            'anonymizeLabels' => false,
            'source' => 'none',
            'hasAddonBaseline' => false,
        ];
    }

    /**
     * Save in-app override configuration. If apiKey is omitted or null,
     * existing in-app key is preserved (and if absent, Add-on key continues to apply).
     */
    public function saveInAppConfig(array $input): array
    {
        $provider = (string)($input['provider'] ?? 'none');
        if (!in_array($provider, self::VALID_PROVIDERS, true)) {
            throw new InvalidArgumentException("Unsupported provider: {$provider}");
        }

        $this->ensureLlmDir();

        $existing = $this->readInAppConfig() ?? [];
        $sameProvider = (($existing['provider'] ?? null) === $provider);

        $providerModels = [];
        if (is_array($existing['providerModels'] ?? null)) {
            foreach ($existing['providerModels'] as $pKey => $pVal) {
                if (in_array((string)$pKey, self::VALID_PROVIDERS, true) && is_array($pVal)) {
                    $providerModels[(string)$pKey] = [
                        'model' => trim((string)($pVal['model'] ?? '')),
                        'editorModel' => trim((string)($pVal['editorModel'] ?? '')),
                    ];
                }
            }
        }
        $prevProvider = (string)($existing['provider'] ?? '');
        if (
            $prevProvider !== ''
            && $prevProvider !== 'none'
            && in_array($prevProvider, self::VALID_PROVIDERS, true)
            && !isset($providerModels[$prevProvider])
        ) {
            $providerModels[$prevProvider] = [
                'model' => trim((string)($existing['model'] ?? '')),
                'editorModel' => trim((string)($existing['editorModel'] ?? '')),
            ];
        }

        $remembered = $providerModels[$provider] ?? ['model' => '', 'editorModel' => ''];
        $nextModel = array_key_exists('model', $input)
            ? trim((string)($input['model'] ?? ''))
            : ($sameProvider ? trim((string)($existing['model'] ?? '')) : $remembered['model']);
        $nextEditorModel = array_key_exists('editorModel', $input)
            ? trim((string)($input['editorModel'] ?? ''))
            : ($sameProvider ? trim((string)($existing['editorModel'] ?? '')) : $remembered['editorModel']);
        if ($provider !== 'none') {
            $providerModels[$provider] = [
                'model' => $nextModel,
                'editorModel' => $nextEditorModel,
            ];
        }

        $cfg = [
            'provider' => $provider,
            'model' => $nextModel,
            'editorModel' => $nextEditorModel,
            'baseUrl' => array_key_exists('baseUrl', $input)
                ? trim((string)($input['baseUrl'] ?? ''))
                : ($sameProvider ? trim((string)($existing['baseUrl'] ?? '')) : ''),
            'anonymizeLabels' => array_key_exists('anonymizeLabels', $input)
                ? (bool)$input['anonymizeLabels']
                : (bool)($existing['anonymizeLabels'] ?? false),
            'providerModels' => $providerModels,
            'updatedAt' => gmdate('c'),
        ];

        $cfgFile = $this->llmDir . DIRECTORY_SEPARATOR . 'config.json';
        $tmp = $cfgFile . '.tmp.' . bin2hex(random_bytes(4));
        file_put_contents($tmp, json_encode($cfg, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
        @chmod($tmp, 0600);
        rename($tmp, $cfgFile);
        @chmod($cfgFile, 0600);

        if (array_key_exists('apiKey', $input) && is_string($input['apiKey'])) {
            $newKey = trim($input['apiKey']);
            if ($newKey !== '') {
                $secrets = $this->readInAppSecrets();
                $keys = is_array($secrets['keys'] ?? null) ? $secrets['keys'] : [];
                $keys[$provider] = $newKey;
                $secrets['keys'] = $keys;
                $secrets['apiKey'] = $newKey;
                $secrets['apiKeyProvider'] = $provider;
                $secFile = $this->llmDir . DIRECTORY_SEPARATOR . 'secrets.enc';
                $secTmp = $secFile . '.tmp.' . bin2hex(random_bytes(4));
                file_put_contents($secTmp, $this->encryptJson($secrets));
                @chmod($secTmp, 0600);
                rename($secTmp, $secFile);
                @chmod($secFile, 0600);
            }
        }

        return $this->getPublicConfig();
    }

    /**
     * Wipe an in-app stored API key secret (scoped to a single provider & its key family
     * when specified or active, or unlinking secrets.enc once the vault is empty).
     */
    public function clearInAppSecret(?string $provider = null): array
    {
        $secFile = $this->llmDir . DIRECTORY_SEPARATOR . 'secrets.enc';
        if (!is_file($secFile)) {
            return $this->getPublicConfig();
        }

        $inApp = $this->readInAppConfig();
        $target = ($provider !== null && trim($provider) !== '')
            ? trim($provider)
            : trim((string)($inApp['provider'] ?? ''));

        if ($target === '' || $target === 'all') {
            @unlink($secFile);
            return $this->getPublicConfig();
        }

        if (!in_array($target, self::VALID_PROVIDERS, true)) {
            throw new InvalidArgumentException("Unsupported provider: {$target}");
        }

        $secrets = $this->readInAppSecrets();
        $keys = is_array($secrets['keys'] ?? null) ? $secrets['keys'] : [];
        foreach (self::getKeyLookupProviders($target) as $candidate) {
            unset($keys[$candidate]);
        }

        $cleanKeys = [];
        foreach ($keys as $kProv => $kVal) {
            $trimmedVal = trim((string)$kVal);
            if ($trimmedVal !== '') {
                $cleanKeys[(string)$kProv] = $trimmedVal;
            }
        }
        $secrets['keys'] = $cleanKeys;

        if (!empty($secrets['apiKey'])) {
            $legacyOwner = (string)($secrets['apiKeyProvider'] ?? ($inApp['provider'] ?? $target));
            if (self::sharesApiKeyFamily($legacyOwner, $target)) {
                unset($secrets['apiKey'], $secrets['apiKeyProvider']);
            }
        }

        if (count($cleanKeys) === 0 && empty($secrets['apiKey'])) {
            @unlink($secFile);
        } else {
            $this->ensureLlmDir();
            $secTmp = $secFile . '.tmp.' . bin2hex(random_bytes(4));
            file_put_contents($secTmp, $this->encryptJson($secrets));
            @chmod($secTmp, 0600);
            rename($secTmp, $secFile);
            @chmod($secFile, 0600);
        }

        return $this->getPublicConfig();
    }

    /**
     * Revert completely to Add-on Config baseline by removing in-app overrides.
     */
    public function resetToAddon(): array
    {
        foreach (['config.json', 'secrets.enc', 'capabilities.json'] as $f) {
            $full = $this->llmDir . DIRECTORY_SEPARATOR . $f;
            if (is_file($full)) {
                @unlink($full);
            }
        }
        return $this->getPublicConfig();
    }

    /**
     * Safe configuration payload for HTTP GET responses (never includes raw API keys).
     */
    public function getPublicConfig(): array
    {
        $eff = $this->getEffectiveConfig();
        $presets = self::getProviderPresets();
        $preset = $presets[$eff['provider']] ?? null;
        $inApp = $this->readInAppConfig() ?? [];

        $savedKeys = [];
        foreach (array_keys($presets) as $pid) {
            $resolved = $this->resolveApiKeyForProvider($pid);
            $savedKeys[$pid] = [
                'hasApiKey' => $resolved['apiKey'] !== '',
                'maskedApiKey' => self::maskSecret($resolved['apiKey']),
                'apiKeySource' => $resolved['apiKeySource'],
            ];
        }

        $providerModels = [];
        if (is_array($inApp['providerModels'] ?? null)) {
            foreach ($inApp['providerModels'] as $pKey => $pVal) {
                if (in_array((string)$pKey, self::VALID_PROVIDERS, true) && is_array($pVal)) {
                    $providerModels[(string)$pKey] = [
                        'model' => trim((string)($pVal['model'] ?? '')),
                        'editorModel' => trim((string)($pVal['editorModel'] ?? '')),
                    ];
                }
            }
        }

        return [
            'provider' => $eff['provider'],
            'hasApiKey' => $eff['apiKey'] !== '',
            'maskedApiKey' => self::maskSecret($eff['apiKey']),
            'apiKeySource' => $eff['apiKeySource'],
            'savedKeys' => $savedKeys,
            'providerModels' => $providerModels,
            'model' => $eff['model'],
            'editorModel' => $eff['editorModel'],
            'effectiveModelLabel' => $eff['model'] !== ''
                ? $eff['model']
                : ($preset['autoModelLabel'] ?? 'Automatic (recommended)'),
            'baseUrl' => $eff['baseUrl'],
            'anonymizeLabels' => $eff['anonymizeLabels'],
            'source' => $eff['source'],
            'hasAddonBaseline' => $eff['hasAddonBaseline'],
            'configured' => $eff['provider'] !== 'none'
                && (!$preset || !$preset['requiresKey'] || $eff['apiKey'] !== '')
                && ($eff['provider'] !== 'openai_compatible' || $eff['baseUrl'] !== ''),
            'capabilities' => $this->readCapabilities(),
            'presets' => array_values($presets),
        ];
    }
}
