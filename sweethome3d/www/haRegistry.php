<?php
/**
 * haRegistry.php
 *
 * Combines Home Assistant Core WebSocket registries (floors, areas, devices, entities)
 * with live /api/states to return a normalized smart-home topology for AI authoring
 * and deterministic HA device matching.
 *
 * Gracefully degrades to flat states if WebSocket registries are unavailable.
 */

header('Content-Type: application/json');

require_once __DIR__ . '/lib/LovelaceWs.php';

/**
 * Fetch live HA states via Supervisor API or ha-config.json fallback.
 */
function ha_registry_fetch_states(): array
{
    $supervisorToken = getenv('SUPERVISOR_TOKEN');
    if (is_string($supervisorToken) && $supervisorToken !== '') {
        $url = 'http://supervisor/core/api/states';
        $token = $supervisorToken;
        $skipSsl = false;
    } else {
        $configFile = __DIR__ . '/ha-config.json';
        if (!is_file($configFile)) {
            return ['ok' => false, 'states' => [], 'error' => 'No SUPERVISOR_TOKEN and no ha-config.json found'];
        }
        $cfg = json_decode((string)@file_get_contents($configFile), true) ?: [];
        $address = trim((string)($cfg['homeAssistantAddress'] ?? ''));
        $token = trim((string)($cfg['homeAssistantAccessToken'] ?? ''));
        $useSSL = (bool)($cfg['useSSL'] ?? true);
        if ($address === '' || $token === '') {
            return ['ok' => false, 'states' => [], 'error' => 'HA address or token not configured'];
        }
        $clean = rtrim((string)preg_replace('#^https?://#i', '', $address), '/');
        $url = ($useSSL ? 'https' : 'http') . "://{$clean}/api/states";
        $skipSsl = true;
    }

    $ch = curl_init($url);
    $opts = [
        CURLOPT_HTTPHEADER => ["Authorization: Bearer {$token}", 'Content-Type: application/json'],
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 10,
    ];
    if ($skipSsl) {
        $opts[CURLOPT_SSL_VERIFYPEER] = false;
        $opts[CURLOPT_SSL_VERIFYHOST] = false;
    }
    curl_setopt_array($ch, $opts);
    $raw = curl_exec($ch);
    $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $err = curl_error($ch);
    curl_close($ch);

    if ($err !== '' || $code < 200 || $code >= 300) {
        return ['ok' => false, 'states' => [], 'error' => $err !== '' ? $err : "HTTP {$code}"];
    }

    $decoded = json_decode((string)$raw, true);
    if (!is_array($decoded)) {
        return ['ok' => false, 'states' => [], 'error' => 'Invalid JSON from HA /api/states'];
    }
    return ['ok' => true, 'states' => $decoded, 'error' => null];
}

/**
 * Build normalized HA topology array (usable both by HTTP endpoint and ToolSearch).
 */
