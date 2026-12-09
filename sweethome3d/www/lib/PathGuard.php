<?php
/**
 * PathGuard.php
 *
 * Shared path-containment helper for SweetHome3D PHP endpoints.
 * Ensures public file operations stay strictly inside the canonical data
 * directory and cannot access dotfiles or hidden directories (such as
 * .snapshots/) or traverse outside via .. or symlinks.
 */

class PathGuardException extends InvalidArgumentException
{
}

/**
 * Resolve the canonical homes data directory.
 * Uses /data/homes in HAOS add-on mode, falling back to <www>/data in local Docker.
 */
function path_guard_data_dir(bool $create = false): string
{
    $override = getenv('SH3D_DATA_DIR');
    if (is_string($override) && $override !== '') {
        $dir = $override;
    } elseif (is_dir('/data/homes')) {
        $dir = '/data/homes';
    } else {
        $dir = dirname(__DIR__) . DIRECTORY_SEPARATOR . 'data';
    }

    if (!is_dir($dir)) {
        if (!$create || !@mkdir($dir, 0755, true)) {
            throw new RuntimeException('Data directory unavailable');
        }
    }

    $real = realpath($dir);
    if ($real === false) {
        throw new RuntimeException('Data directory unavailable');
    }
    return $real;
}

/**
 * Validate a relative path for public endpoints (readData/writeData/deleteHome).
 * Rejects null bytes, leading slashes, empty segments, '.', '..', and any
 * dot-prefixed hidden segment (e.g. .snapshots, .htaccess).
 *
 * @return string Absolute normalized path guaranteed to reside inside $realDataDir.
 */
function path_guard_resolve_public(string $rawPath, bool $createParent = false): string
{
    if ($rawPath === '' || str_contains($rawPath, "\0")) {
        throw new PathGuardException('Missing or invalid path parameter');
    }

    $normalized = str_replace('\\', '/', $rawPath);
    if (str_starts_with($normalized, '/')) {
        throw new PathGuardException('Absolute paths are not allowed');
    }

    $segments = explode('/', $normalized);
    foreach ($segments as $segment) {
        if ($segment === '' || $segment === '.' || $segment === '..' || str_starts_with($segment, '.')) {
            throw new PathGuardException('Invalid or hidden path segment');
        }
        if (preg_match('/[\x00-\x1F\x7F]/', $segment)) {
            throw new PathGuardException('Control characters not allowed in path');
        }
    }

    $realDataDir = path_guard_data_dir($createParent);
    $target = $realDataDir . DIRECTORY_SEPARATOR . implode(DIRECTORY_SEPARATOR, $segments);
    $parentDir = dirname($target);

    if (!is_dir($parentDir)) {
        if ($createParent) {
            if (!@mkdir($parentDir, 0755, true)) {
                throw new RuntimeException('Failed to create target directory');
            }
        } else {
            // Walk up to deepest existing ancestor to ensure no symlink escape
            $ancestor = $parentDir;
            while (!file_exists($ancestor) && dirname($ancestor) !== $ancestor) {
                $ancestor = dirname($ancestor);
            }
            $realAncestor = realpath($ancestor);
            if ($realAncestor === false || !path_guard_is_within($realAncestor, $realDataDir)) {
                throw new PathGuardException('Path escapes data directory');
            }
            return $target;
        }
    }

    $realParent = realpath($parentDir);
    if ($realParent === false || !path_guard_is_within($realParent, $realDataDir)) {
        throw new PathGuardException('Path escapes data directory');
    }

    if (file_exists($target)) {
        $realTarget = realpath($target);
        if ($realTarget === false || !path_guard_is_within($realTarget, $realDataDir)) {
            throw new PathGuardException('Target path escapes data directory');
        }
        return $realTarget;
    }

    return $realParent . DIRECTORY_SEPARATOR . basename($target);
}

/**
 * Validate a home identifier (single filename stem without extension).
 */
