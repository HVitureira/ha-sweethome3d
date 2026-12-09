<?php
/**
 * homeSnapshot.php
 *
 * Manages pre-apply safety snapshots of `.sh3x` home files in
 * `<dataDir>/.snapshots/<homeId>/` (rolling max 10).
 *
 * Endpoints:
 *   GET  ?action=list&home=<id>
 *   POST ?action=create&home=<id>
 *   POST ?action=restore&home=<id>&snapshot=<filename.sh3x>
 */

require_once __DIR__ . '/lib/PathGuard.php';

const HOME_SNAPSHOT_MAX_KEEP = 10;

function home_snapshot_list(string $homeId): array
{
    $dir = path_guard_snapshots_dir($homeId, false);
    if (!is_dir($dir)) {
        return [];
    }
    $files = @scandir($dir) ?: [];
    $items = [];
    foreach ($files as $f) {
        if ($f === '.' || $f === '..' || !str_ends_with($f, '.sh3x')) {
            continue;
        }
        $full = $dir . DIRECTORY_SEPARATOR . $f;
        if (!is_file($full)) {
            continue;
        }
        $items[] = [
            'name' => $f,
            'size' => (int)@filesize($full),
            'createdAt' => gmdate('c', (int)@filemtime($full)),
            'mtime' => (int)@filemtime($full),
        ];
    }
    usort($items, static fn($a, $b) => strcmp($b['name'], $a['name']));
    return $items;
}

function home_snapshot_create(string $homeId, string $label = 'auto'): array
{
    $homeFile = path_guard_resolve_home_file($homeId, '.sh3x', false);
    if (!is_file($homeFile)) {
        return ['ok' => true, 'created' => false, 'reason' => 'no_existing_home_file', 'snapshot' => null];
    }

    $dir = path_guard_snapshots_dir($homeId, true);
    $safeLabel = preg_replace('/[^A-Za-z0-9_-]/', '', $label) ?: 'auto';
    $safeLabel = substr($safeLabel, 0, 24);
    $stamp = gmdate('Ymd-His') . '-' . substr(bin2hex(random_bytes(2)), 0, 4);
    $snapName = "{$stamp}-{$safeLabel}.sh3x";
    $target = $dir . DIRECTORY_SEPARATOR . $snapName;

    if (!@copy($homeFile, $target)) {
        throw new RuntimeException('Failed to create snapshot copy');
    }

    // Also copy .homespec.json sidecar if present
    $specFile = path_guard_resolve_home_file($homeId, '.homespec.json', false);
    if (is_file($specFile)) {
        @copy($specFile, $dir . DIRECTORY_SEPARATOR . "{$stamp}-{$safeLabel}.homespec.json");
    }

    // Prune rolling snapshots beyond max
    $all = home_snapshot_list($homeId);
    if (count($all) > HOME_SNAPSHOT_MAX_KEEP) {
        $toDrop = array_slice($all, HOME_SNAPSHOT_MAX_KEEP);
        foreach ($toDrop as $old) {
            @unlink($dir . DIRECTORY_SEPARATOR . $old['name']);
            $oldSpec = preg_replace('/\.sh3x$/', '.homespec.json', $old['name']);
            if ($oldSpec) {
                @unlink($dir . DIRECTORY_SEPARATOR . $oldSpec);
            }
        }
    }

    return [
        'ok' => true,
        'created' => true,
        'snapshot' => [
            'name' => $snapName,
            'size' => (int)@filesize($target),
            'createdAt' => gmdate('c', (int)@filemtime($target)),
        ],
    ];
}

function home_snapshot_restore(string $homeId, string $snapshotName): array
{
    $snapFile = path_guard_resolve_snapshot_file($homeId, $snapshotName);
    if (!is_file($snapFile)) {
        throw new PathGuardException('Snapshot not found');
    }

    $homeFile = path_guard_resolve_home_file($homeId, '.sh3x', true);
    $tmp = $homeFile . '.restore.' . bin2hex(random_bytes(4));
    if (!@copy($snapFile, $tmp) || !@rename($tmp, $homeFile)) {
        @unlink($tmp);
        throw new RuntimeException('Failed to restore snapshot');
    }

    $snapSpec = preg_replace('/\.sh3x$/', '.homespec.json', $snapFile);
    $specTarget = path_guard_resolve_home_file($homeId, '.homespec.json', true);
    if (is_string($snapSpec) && is_file($snapSpec)) {
        @copy($snapSpec, $specTarget);
    } elseif (is_file($specTarget)) {
        // Remove stale sidecar so subsequent readHomeSpec() parses the restored .sh3x
        @unlink($specTarget);
    }

    return ['ok' => true, 'restored' => $snapshotName, 'home' => $homeId];
}

if (basename((string)($_SERVER['SCRIPT_FILENAME'] ?? '')) === 'homeSnapshot.php') {
    header('Content-Type: application/json');
    $action = (string)($_GET['action'] ?? ($_SERVER['REQUEST_METHOD'] === 'GET' ? 'list' : 'create'));
    $homeId = (string)($_GET['home'] ?? '');

    if ($homeId === '') {
        http_response_code(400);
        echo json_encode(['ok' => false, 'error' => 'Missing home parameter']);
        exit;
    }

    try {
        if ($action === 'list') {
            echo json_encode(['ok' => true, 'home' => path_guard_validate_home_id($homeId), 'snapshots' => home_snapshot_list($homeId)]);
        } elseif ($action === 'create') {
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
                http_response_code(405);
                echo json_encode(['ok' => false, 'error' => 'POST required']);
                exit;
            }
            $label = (string)($_GET['label'] ?? 'ai-apply');
            echo json_encode(home_snapshot_create($homeId, $label));
        } elseif ($action === 'restore') {
            if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
                http_response_code(405);
                echo json_encode(['ok' => false, 'error' => 'POST required']);
                exit;
            }
            $snapshot = (string)($_GET['snapshot'] ?? '');
            echo json_encode(home_snapshot_restore($homeId, $snapshot));
        } else {
            http_response_code(400);
            echo json_encode(['ok' => false, 'error' => 'Unknown action']);
        }
    } catch (PathGuardException $e) {
        http_response_code(400);
        echo json_encode(['ok' => false, 'error' => $e->getMessage()]);
    } catch (Throwable $e) {
        http_response_code(500);
        echo json_encode(['ok' => false, 'error' => $e->getMessage()]);
    }
}