function ha_registry_build_topology(): array
{
    $relevantDomains = [
        'light' => true,
        'switch' => true,
        'sensor' => true,
        'binary_sensor' => true,
        'climate' => true,
        'fan' => true,
        'cover' => true,
        'media_player' => true,
        'lock' => true,
        'ai_task' => true,
    ];

    $wsWarning = null;
    $registries = ['floors' => [], 'areas' => [], 'devices' => [], 'entities' => []];
    $wsAvailable = false;

    try {
        $registries = ha_ws_fetch_registries(10);
        $wsAvailable = true;
    } catch (Throwable $e) {
        $wsWarning = $e->getMessage();
    }

    $statesResult = ha_registry_fetch_states();
    $statesById = [];
    foreach ($statesResult['states'] as $st) {
        if (is_array($st) && !empty($st['entity_id'])) {
            $statesById[$st['entity_id']] = $st;
        }
    }

    if (!$wsAvailable && !$statesResult['ok']) {
        return [
            'ok' => false,
            'source' => 'unavailable',
            'warning' => $statesResult['error'] ?: $wsWarning,
            'floors' => [],
            'areas' => [],
            'devices' => [],
            'entities' => [],
            'aiTasks' => [],
        ];
    }

    // Index floors & areas
    $floors = [];
    foreach ($registries['floors'] as $f) {
        if (!is_array($f) || empty($f['floor_id'])) {
            continue;
        }
        $floors[] = [
            'floor_id' => (string)$f['floor_id'],
            'name' => (string)($f['name'] ?? $f['floor_id']),
            'level' => isset($f['level']) && is_numeric($f['level']) ? (int)$f['level'] : 0,
        ];
    }

    $areasById = [];
    $areas = [];
    foreach ($registries['areas'] as $a) {
        if (!is_array($a) || empty($a['area_id'])) {
            continue;
        }
        $entry = [
            'area_id' => (string)$a['area_id'],
            'name' => (string)($a['name'] ?? $a['area_id']),
            'floor_id' => isset($a['floor_id']) && $a['floor_id'] !== '' ? (string)$a['floor_id'] : null,
            'aliases' => is_array($a['aliases'] ?? null) ? array_values($a['aliases']) : [],
        ];
        $areasById[$entry['area_id']] = $entry;
        $areas[] = $entry;
    }

    // Index devices
    $devicesById = [];
    foreach ($registries['devices'] as $d) {
        if (!is_array($d) || empty($d['id'])) {
            continue;
        }
        if (!empty($d['disabled_by'])) {
            continue;
        }
        $devicesById[$d['id']] = [
            'device_id' => (string)$d['id'],
            'name' => (string)($d['name_by_user'] ?? $d['name'] ?? $d['id']),
            'area_id' => isset($d['area_id']) && $d['area_id'] !== '' ? (string)$d['area_id'] : null,
            'manufacturer' => isset($d['manufacturer']) ? (string)$d['manufacturer'] : null,
            'model' => isset($d['model']) ? (string)$d['model'] : null,
            'entity_ids' => [],
        ];
    }

    // Index entity registry entries
    $regEntitiesById = [];
    foreach ($registries['entities'] as $er) {
        if (!is_array($er) || empty($er['entity_id'])) {
            continue;
        }
        if (!empty($er['disabled_by']) || !empty($er['hidden_by'])) {
            continue;
        }
        $regEntitiesById[$er['entity_id']] = $er;
    }

    // Union of entity_ids from registry and live states
    $allEntityIds = array_unique(array_merge(array_keys($regEntitiesById), array_keys($statesById)));
    sort($allEntityIds);

    $entities = [];
    $aiTasks = [];

    foreach ($allEntityIds as $entityId) {
        $dotPos = strpos($entityId, '.');
        if ($dotPos === false) {
            continue;
        }
        $domain = substr($entityId, 0, $dotPos);
        if (!isset($relevantDomains[$domain])) {
            continue;
        }

        $reg = $regEntitiesById[$entityId] ?? [];
        $st = $statesById[$entityId] ?? [];
        $attrs = is_array($st['attributes'] ?? null) ? $st['attributes'] : [];

        $deviceId = isset($reg['device_id']) && $reg['device_id'] !== '' ? (string)$reg['device_id'] : null;
        $areaId = isset($reg['area_id']) && $reg['area_id'] !== '' ? (string)$reg['area_id'] : null;
        if ($areaId === null && $deviceId !== null && isset($devicesById[$deviceId])) {
            $areaId = $devicesById[$deviceId]['area_id'];
        }

        $friendlyName = (string)(
            $attrs['friendly_name']
            ?? ($reg['name'] ?? null)
            ?? ($reg['original_name'] ?? null)
            ?? $entityId
        );
        $deviceClass = isset($attrs['device_class'])
            ? (string)$attrs['device_class']
            : (isset($reg['device_class']) ? (string)$reg['device_class'] : (isset($reg['original_device_class']) ? (string)$reg['original_device_class'] : null));
        $unit = isset($attrs['unit_of_measurement']) ? (string)$attrs['unit_of_measurement'] : null;

        if ($domain === 'ai_task') {
            $aiTasks[] = [
                'entity_id' => $entityId,
                'name' => $friendlyName,
                'state' => isset($st['state']) ? (string)$st['state'] : 'unknown',
            ];
            continue;
        }

        $entityObj = [
            'entity_id' => $entityId,
            'domain' => $domain,
            'name' => $friendlyName,
            'device_class' => $deviceClass,
            'unit' => $unit,
            'state' => isset($st['state']) ? (string)$st['state'] : null,
            'area_id' => $areaId,
            'area_name' => ($areaId !== null && isset($areasById[$areaId])) ? $areasById[$areaId]['name'] : null,
            'device_id' => $deviceId,
        ];
        $entities[] = $entityObj;

        if ($deviceId !== null && isset($devicesById[$deviceId])) {
            $devicesById[$deviceId]['entity_ids'][] = $entityId;
        }
    }

    // Keep only devices that have at least one relevant entity
    $devices = [];
    foreach ($devicesById as $dev) {
        if (count($dev['entity_ids']) > 0) {
            $devices[] = $dev;
        }
    }

    return [
        'ok' => true,
        'source' => $wsAvailable ? 'websocket+states' : 'states-only',
        'warning' => $wsWarning,
        'floors' => $floors,
        'areas' => $areas,
        'devices' => $devices,
        'entities' => $entities,
        'aiTasks' => $aiTasks,
    ];
}

// Only execute as HTTP endpoint when invoked directly (not when required by llmStream.php / ToolSearch.php)
if (basename((string)($_SERVER['SCRIPT_FILENAME'] ?? '')) === 'haRegistry.php') {
    $topology = ha_registry_build_topology();
    if (!$topology['ok']) {
        http_response_code(503);
    }
    echo json_encode($topology, JSON_UNESCAPED_SLASHES);
}
