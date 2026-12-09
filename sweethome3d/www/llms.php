<?php
/**
 * llms.php
 *
 * Serves /llms.txt (via Nginx rewrite) documenting the canonical HomeSpec JSON
 * schema, the 13 Home Assistant smart-device catalog IDs, and the opt-in MCP
 * Streamable HTTP endpoint for external AI agents.
 */

header('Content-Type: text/plain; charset=utf-8');
header('Cache-Control: no-cache');

echo <<<'TXT'
# HASweetHome3D — LLM & MCP Authoring Guide (/llms.txt)

> HASweetHome3D is a Home Assistant add-on integrating SweetHome3D JS with
> smart-home IoT devices and a Unity 3D digital-twin visualizer.

## Coordinate System (HomeSpec JSON)
- Units: **meters** (compiled to SweetHome3D centimeters internally: `m * 100`).
- Top-down 2D plan origin: `(0, 0)` at top-left (North-West).
- Axes: `+x` = East, `+y` = South.
- Rotation: `angleDeg` in clockwise degrees (`0` = facing South, `90` = West, `180` = North, `270` = East).
- Default wall height: `2.5` m; wall thickness: `0.12` m.

## Canonical HomeSpec Schema
```json
{
  "version": 1,
  "name": "My Smart Home",
  "wallHeight": 2.5,
  "rooms": [
    { "id": "room_living", "name": "Living Room", "points": [[0,0],[5,0],[5,4],[0,4]] }
  ],
  "walls": [
    { "id": "w1", "x1": 0, "y1": 0, "x2": 5, "y2": 0, "thickness": 0.12, "height": 2.5 }
  ],
  "openings": [
    { "id": "door_1", "catalogId": "eTeks#frontDoor", "wallId": "w1", "offset": 0.5 }
  ],
  "items": [
    { "id": "sofa_1", "catalogId": "eTeks#sofa", "name": "Sofa", "x": 2.5, "y": 1.2, "angleDeg": 0 },
    { "id": "temp_1", "catalogId": "ha_sensor_temperature", "name": "Living Room Temp", "x": 0.2, "y": 2.0, "elevation": 1.5, "haEntityId": "sensor.living_room_temperature" }
  ]
}
```

## Home Assistant Smart Device Catalog IDs (#101–#113)
- `ha_sensor_temperature` — Temperature Sensor (default elevation: 1.5 m)
- `ha_sensor_humidity` — Humidity Sensor (default elevation: 1.5 m)
- `ha_sensor_temp_humidity` — Temperature & Humidity Sensor (default elevation: 1.5 m)
- `ha_sensor_motion` — Motion Sensor (default elevation: 2.2 m)
- `ha_sensor_light` — Light / Illuminance Sensor (default elevation: 1.5 m)
- `ha_sensor_motion_light` — Motion & Light Sensor (default elevation: 2.2 m)
- `ha_light_bulb` — Smart Light Bulb (default elevation: 2.5 m)
- `ha_light_dimmer` — Smart Dimmer (default elevation: 1.2 m)
- `ha_light_ceiling` — Smart Ceiling Light (default elevation: 2.5 m)
- `ha_switch_plug` — Smart Plug (default elevation: 0.5 m)
- `ha_switch_regular` — Wall Switch (Regular) (default elevation: 1.2 m; supports `controlsEntityId`, `switchType: "regular"`)
- `ha_switch_pressure` — Wall Switch (Pressure/Dimmer) (default elevation: 1.2 m; supports `controlsEntityId`, `switchType: "pressure"`)
- `ha_climate_ac` — Smart Air Conditioner (default elevation: 2.1 m)

## Opt-In MCP Server (Port 8100)
When `mcp_enabled: true` in add-on configuration and port `8100` is mapped:
- Endpoint: `POST http://<ha-host>:8100/mcp` (MCP Streamable HTTP JSON-RPC 2.0)
- Headers: `Authorization: Bearer <mcp_token>`, `Content-Type: application/json`
- Resources: `homes://list`, `homes://{id}/spec`, `catalog://furniture`, `ha://topology`
- Tools: `create_home_from_spec`, `patch_home`, `validate_home`, `bind_ha_entity`, `rollback_home`
- Note: Headless `.sh3x` writes set `needsBrowserExport: true`; open the home in HASweetHome3D and click "Export for Unity" to build `{homeId}_geometry.zip` for the 3D Visualizer.
TXT;
