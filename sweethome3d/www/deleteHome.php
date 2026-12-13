<?php
  /*
   * deleteHome.php 21 sept 2023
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

  // Deletes the home matching the parameter "home" and its sidecar files
  $homeId = $_GET['home'] ?? '';
  if (!is_string($homeId) || $homeId === '') {
    http_response_code(400);
    echo "Missing home parameter";
    exit;
  }

  try {
    $suffixes = ['.sh3x', '_devices.json', '_geometry.zip', '.homespec.json'];
    $targets = [];
    foreach ($suffixes as $suffix) {
      $targets[] = path_guard_resolve_home_file($homeId, $suffix, false);
    }
  } catch (PathGuardException $e) {
    http_response_code(400);
    echo $e->getMessage();
    exit;
  } catch (RuntimeException $e) {
    http_response_code(500);
    echo $e->getMessage();
    exit;
  }

  foreach ($targets as $file) {
    if (is_file($file)) {
      @unlink($file);
    }
  }
?>
