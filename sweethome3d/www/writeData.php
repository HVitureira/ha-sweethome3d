<?php
  /*
   * writeData.php 21 sept 2023
   *
   * Sweet Home 3D, Copyright (c) 2024 Space Mushrooms <info@sweethome3d.com>
   *
   * This program is free software; you can redistribute it and/or modify
   * it under the terms of the GNU General Public License as published by
   * the Free Software Foundation; either version 2 of the License, or
   * (at your option) any later version.
   *
   * This program is distributed in the hope that it will be useful,
   * but WITHOUT ANY WARRANTY; without even the implied warranty of
   * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
   * GNU General Public License for more details.
   *
   * You should have received a copy of the GNU General Public License
   * along with this program; if not, write to the Free Software
   * Foundation, Inc., 59 Temple Place, Suite 330, Boston, MA  02111-1307  USA
   */

  require_once __DIR__ . '/lib/PathGuard.php';

  // Saves the posted data in the file name in "path" parameter
  $rawPath = $_GET['path'] ?? '';
  if (!is_string($rawPath) || $rawPath === '') {
    http_response_code(400);
    echo "Missing or invalid path parameter";
    exit;
  }

  try {
    $dataFile = path_guard_resolve_public($rawPath, true);
  } catch (PathGuardException $e) {
    http_response_code(400);
    echo $e->getMessage();
    exit;
  } catch (RuntimeException $e) {
    http_response_code(500);
    echo $e->getMessage();
    exit;
  }

  $realParentDir = dirname($dataFile);

  $in = fopen("php://input", "rb");
  if ($in === false) {
    http_response_code(500);
    echo "Failed to read request body";
    exit;
  }

  $tmpFile = $realParentDir . DIRECTORY_SEPARATOR . basename($dataFile) . '.tmp.' . getmypid() . '.' . bin2hex(random_bytes(4));
  $out = fopen($tmpFile, 'wb');
  if ($out === false) {
    fclose($in);
    http_response_code(500);
    echo "Failed to open target file for writing";
    exit;
  }

  $writeFailed = false;
  while (!feof($in)) {
    $chunk = fread($in, 8192);
    if ($chunk === false) {
      $writeFailed = true;
      break;
    }
    if ($chunk !== '' && fwrite($out, $chunk) === false) {
      $writeFailed = true;
      break;
    }
  }

  fclose($in);
  $closed = fclose($out);

  if ($writeFailed || !$closed) {
    @unlink($tmpFile);
    http_response_code(500);
    echo "Failed while writing file";
    exit;
  }

  if (!rename($tmpFile, $dataFile)) {
    @unlink($tmpFile);
    http_response_code(500);
    echo "Failed to finalize saved file";
    exit;
  }
?>
