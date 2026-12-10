<?php
/**
 * ToolSearch.php
 *
 * Pure-PHP, zero-dependency BM25/keyword ranker and server-side grounding
 * tool executor for large Home Assistant installations (>250 entities).
 *
 * Tools provided to LLM tool-calling loops:
 *   - list_areas
 *   - search_entities(query, area_id?, domain?, limit?)
 *   - search_catalog(query, category?, limit?)
 *   - inspect_room(area_name)
 */

class ToolSearch
{
    public const LARGE_HOME_ENTITY_THRESHOLD = 250;

    private const SUPPORTED_DOMAINS = ['light', 'switch', 'climate', 'sensor', 'binary_sensor'];

    private const DIAGNOSTIC_DEVICE_CLASSES = [
        'battery',
        'signal_strength',
        'voltage',
        'timestamp',
        'duration',
        'data_size',
        'frequency',
        'power_factor',
        'update',
        'connectivity',
        'problem',
        'tamper',
    ];

    private static function resolveEntityDomain(array $entity): string
    {
        $domain = strtolower((string)($entity['domain'] ?? ''));
        if ($domain === '' && isset($entity['entity_id']) && str_contains((string)$entity['entity_id'], '.')) {
            $domain = strtolower(explode('.', (string)$entity['entity_id'], 2)[0]);
        }
        return $domain;
    }

    private static function isAuthorableEntity(array $entity): bool
    {
        $domain = self::resolveEntityDomain($entity);
        if (!in_array($domain, self::SUPPORTED_DOMAINS, true)) {
            return false;
        }
        $dc = strtolower((string)($entity['device_class'] ?? ''));
        if ($dc !== '' && in_array($dc, self::DIAGNOSTIC_DEVICE_CLASSES, true)) {
            return false;
        }
        return true;
    }

    private array $topology;
    private array $catalogItems;

    public function __construct(array $topology, ?array $catalogItems = null)
    {
        $this->topology = $topology;
        $this->catalogItems = $catalogItems ?? self::loadDefaultCatalog();
    }

    public static function shouldActivate(array $topology): bool
    {
        $entities = $topology['entities'] ?? [];
        return is_array($entities) && count($entities) > self::LARGE_HOME_ENTITY_THRESHOLD;
    }

    public static function loadDefaultCatalog(): array
    {
        $path = dirname(__DIR__) . '/lib/resources/DefaultFurnitureCatalog.json';
        if (!is_file($path)) {
            return [];
        }
        $raw = json_decode((string)@file_get_contents($path), true);
        if (!is_array($raw)) {
            return [];
        }
        $indices = [];
        foreach (array_keys($raw) as $k) {
            $pos = strrpos((string)$k, '#');
            if ($pos !== false) {
                $idx = substr((string)$k, $pos + 1);
                if (preg_match('/^\d+$/', $idx) === 1) {
                    $indices[(int)$idx] = true;
                }
            }
        }
        ksort($indices);
        $items = [];
        foreach (array_keys($indices) as $i) {
            $id = (string)($raw["id#{$i}"] ?? $raw["catalogId#{$i}"] ?? '');
            if ($id === '') {
                continue;
            }
            if (preg_match('/^eTeks#.*lightsource$/i', $id) === 1) {
                continue;
            }
            $items[] = [
                'catalogId' => $id,
                'name' => (string)($raw["name#{$i}"] ?? $id),
                'category' => (string)($raw["category#{$i}"] ?? 'Miscellaneous'),
                'widthM' => round(((float)($raw["width#{$i}"] ?? 50)) / 100.0, 3),
                'depthM' => round(((float)($raw["depth#{$i}"] ?? 50)) / 100.0, 3),
                'heightM' => round(((float)($raw["height#{$i}"] ?? 50)) / 100.0, 3),
                'elevationM' => round((isset($raw["elevation#{$i}"]) ? (float)$raw["elevation#{$i}"] : 0.0) / 100.0, 3),
                'doorOrWindow' => ($raw["doorOrWindow#{$i}"] ?? 'false') === 'true',
                'isSmartDevice' => str_starts_with($id, 'ha_'),
            ];
        }
        return $items;
    }