function path_guard_validate_home_id(string $homeId): string
{
    $trimmed = trim($homeId);
    if (
        $trimmed === '' ||
        strlen($trimmed) > 180 ||
        str_contains($trimmed, "\0") ||
        str_contains($trimmed, '/') ||
        str_contains($trimmed, '\\') ||
        str_contains($trimmed, '..') ||
        str_starts_with($trimmed, '.') ||
        preg_match('/[\x00-\x1F\x7F]/', $trimmed)
    ) {
        throw new PathGuardException('Invalid home identifier');
    }
    return $trimmed;
}

/**
 * Resolve a home file (e.g. <homeId>.sh3x, <homeId>_devices.json) safely inside dataDir.
 */
function path_guard_resolve_home_file(string $homeId, string $suffix = '.sh3x', bool $createParent = false): string
{
    $safeId = path_guard_validate_home_id($homeId);
    return path_guard_resolve_public($safeId . $suffix, $createParent);
}

/**
 * Internal helper for homeSnapshot.php / mcp.php to resolve $dataDir/.snapshots/<homeId>.
 */
function path_guard_snapshots_dir(string $homeId, bool $create = false): string
{
    $safeId = path_guard_validate_home_id($homeId);
    $realDataDir = path_guard_data_dir($create);
    $snapshotsRoot = $realDataDir . DIRECTORY_SEPARATOR . '.snapshots';
    if (!is_dir($snapshotsRoot)) {
        if ($create) {
            if (!@mkdir($snapshotsRoot, 0755, true)) {
                throw new RuntimeException('Failed to create snapshots root directory');
            }
        } else {
            return $snapshotsRoot . DIRECTORY_SEPARATOR . $safeId;
        }
    }
    $realRoot = realpath($snapshotsRoot);
    if ($realRoot === false || !path_guard_is_within($realRoot, $realDataDir)) {
        throw new PathGuardException('Snapshots directory escapes data directory');
    }

    $homeSnapDir = $realRoot . DIRECTORY_SEPARATOR . $safeId;
    if (!is_dir($homeSnapDir) && $create) {
        if (!@mkdir($homeSnapDir, 0755, true)) {
            throw new RuntimeException('Failed to create home snapshots directory');
        }
    }
    if (is_dir($homeSnapDir)) {
        $realHomeSnap = realpath($homeSnapDir);
        if ($realHomeSnap === false || !path_guard_is_within($realHomeSnap, $realRoot)) {
            throw new PathGuardException('Home snapshot directory escapes snapshots root');
        }
        return $realHomeSnap;
    }

    return $homeSnapDir;
}

/**
 * Resolve a specific snapshot file name inside a home's snapshots directory.
 */
function path_guard_resolve_snapshot_file(string $homeId, string $snapshotName): string
{
    if (
        $snapshotName === '' ||
        str_starts_with($snapshotName, '.') ||
        str_contains($snapshotName, '..') ||
        !preg_match('/^[A-Za-z0-9._-]+\.sh3x$/', $snapshotName)
    ) {
        throw new PathGuardException('Invalid snapshot file name');
    }
    $dir = path_guard_snapshots_dir($homeId, false);
    $target = $dir . DIRECTORY_SEPARATOR . $snapshotName;
    if (file_exists($target)) {
        $realDir = realpath($dir);
        $realTarget = realpath($target);
        if ($realDir === false || $realTarget === false || !path_guard_is_within($realTarget, $realDir)) {
            throw new PathGuardException('Snapshot path escapes snapshots directory');
        }
        return $realTarget;
    }
    return $target;
}

/**
 * True if $candidate is equal to $base or strictly inside $base.
 */
function path_guard_is_within(string $candidate, string $base): bool
{
    $normCandidate = rtrim($candidate, DIRECTORY_SEPARATOR);
    $normBase = rtrim($base, DIRECTORY_SEPARATOR);
    return $normCandidate === $normBase || str_starts_with($normCandidate, $normBase . DIRECTORY_SEPARATOR);
}
