<?php
/**
 * HomeSpecSh3x.php
 *
 * Headless PHP compiler & parser between canonical HomeSpec JSON (meters)
 * and SweetHome3D `.sh3x` ZIP archives (Home.xml in cm + deduplicated relative
 * model/icon entries).
 *
 * Coordinate contract (locked to SweetHome3D top-down plan):
 *   - Origin (0, 0) top-left / NW; +x East; +y South
 *   - HomeSpec uses meters; Home.xml uses centimeters (meters * 100)
 *   - angleDeg in HomeSpec is clockwise degrees (0 = South); Home.xml uses radians
 *
 * Model embedding:
 *   - Each unique referenced catalog model ZIP is extracted ONCE into
 *     `models/<slug>/...` inside the `.sh3x` archive, preserving nested paths
 *     (e.g., `temp-ha-air-conditioner/ha-air-conditioner.obj`) and icon PNGs
 *     into `icons/<basename>`, so `HomeXMLHandler.parseContent` loads them
 *     via relative `jar:<homeUrl>!/...` URLs under any Ingress origin.
 */

require_once __DIR__ . '/PathGuard.php';

class HomeSpecSh3x
{
    private const DEFAULT_WALL_HEIGHT_M = 2.5;
    private const DEFAULT_WALL_THICKNESS_M = 0.12;

    private array $catalogById = [];
    private string $wwwDir;

    public function __construct(?string $wwwDir = null)
    {
        $this->wwwDir = rtrim($wwwDir ?? dirname(__DIR__), DIRECTORY_SEPARATOR);
        $this->loadCatalog();
    }