    /**
     * OpenAI-compatible tool schema definitions for server-side grounding.
     */
    public static function getToolDefinitions(): array
    {
        return [
            [
                'type' => 'function',
                'function' => [
                    'name' => 'list_areas',
                    'description' => 'List all Home Assistant floors and areas with entity counts.',
                    'parameters' => [
                        'type' => 'object',
                        'properties' => new stdClass(),
                    ],
                ],
            ],
            [
                'type' => 'function',
                'function' => [
                    'name' => 'search_entities',
                    'description' => 'Search Home Assistant entities by keyword, optional area_id, or domain.',
                    'parameters' => [
                        'type' => 'object',
                        'properties' => [
                            'query' => ['type' => 'string', 'description' => 'Keywords to search (name, entity_id, device_class)'],
                            'area_id' => ['type' => 'string', 'description' => 'Optional area_id filter'],
                            'domain' => ['type' => 'string', 'description' => 'Optional domain filter (light, sensor, switch, climate, binary_sensor)'],
                            'limit' => ['type' => 'integer', 'description' => 'Max results (default 15, max 40)'],
                        ],
                        'required' => ['query'],
                    ],
                ],
            ],
            [
                'type' => 'function',
                'function' => [
                    'name' => 'search_catalog',
                    'description' => 'Search the SweetHome3D + HA smart-device furniture catalog (dimensions & elevations in meters).',
                    'parameters' => [
                        'type' => 'object',
                        'properties' => [
                            'query' => ['type' => 'string', 'description' => 'Item keywords (e.g., sofa, motion sensor, front door, ac)'],
                            'category' => ['type' => 'string', 'description' => 'Optional category filter'],
                            'limit' => ['type' => 'integer', 'description' => 'Max results (default 12, max 30)'],
                        ],
                        'required' => ['query'],
                    ],
                ],
            ],
            [
                'type' => 'function',
                'function' => [
                    'name' => 'inspect_room',
                    'description' => 'Inspect all devices and entities belonging to a specific Home Assistant area name or ID.',
                    'parameters' => [
                        'type' => 'object',
                        'properties' => [
                            'area_name' => ['type' => 'string', 'description' => 'Area name or area_id'],
                        ],
                        'required' => ['area_name'],
                    ],
                ],
            ],
        ];
    }

    public function execute(string $name, array $args): array
    {
        return match ($name) {
            'list_areas' => $this->toolListAreas(),
            'search_entities' => $this->toolSearchEntities($args),
            'search_catalog' => $this->toolSearchCatalog($args),
            'inspect_room' => $this->toolInspectRoom($args),
            default => ['error' => "Unknown tool: {$name}"],
        };
    }

    private function toolListAreas(): array
    {
        $counts = [];
        foreach (($this->topology['entities'] ?? []) as $e) {
            if (!is_array($e) || !self::isAuthorableEntity($e)) {
                continue;
            }
            $aid = $e['area_id'] ?? '__unassigned__';
            $counts[$aid] = ($counts[$aid] ?? 0) + 1;
        }
        $areas = [];
        foreach (($this->topology['areas'] ?? []) as $a) {
            $aid = (string)($a['area_id'] ?? '');
            $areas[] = [
                'area_id' => $aid,
                'name' => (string)($a['name'] ?? $aid),
                'floor_id' => $a['floor_id'] ?? null,
                'entity_count' => $counts[$aid] ?? 0,
            ];
        }
        return [
            'floors' => $this->topology['floors'] ?? [],
            'areas' => $areas,
            'unassigned_entity_count' => $counts['__unassigned__'] ?? 0,
        ];
    }

    private function toolSearchEntities(array $args): array
    {
        $query = trim((string)($args['query'] ?? ''));
        $areaFilter = isset($args['area_id']) && $args['area_id'] !== '' ? strtolower((string)$args['area_id']) : null;
        $domainFilter = isset($args['domain']) && $args['domain'] !== '' ? strtolower((string)$args['domain']) : null;
        $limit = max(1, min(40, (int)($args['limit'] ?? 15)));

        $candidates = [];
        foreach (($this->topology['entities'] ?? []) as $e) {
            if (!is_array($e) || !self::isAuthorableEntity($e)) {
                continue;
            }
            if ($areaFilter !== null && strtolower((string)($e['area_id'] ?? '')) !== $areaFilter) {
                continue;
            }
            if ($domainFilter !== null && self::resolveEntityDomain($e) !== $domainFilter) {
                continue;
            }
            $doc = implode(' ', [
                (string)($e['entity_id'] ?? ''),
                (string)($e['name'] ?? ''),
                (string)($e['domain'] ?? ''),
                (string)($e['device_class'] ?? ''),
                (string)($e['area_name'] ?? ''),
            ]);
            $candidates[] = ['item' => $e, 'doc' => $doc];
        }

        $ranked = self::rankBm25($candidates, $query, $limit);
        return ['count' => count($ranked), 'entities' => $ranked];
    }

