<?php
// CLI-only entry point: idempotently registers the custom sidebar icon module
// as a Lovelace resource via the Core WebSocket API. Invoked from
// rootfs/etc/cont-init.d/00-sweethome3d.sh at container startup.
//
// Exit codes:
//   0 = success (prints 'created', 'updated', or 'unchanged')
//   2 = transient transport/handshake error (safe for caller to retry)
//   1 = non-transient error (usage, auth, YAML-mode Lovelace — fail fast)
if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit;
}

require_once __DIR__ . '/LovelaceWs.php';

$url = $argv[1] ?? null;
$marker = $argv[2] ?? 'ha-sweethome3d-icons';

if (!$url) {
    fwrite(STDERR, "usage: php registerIcon.php <resource-url> [marker]\n");
    exit(1);
}

try {
    $status = lovelace_ws_register_resource($url, $marker);
    echo "{$status}\n";
    exit(0);
} catch (LovelaceWsTransientError $e) {
    fwrite(STDERR, $e->getMessage() . "\n");
    exit(2);
} catch (Throwable $e) {
    fwrite(STDERR, $e->getMessage() . "\n");
    exit(1);
}