    private function loadCatalog(): void
    {
        $path = $this->wwwDir . '/lib/resources/DefaultFurnitureCatalog.json';
        if (!is_file($path)) {
            return;
        }
        $raw = json_decode((string)@file_get_contents($path), true);
        if (!is_array($raw)) {
            return;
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
        foreach (array_keys($indices) as $i) {
            $id = (string)($raw["id#{$i}"] ?? $raw["catalogId#{$i}"] ?? '');
            if ($id === '') {
                continue;
            }
            $depthCm = (float)($raw["depth#{$i}"] ?? 50);
            $wallThickCm = isset($raw["doorOrWindowWallThickness#{$i}"]) ? (float)$raw["doorOrWindowWallThickness#{$i}"] : null;
            $wallDistCm = isset($raw["doorOrWindowWallDistance#{$i}"]) ? (float)$raw["doorOrWindowWallDistance#{$i}"] : null;
            $this->catalogById[$id] = [
                'catalogId' => $id,
                'name' => (string)($raw["name#{$i}"] ?? $id),
                'category' => (string)($raw["category#{$i}"] ?? 'Miscellaneous'),
                'creator' => (string)($raw["creator#{$i}"] ?? ''),
                'model' => (string)($raw["model#{$i}"] ?? ''),
                'icon' => (string)($raw["icon#{$i}"] ?? ''),
                'widthCm' => (float)($raw["width#{$i}"] ?? 50),
                'depthCm' => $depthCm,
                'heightCm' => (float)($raw["height#{$i}"] ?? 50),
                'elevationCm' => isset($raw["elevation#{$i}"]) ? (float)$raw["elevation#{$i}"] : 0.0,
                'doorOrWindow' => ($raw["doorOrWindow#{$i}"] ?? 'false') === 'true',
                'cutOutShape' => (string)($raw["doorOrWindowCutOutShape#{$i}"] ?? ''),
                'wallThicknessRatio' => ($wallThickCm !== null && $depthCm > 0) ? ($wallThickCm / $depthCm) : null,
                'wallDistanceRatio' => ($wallDistCm !== null && $depthCm > 0) ? ($wallDistCm / $depthCm) : null,
                'modelRotation' => (string)($raw["modelRotation#{$i}"] ?? ''),
                'movable' => ($raw["movable#{$i}"] ?? 'true') !== 'false',
            ];
        }
    }

    public function getCatalog(): array
    {
        return array_values($this->catalogById);
    }

    /**
     * Validate a HomeSpec payload and return { valid, errors, warnings, stats }.
     */
    public function validateSpec(array $spec): array
    {
        $errors = [];
        $warnings = [];

        $walls = is_array($spec['walls'] ?? null) ? $spec['walls'] : [];
        $rooms = is_array($spec['rooms'] ?? null) ? $spec['rooms'] : [];
        $openings = is_array($spec['openings'] ?? null) ? $spec['openings'] : [];
        $items = is_array($spec['items'] ?? null) ? $spec['items'] : [];

        if (count($walls) === 0 && count($rooms) === 0) {
            $errors[] = 'HomeSpec must contain at least one wall or room.';
        }

        $wallIds = [];
        foreach ($walls as $idx => $w) {
            if (!is_array($w)) {
                $errors[] = "Wall #{$idx} is not an object.";
                continue;
            }
            $id = (string)($w['id'] ?? "wall_{$idx}");
            $wallIds[$id] = $w;
            foreach (['x1', 'y1', 'x2', 'y2'] as $coord) {
                if (!isset($w[$coord]) || !is_numeric($w[$coord]) || !is_finite((float)$w[$coord])) {
                    $errors[] = "Wall '{$id}' has invalid coordinate '{$coord}'.";
                }
            }
            if (isset($w['x1'], $w['y1'], $w['x2'], $w['y2']) && is_numeric($w['x1'])) {
                $len = hypot((float)$w['x2'] - (float)$w['x1'], (float)$w['y2'] - (float)$w['y1']);
                if ($len < 0.05) {
                    $errors[] = "Wall '{$id}' is too short ({$len}m < 0.05m).";
                }
            }
        }

        foreach ($rooms as $idx => $r) {
            if (!is_array($r)) {
                $errors[] = "Room #{$idx} is not an object.";
                continue;
            }
            $pts = $r['points'] ?? [];
            if (!is_array($pts) || count($pts) < 3) {
                $errors[] = "Room '" . ($r['name'] ?? $idx) . "' must have at least 3 polygon points.";
            }
        }

        foreach ($openings as $idx => $o) {
            if (!is_array($o)) {
                continue;
            }
            $cid = (string)($o['catalogId'] ?? '');
            if ($cid !== '' && !isset($this->catalogById[$cid])) {
                $warnings[] = "Opening #{$idx} references unknown catalogId '{$cid}'.";
            }
            $wid = (string)($o['wallId'] ?? '');
            if ($wid !== '' && !isset($wallIds[$wid])) {
                $warnings[] = "Opening #{$idx} references missing wallId '{$wid}'.";
            }
        }

        foreach ($items as $idx => $it) {
            if (!is_array($it)) {
                continue;
            }
            $cid = (string)($it['catalogId'] ?? '');
            if ($cid === '' || !isset($this->catalogById[$cid])) {
                $errors[] = "Item #{$idx} ('" . ($it['name'] ?? '') . "') references unknown catalogId '{$cid}'.";
            }
            foreach (['x', 'y'] as $coord) {
                if (!isset($it[$coord]) || !is_numeric($it[$coord]) || !is_finite((float)$it[$coord])) {
                    $errors[] = "Item #{$idx} has invalid coordinate '{$coord}'.";
                }
            }
        }

        return [
            'valid' => count($errors) === 0,
            'errors' => $errors,
            'warnings' => $warnings,
            'stats' => [
                'walls' => count($walls),
                'rooms' => count($rooms),
                'openings' => count($openings),
                'items' => count($items),
            ],
        ];
    }

    /**
     * Read HomeSpec from sidecar `{homeId}.homespec.json` or parse `{homeId}.sh3x`'s Home.xml.
     */
    public function readHomeSpec(string $homeId): array
    {
        $safeId = path_guard_validate_home_id($homeId);
        $sidecar = path_guard_resolve_home_file($safeId, '.homespec.json', false);
        if (is_file($sidecar)) {
            $decoded = json_decode((string)@file_get_contents($sidecar), true);
            if (is_array($decoded)) {
                return $decoded;
            }
        }

        $sh3xFile = path_guard_resolve_home_file($safeId, '.sh3x', false);
        if (!is_file($sh3xFile)) {
            throw new PathGuardException("Home '{$safeId}' not found.");
        }

        $zip = new ZipArchive();
        if ($zip->open($sh3xFile) !== true) {
            throw new RuntimeException("Unable to open .sh3x archive for '{$safeId}'.");
        }
        $xmlContent = $zip->getFromName('Home.xml');
        $zip->close();
        if (!is_string($xmlContent) || $xmlContent === '') {
            throw new RuntimeException("Home.xml not found inside '{$safeId}.sh3x'.");
        }

        return $this->parseHomeXml($safeId, $xmlContent);
    }

    /**
     * Parse SweetHome3D Home.xml (cm) into canonical HomeSpec JSON (meters).
     */
    public function parseHomeXml(string $homeId, string $xmlContent): array
    {
        $dom = new DOMDocument();
        $prev = libxml_use_internal_errors(true);
        $ok = $dom->loadXML($xmlContent, LIBXML_NONET);
        libxml_clear_errors();
        libxml_use_internal_errors($prev);
        if (!$ok || !$dom->documentElement) {
            throw new RuntimeException('Invalid Home.xml syntax.');
        }

        $root = $dom->documentElement;
        $wallHeightM = $root->hasAttribute('wallHeight')
            ? round(((float)$root->getAttribute('wallHeight')) / 100.0, 3)
            : self::DEFAULT_WALL_HEIGHT_M;

        $levels = [];
        foreach ($root->getElementsByTagName('level') as $lvl) {
            $levels[] = [
                'id' => $lvl->getAttribute('id') ?: ('level_' . count($levels)),
                'name' => $lvl->getAttribute('name') ?: 'Ground Floor',
                'elevation' => round(((float)$lvl->getAttribute('elevation')) / 100.0, 3),
                'floorThickness' => round(((float)($lvl->getAttribute('floorThickness') ?: 12)) / 100.0, 3),
                'height' => round(((float)($lvl->getAttribute('height') ?: ($wallHeightM * 100))) / 100.0, 3),
            ];
        }

        $walls = [];
        foreach ($root->getElementsByTagName('wall') as $w) {
            $walls[] = [
                'id' => $w->getAttribute('id') ?: ('wall_' . count($walls)),
                'x1' => round(((float)$w->getAttribute('xStart')) / 100.0, 3),
                'y1' => round(((float)$w->getAttribute('yStart')) / 100.0, 3),
                'x2' => round(((float)$w->getAttribute('xEnd')) / 100.0, 3),
                'y2' => round(((float)$w->getAttribute('yEnd')) / 100.0, 3),
                'thickness' => round(((float)($w->getAttribute('thickness') ?: 12)) / 100.0, 3),
                'height' => $w->hasAttribute('height') ? round(((float)$w->getAttribute('height')) / 100.0, 3) : $wallHeightM,
                'levelId' => $w->getAttribute('level') ?: null,
            ];
        }

        $rooms = [];
        foreach ($root->getElementsByTagName('room') as $r) {
            $pts = [];
            foreach ($r->childNodes as $child) {
                if ($child instanceof DOMElement && $child->tagName === 'point') {
                    $pts[] = [
                        round(((float)$child->getAttribute('x')) / 100.0, 3),
                        round(((float)$child->getAttribute('y')) / 100.0, 3),
                    ];
                }
            }
            $rooms[] = [
                'id' => $r->getAttribute('id') ?: ('room_' . count($rooms)),
                'name' => $r->getAttribute('name') ?: ('Room ' . (count($rooms) + 1)),
                'points' => $pts,
                'levelId' => $r->getAttribute('level') ?: null,
            ];
        }

        $items = [];
        $openings = [];
        foreach (['pieceOfFurniture', 'doorOrWindow'] as $tag) {
            foreach ($root->getElementsByTagName($tag) as $el) {
                $props = [];
                foreach ($el->childNodes as $child) {
                    if ($child instanceof DOMElement && $child->tagName === 'property') {
                        $props[$child->getAttribute('name')] = $child->getAttribute('value');
                    }
                }
                $catalogId = $el->getAttribute('catalogId') ?: ($props['catalogId'] ?? '');
                $angleRad = (float)($el->getAttribute('angle') ?: 0);
                $entry = [
                    'id' => $el->getAttribute('id') ?: ('item_' . (count($items) + count($openings))),
                    'catalogId' => $catalogId,
                    'name' => $el->getAttribute('name') ?: $catalogId,
                    'x' => round(((float)$el->getAttribute('x')) / 100.0, 3),
                    'y' => round(((float)$el->getAttribute('y')) / 100.0, 3),
                    'elevation' => round(((float)($el->getAttribute('elevation') ?: 0)) / 100.0, 3),
                    'angleDeg' => round(rad2deg($angleRad), 1),
                    'width' => $el->hasAttribute('width') ? round(((float)$el->getAttribute('width')) / 100.0, 3) : null,
                    'depth' => $el->hasAttribute('depth') ? round(((float)$el->getAttribute('depth')) / 100.0, 3) : null,
                    'height' => $el->hasAttribute('height') ? round(((float)$el->getAttribute('height')) / 100.0, 3) : null,
                    'levelId' => $el->getAttribute('level') ?: null,
                    'haEntityId' => $props['haEntityId'] ?? null,
                    'illuminanceEntityId' => $props['illuminanceEntityId'] ?? null,
                    'batteryEntityId' => $props['batteryEntityId'] ?? null,
                    'controlsEntityId' => $props['controlsEntityId'] ?? null,
                    'switchType' => $props['switchType'] ?? null,
                ];
                if ($tag === 'doorOrWindow') {
                    $openings[] = $entry;
                } else {
                    $items[] = $entry;
                }
            }
        }

        return [
            'version' => 1,
            'name' => $root->getAttribute('name') ?: $homeId,
            'wallHeight' => $wallHeightM,
            'levels' => $levels,
            'rooms' => $rooms,
            'walls' => $walls,
            'openings' => $openings,
            'items' => $items,
        ];
    }

    /**
     * Compile canonical HomeSpec JSON (meters) into a valid `.sh3x` ZIP archive
     * with deduplicated relative model/icon entries + `.homespec.json` sidecar.
     */
    public function writeHomeSpec(string $homeId, array $spec): array
    {
        $safeId = path_guard_validate_home_id($homeId);
        $validation = $this->validateSpec($spec);
        if (!$validation['valid']) {
            throw new InvalidArgumentException('Invalid HomeSpec: ' . implode('; ', $validation['errors']));
        }

        $wallHeightM = isset($spec['wallHeight']) && is_numeric($spec['wallHeight'])
            ? max(1.5, min(6.0, (float)$spec['wallHeight']))
            : self::DEFAULT_WALL_HEIGHT_M;

        $dom = new DOMDocument('1.0', 'UTF-8');
        $dom->formatOutput = true;

        $homeEl = $dom->createElement('home');
        $homeEl->setAttribute('version', '7');
        $homeEl->setAttribute('name', (string)($spec['name'] ?? $safeId));
        $homeEl->setAttribute('wallHeight', self::fmt($wallHeightM * 100.0));
        $dom->appendChild($homeEl);

        // Levels
        $levels = is_array($spec['levels'] ?? null) ? $spec['levels'] : [];
        foreach ($levels as $idx => $lvl) {
            if (!is_array($lvl)) {
                continue;
            }
            $lvlEl = $dom->createElement('level');
            $lvlEl->setAttribute('id', (string)($lvl['id'] ?? "level_{$idx}"));
            $lvlEl->setAttribute('name', (string)($lvl['name'] ?? "Level {$idx}"));
            $lvlEl->setAttribute('elevation', self::fmt(((float)($lvl['elevation'] ?? 0)) * 100.0));
            $lvlEl->setAttribute('floorThickness', self::fmt(((float)($lvl['floorThickness'] ?? 0.12)) * 100.0));
            $lvlEl->setAttribute('height', self::fmt(((float)($lvl['height'] ?? $wallHeightM)) * 100.0));
            $homeEl->appendChild($lvlEl);
        }

        // Walls (index by ID for openings + wall join linking)
        $walls = is_array($spec['walls'] ?? null) ? $spec['walls'] : [];
        $wallsById = [];
        foreach ($walls as $idx => $w) {
            if (!is_array($w)) {
                continue;
            }
            $wid = (string)($w['id'] ?? "wall_{$idx}");
            $w['id'] = $wid;
            $wallsById[$wid] = $w;
        }

        // Build start/end join lookup (endpoints within 15cm)
        $wallList = array_values($wallsById);
        foreach ($wallList as $w) {
            $wEl = $dom->createElement('wall');
            $wEl->setAttribute('id', $w['id']);
            if (!empty($w['levelId'])) {
                $wEl->setAttribute('level', (string)$w['levelId']);
            }
            $wEl->setAttribute('xStart', self::fmt(((float)$w['x1']) * 100.0));
            $wEl->setAttribute('yStart', self::fmt(((float)$w['y1']) * 100.0));
            $wEl->setAttribute('xEnd', self::fmt(((float)$w['x2']) * 100.0));
            $wEl->setAttribute('yEnd', self::fmt(((float)$w['y2']) * 100.0));
            $wEl->setAttribute('thickness', self::fmt(((float)($w['thickness'] ?? self::DEFAULT_WALL_THICKNESS_M)) * 100.0));
            $wEl->setAttribute('height', self::fmt(((float)($w['height'] ?? $wallHeightM)) * 100.0));

            // Find joined neighbor walls at start/end
            foreach ($wallList as $other) {
                if ($other['id'] === $w['id']) {
                    continue;
                }
                if (!$wEl->hasAttribute('wallAtStart') && (
                    hypot((float)$w['x1'] - (float)$other['x1'], (float)$w['y1'] - (float)$other['y1']) <= 0.15 ||
                    hypot((float)$w['x1'] - (float)$other['x2'], (float)$w['y1'] - (float)$other['y2']) <= 0.15
                )) {
                    $wEl->setAttribute('wallAtStart', $other['id']);
                }
                if (!$wEl->hasAttribute('wallAtEnd') && (
                    hypot((float)$w['x2'] - (float)$other['x1'], (float)$w['y2'] - (float)$other['y1']) <= 0.15 ||
                    hypot((float)$w['x2'] - (float)$other['x2'], (float)$w['y2'] - (float)$other['y2']) <= 0.15
                )) {
                    $wEl->setAttribute('wallAtEnd', $other['id']);
                }
            }
            $homeEl->appendChild($wEl);
        }

        // Rooms
        $rooms = is_array($spec['rooms'] ?? null) ? $spec['rooms'] : [];
        foreach ($rooms as $idx => $r) {
            if (!is_array($r) || !is_array($r['points'] ?? null) || count($r['points']) < 3) {
                continue;
            }
            $rEl = $dom->createElement('room');
            $rEl->setAttribute('id', (string)($r['id'] ?? "room_{$idx}"));
            $rEl->setAttribute('name', (string)($r['name'] ?? 'Room ' . ($idx + 1)));
            if (!empty($r['levelId'])) {
                $rEl->setAttribute('level', (string)$r['levelId']);
            }
            foreach ($r['points'] as $pt) {
                if (!is_array($pt) || count($pt) < 2) {
                    continue;
                }
                $ptEl = $dom->createElement('point');
                $ptEl->setAttribute('x', self::fmt(((float)$pt[0]) * 100.0));
                $ptEl->setAttribute('y', self::fmt(((float)$pt[1]) * 100.0));
                $rEl->appendChild($ptEl);
            }
            $homeEl->appendChild($rEl);
        }

        // Track unique catalog assets to deduplicate inside .sh3x ZIP
        $embeddedModels = []; // catalogModelSpec => ['relObjPath' => ..., 'zipPath' => ..., 'slug' => ...]
        $embeddedIcons = [];  // iconRelPath => ['relIconPath' => ..., 'absIconPath' => ...]

        $appendPiece = function (array $entry, bool $isOpening) use ($dom, $homeEl, $wallsById, &$embeddedModels, &$embeddedIcons): void {
            $cid = (string)($entry['catalogId'] ?? '');
            $cat = $this->catalogById[$cid] ?? null;
            $tag = ($isOpening || ($cat && $cat['doorOrWindow'])) ? 'doorOrWindow' : 'pieceOfFurniture';
            $el = $dom->createElement($tag);

            $el->setAttribute('id', (string)($entry['id'] ?? ($tag . '_' . bin2hex(random_bytes(3)))));
            if ($cid !== '') {
                $el->setAttribute('catalogId', $cid);
            }
            $el->setAttribute('name', (string)($entry['name'] ?? ($cat['name'] ?? $cid)));
            if (!empty($entry['levelId'])) {
                $el->setAttribute('level', (string)$entry['levelId']);
            }
            if ($cat && $cat['creator'] !== '') {
                $el->setAttribute('creator', $cat['creator']);
            } elseif (str_starts_with($cid, 'ha_')) {
                $el->setAttribute('creator', 'HA');
            }

            // Compute coordinates & angle (deterministically project openings onto host wall if wallId+offset specified)
            $xM = (float)($entry['x'] ?? 0);
            $yM = (float)($entry['y'] ?? 0);
            $angleDeg = (float)($entry['angleDeg'] ?? 0);
            if ($isOpening && !empty($entry['wallId']) && isset($wallsById[$entry['wallId']])) {
                $w = $wallsById[$entry['wallId']];
                $dx = (float)$w['x2'] - (float)$w['x1'];
                $dy = (float)$w['y2'] - (float)$w['y1'];
                $len = hypot($dx, $dy);
                if ($len > 1e-4) {
                    $t = isset($entry['offset']) && is_numeric($entry['offset'])
                        ? max(0.05, min(0.95, (float)$entry['offset']))
                        : 0.5;
                    $xM = (float)$w['x1'] + $dx * $t;
                    $yM = (float)$w['y1'] + $dy * $t;
                    $angleDeg = rad2deg(atan2($dy, $dx));
                }
            }

            $widthCm = isset($entry['width']) && is_numeric($entry['width']) ? ((float)$entry['width'] * 100.0) : ($cat['widthCm'] ?? 50.0);
            $depthCm = isset($entry['depth']) && is_numeric($entry['depth']) ? ((float)$entry['depth'] * 100.0) : ($cat['depthCm'] ?? 50.0);
            $heightCm = isset($entry['height']) && is_numeric($entry['height']) ? ((float)$entry['height'] * 100.0) : ($cat['heightCm'] ?? 50.0);
            $elevCm = isset($entry['elevation']) && is_numeric($entry['elevation']) ? ((float)$entry['elevation'] * 100.0) : ($cat['elevationCm'] ?? 0.0);

            $el->setAttribute('x', self::fmt($xM * 100.0));
            $el->setAttribute('y', self::fmt($yM * 100.0));
            $el->setAttribute('elevation', self::fmt($elevCm));
            $el->setAttribute('width', self::fmt($widthCm));
            $el->setAttribute('depth', self::fmt($depthCm));
            $el->setAttribute('height', self::fmt($heightCm));
            $el->setAttribute('angle', self::fmt(deg2rad($angleDeg)));
            $el->setAttribute('movable', ($cat['movable'] ?? true) ? 'true' : 'false');
            if ($cat && !empty($cat['modelRotation'])) {
                $el->setAttribute('modelRotation', $cat['modelRotation']);
            }
            if ($tag === 'doorOrWindow') {
                $el->setAttribute('boundToWall', 'true');
                if (!empty($cat['cutOutShape'])) {
                    $el->setAttribute('cutOutShape', $cat['cutOutShape']);
                }
                if ($cat && $cat['wallThicknessRatio'] !== null) {
                    $el->setAttribute('wallThickness', self::fmt((float)$cat['wallThicknessRatio']));
                }
                if ($cat && $cat['wallDistanceRatio'] !== null) {
                    $el->setAttribute('wallDistance', self::fmt((float)$cat['wallDistanceRatio']));
                }
            }

            // Register deduplicated relative model & icon entries
            if ($cat && $cat['model'] !== '') {
                $relModel = $this->registerModelAsset($cat['model'], $embeddedModels);
                if ($relModel !== null) {
                    $el->setAttribute('model', $relModel);
                }
            }
            if ($cat && $cat['icon'] !== '') {
                $relIcon = $this->registerIconAsset($cat['icon'], $embeddedIcons);
                if ($relIcon !== null) {
                    $el->setAttribute('icon', $relIcon);
                }
            }

            // Attach HA properties
            $props = [];
            if ($cid !== '' && str_starts_with($cid, 'ha_')) {
                $props['catalogId'] = $cid;
            }
            if (!empty($entry['haEntityId'])) {
                $props['haEntityId'] = (string)$entry['haEntityId'];
            }
            if (!empty($entry['illuminanceEntityId'])) {
                $props['illuminanceEntityId'] = (string)$entry['illuminanceEntityId'];
            }
            if (!empty($entry['batteryEntityId'])) {
                $props['batteryEntityId'] = (string)$entry['batteryEntityId'];
            }
            if (!empty($entry['controlsEntityId'])) {
                $props['controlsEntityId'] = (string)$entry['controlsEntityId'];
            }
            if (!empty($entry['switchType'])) {
                $props['switchType'] = (string)$entry['switchType'];
            }
            if (!empty($entry['displaySuffix'])) {
                $props['displaySuffix'] = (string)$entry['displaySuffix'];
            }
            foreach ($props as $pk => $pv) {
                $pEl = $dom->createElement('property');
                $pEl->setAttribute('name', $pk);
                $pEl->setAttribute('value', $pv);
                $el->appendChild($pEl);
            }

            $homeEl->appendChild($el);
        };

        foreach (($spec['openings'] ?? []) as $o) {
            if (is_array($o)) {
                $appendPiece($o, true);
            }
        }
        foreach (($spec['items'] ?? []) as $it) {
            if (is_array($it)) {
                $appendPiece($it, false);
            }
        }

        // Write `.sh3x` ZIP atomically
        $sh3xFile = path_guard_resolve_home_file($safeId, '.sh3x', true);
        $tmpZip = $sh3xFile . '.tmp.' . bin2hex(random_bytes(4));
        $zip = new ZipArchive();
        if ($zip->open($tmpZip, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
            throw new RuntimeException('Failed to create temporary .sh3x archive');
        }

        $zip->addFromString('Home.xml', (string)$dom->saveXML());

        // Embed deduplicated model files (preserving nested paths inside catalog ZIPs)
        $embeddedAssetCount = 0;
        foreach ($embeddedModels as $mInfo) {
            if (!empty($mInfo['zipPath']) && is_file($mInfo['zipPath'])) {
                $srcZip = new ZipArchive();
                if ($srcZip->open($mInfo['zipPath']) === true) {
                    for ($i = 0; $i < $srcZip->numFiles; $i++) {
                        $entryName = $srcZip->getNameIndex($i);
                        if (!is_string($entryName) || str_ends_with($entryName, '/')) {
                            continue;
                        }
                        $cleanEntry = ltrim(str_replace('\\', '/', $entryName), '/');
                        if (str_contains($cleanEntry, '..')) {
                            continue;
                        }
                        $content = $srcZip->getFromIndex($i);
                        if (is_string($content)) {
                            $zip->addFromString($mInfo['prefix'] . '/' . $cleanEntry, $content);
                            $embeddedAssetCount++;
                        }
                    }
                    $srcZip->close();
                }
            }
        }

        // Embed deduplicated icon files
        foreach ($embeddedIcons as $iInfo) {
            if (is_file($iInfo['absIconPath'])) {
                $zip->addFile($iInfo['absIconPath'], $iInfo['relIconPath']);
                $embeddedAssetCount++;
            }
        }

        $zip->close();

        if (!@rename($tmpZip, $sh3xFile)) {
            @unlink($tmpZip);
            throw new RuntimeException('Failed to finalize .sh3x file');
        }

        // Persist lossless `.homespec.json` sidecar
        $sidecar = path_guard_resolve_home_file($safeId, '.homespec.json', true);
        file_put_contents($sidecar, json_encode($spec, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

        return [
            'ok' => true,
            'homeId' => $safeId,
            'file' => basename($sh3xFile),
            'sizeBytes' => (int)@filesize($sh3xFile),
            'uniqueModelsEmbedded' => count($embeddedModels),
            'uniqueIconsEmbedded' => count($embeddedIcons),
            'embeddedEntries' => $embeddedAssetCount,
            'warnings' => $validation['warnings'],
            'needsBrowserExport' => true,
            'message' => 'Home .sh3x written successfully. Open the home in HASweetHome3D and click "Export for Unity" to generate geometry for the 3D Visualizer.',
        ];
    }

    private function registerModelAsset(string $modelSpec, array &$embeddedModels): ?string
    {
        if (isset($embeddedModels[$modelSpec])) {
            return $embeddedModels[$modelSpec]['relObjPath'];
        }
        // Catalog format: "lib/resources/models/ha-air-conditioner.zip!/temp-ha-air-conditioner/ha-air-conditioner.obj"
        $parts = explode('!/', $modelSpec, 2);
        if (count($parts) === 2) {
            $zipRel = ltrim($parts[0], '/');
            $innerObj = ltrim($parts[1], '/');
            $absZip = $this->wwwDir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $zipRel);
            $slug = pathinfo($zipRel, PATHINFO_FILENAME);
            $prefix = 'models/' . $slug;
            $relObjPath = $prefix . '/' . $innerObj;
            if (is_file($absZip)) {
                $embeddedModels[$modelSpec] = [
                    'zipPath' => $absZip,
                    'prefix' => $prefix,
                    'relObjPath' => $relObjPath,
                ];
                return $relObjPath;
            }
        }
        return null;
    }

    private function registerIconAsset(string $iconSpec, array &$embeddedIcons): ?string
    {
        if (isset($embeddedIcons[$iconSpec])) {
            return $embeddedIcons[$iconSpec]['relIconPath'];
        }
        $clean = ltrim($iconSpec, '/');
        $abs = $this->wwwDir . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $clean);
        if (!is_file($abs)) {
            return null;
        }
        $relIcon = 'icons/' . basename($clean);
        $embeddedIcons[$iconSpec] = [
            'absIconPath' => $abs,
            'relIconPath' => $relIcon,
        ];
        return $relIcon;
    }

    /**
     * Apply HomePatch operations onto an existing HomeSpec.
     */
    public function applyPatch(array $spec, array $ops): array
    {
        $spec['rooms'] = is_array($spec['rooms'] ?? null) ? array_values($spec['rooms']) : [];
        $spec['walls'] = is_array($spec['walls'] ?? null) ? array_values($spec['walls']) : [];
        $spec['openings'] = is_array($spec['openings'] ?? null) ? array_values($spec['openings']) : [];
        $spec['items'] = is_array($spec['items'] ?? null) ? array_values($spec['items']) : [];

        foreach ($ops as $op) {
            if (!is_array($op) || empty($op['op'])) {
                continue;
            }
            $type = (string)$op['op'];
            switch ($type) {
                case 'add_room':
                    if (is_array($op['room'] ?? null)) {
                        $spec['rooms'][] = $op['room'];
                    }
                    break;
                case 'update_room':
                    $id = (string)($op['id'] ?? ($op['room']['id'] ?? ''));
                    foreach ($spec['rooms'] as $i => $r) {
                        if (($r['id'] ?? '') === $id) {
                            $spec['rooms'][$i] = array_merge($r, is_array($op['room'] ?? null) ? $op['room'] : $op);
                        }
                    }
                    break;
                case 'remove_room':
                    $id = (string)($op['id'] ?? '');
                    $spec['rooms'] = array_values(array_filter($spec['rooms'], static fn($r) => ($r['id'] ?? '') !== $id));
                    break;
                case 'add_wall':
                    if (is_array($op['wall'] ?? null)) {
                        $spec['walls'][] = $op['wall'];
                    }
                    break;
                case 'update_wall':
                    $id = (string)($op['id'] ?? ($op['wall']['id'] ?? ''));
                    foreach ($spec['walls'] as $i => $w) {
                        if (($w['id'] ?? '') === $id) {
                            $spec['walls'][$i] = array_merge($w, is_array($op['wall'] ?? null) ? $op['wall'] : $op);
                        }
                    }
                    break;
                case 'remove_wall':
                    $id = (string)($op['id'] ?? '');
                    $spec['walls'] = array_values(array_filter($spec['walls'], static fn($w) => ($w['id'] ?? '') !== $id));
                    break;
                case 'add_opening':
                    if (is_array($op['opening'] ?? null)) {
                        $spec['openings'][] = $op['opening'];
                    }
                    break;
                case 'add_item':
                    if (is_array($op['item'] ?? null)) {
                        $spec['items'][] = $op['item'];
                    }
                    break;
                case 'update_item':
                    $id = (string)($op['id'] ?? ($op['item']['id'] ?? ''));
                    foreach ($spec['items'] as $i => $it) {
                        if (($it['id'] ?? '') === $id) {
                            $spec['items'][$i] = array_merge($it, is_array($op['item'] ?? null) ? $op['item'] : $op);
                        }
                    }
                    break;
                case 'remove_item':
                    $id = (string)($op['id'] ?? '');
                    $spec['items'] = array_values(array_filter($spec['items'], static fn($it) => ($it['id'] ?? '') !== $id));
                    break;
                case 'bind_ha_entity':
                    $id = (string)($op['itemId'] ?? $op['id'] ?? '');
                    foreach ($spec['items'] as $i => $it) {
                        if (($it['id'] ?? '') === $id) {
                            if (isset($op['haEntityId'])) {
                                $spec['items'][$i]['haEntityId'] = (string)$op['haEntityId'];
                            }
                            if (isset($op['controlsEntityId'])) {
                                $spec['items'][$i]['controlsEntityId'] = (string)$op['controlsEntityId'];
                            }
                            if (isset($op['switchType'])) {
                                $spec['items'][$i]['switchType'] = (string)$op['switchType'];
                            }
                        }
                    }
                    break;
            }
        }

        return $spec;
    }

    private static function fmt(float $val): string
    {
        if (abs($val) < 1e-6) {
            return '0';
        }
        return rtrim(rtrim(number_format($val, 3, '.', ''), '0'), '.');
    }
}