    private function toolSearchCatalog(array $args): array
    {
        $query = trim((string)($args['query'] ?? ''));
        $catFilter = isset($args['category']) && $args['category'] !== '' ? strtolower((string)$args['category']) : null;
        $limit = max(1, min(30, (int)($args['limit'] ?? 12)));

        $candidates = [];
        foreach ($this->catalogItems as $item) {
            if ($catFilter !== null && !str_contains(strtolower($item['category']), $catFilter)) {
                continue;
            }
            $doc = implode(' ', [$item['catalogId'], $item['name'], $item['category']]);
            $candidates[] = ['item' => $item, 'doc' => $doc];
        }

        $ranked = self::rankBm25($candidates, $query, $limit);
        return ['count' => count($ranked), 'items' => $ranked];
    }

    private function toolInspectRoom(array $args): array
    {
        $needle = strtolower(trim((string)($args['area_name'] ?? '')));
        if ($needle === '') {
            return ['error' => 'area_name is required'];
        }
        $matchedArea = null;
        foreach (($this->topology['areas'] ?? []) as $a) {
            if (
                strtolower((string)($a['area_id'] ?? '')) === $needle ||
                strtolower((string)($a['name'] ?? '')) === $needle ||
                str_contains(strtolower((string)($a['name'] ?? '')), $needle)
            ) {
                $matchedArea = $a;
                break;
            }
        }
        if ($matchedArea === null) {
            return ['found' => false, 'area_name' => $args['area_name'], 'entities' => []];
        }
        $aid = $matchedArea['area_id'];
        $entities = array_values(array_filter(
            $this->topology['entities'] ?? [],
            static fn($e) => is_array($e) && self::isAuthorableEntity($e) && ($e['area_id'] ?? null) === $aid
        ));
        return [
            'found' => true,
            'area' => $matchedArea,
            'entities' => array_slice($entities, 0, 50),
        ];
    }

    private static function tokenize(string $text): array
    {
        $lower = strtolower($text);
        $parts = preg_split('/[^a-z0-9]+/', $lower, -1, PREG_SPLIT_NO_EMPTY);
        return is_array($parts) ? $parts : [];
    }

    /**
     * Lightweight Okapi BM25 ranking over candidate documents.
     */
    public static function rankBm25(array $candidates, string $query, int $limit): array
    {
        $n = count($candidates);
        if ($n === 0) {
            return [];
        }
        $qTokens = self::tokenize($query);
        if (count($qTokens) === 0) {
            return array_map(static fn($c) => $c['item'], array_slice($candidates, 0, $limit));
        }

        $df = [];
        $docsTokens = [];
        $totalLen = 0;
        foreach ($candidates as $i => $c) {
            $toks = self::tokenize($c['doc']);
            $docsTokens[$i] = $toks;
            $totalLen += count($toks);
            foreach (array_unique($toks) as $t) {
                $df[$t] = ($df[$t] ?? 0) + 1;
            }
        }
        $avgdl = max(1.0, $totalLen / $n);
        $k1 = 1.5;
        $b = 0.75;

        $scored = [];
        foreach ($candidates as $i => $c) {
            $toks = $docsTokens[$i];
            $dl = count($toks);
            $tf = array_count_values($toks);
            $score = 0.0;
            foreach ($qTokens as $qt) {
                if (isset($tf[$qt])) {
                    $freq = $tf[$qt];
                    $docFreq = $df[$qt] ?? 0;
                    $idf = log(($n - $docFreq + 0.5) / ($docFreq + 0.5) + 1.0);
                    $score += $idf * (($freq * ($k1 + 1.0)) / ($freq + $k1 * (1.0 - $b + $b * ($dl / $avgdl))));
                } else {
                    // Partial substring bonus for compound IDs like ha_sensor_temperature
                    foreach ($toks as $dt) {
                        if (str_contains($dt, $qt)) {
                            $score += 0.35;
                            break;
                        }
                    }
                }
            }
            if ($score > 0.0) {
                $scored[] = ['score' => $score, 'item' => $c['item']];
            }
        }

        usort($scored, static fn($a, $b) => $b['score'] <=> $a['score']);
        return array_map(static fn($s) => $s['item'], array_slice($scored, 0, $limit));
    }
}
