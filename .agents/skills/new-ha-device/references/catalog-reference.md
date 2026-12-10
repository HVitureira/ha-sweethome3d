# HA Device Catalog Reference

## Required 14 Catalog Keys (`DefaultFurnitureCatalog.json`)

```json
"model#N":        "lib/resources/models/ha-{name}.zip!/temp-ha-{name}/ha-{name}.obj",
"catalogId#N":    "ha_{name_underscored}",
"name#N":         "Display Name",
"icon#N":         "lib/resources/models/ha-{name}.png",
"category#N":     "Smart Sensors",
"width#N":        "5",
"depth#N":        "5",
"height#N":       "8",
"elevation#N":    "150",
"movable#N":      "true",
"doorOrWindow#N": "false",
"tags#N":         "HA, IoT, Smart Home, ...",
"creator#N":      "HA",
"modelSize#N":    "<zip byte count>"
```

- `catalogId` must start with `ha_`, `creator` must be `"HA"`, `category` must contain `"Smart"`, and `modelSize#N` must equal the exact ZIP byte count (`os.path.getsize`).
- ZIP internal structure must be `temp-{name}/{name}.obj` + `.mtl`.
- During `trimesh` decimation, UV coordinates are stripped intentionally; the script samples a flat `Kd` color from the PNG texture.

## Valid Categories & Typical Dimensions

> **Ceiling Headroom Invariant:** SweetHome3D uses bottom-origin vertical spans `[elevation, elevation + height]` against the default `250 cm` (`2.50 m`) wall/ceiling height. Every catalog item MUST satisfy `elevation + height <= 250 cm` (leave ~8–13 cm clearance for ceiling lights so Unity's `Point` light at `y = elevation` does not clip the ceiling plane).

| Category | Typical Devices | Size (W×D×H cm) | Elevation (cm) |
| :--- | :--- | :--- | :--- |
| `Smart Sensors` | temperature, humidity, motion, light | 5×5×1 to 6×6×8 | 100–220 |
| `Smart Lights` | bulbs (`225 cm`), ceiling (`240 cm`), dimmers (`120 cm`) | 3–30 wide | 0–240 (`elev + height <= 250`) |
| `Smart Switches` | wall switches, plugs | 5–8 wide, 1–8 high | 50–130 |
| `Smart Thermostats` | thermostats (`120–150 cm`), split AC (`210 cm`) | 8–80 wide | 120–210 (`elev + height <= 250`) |
| `Smart Cameras` | security cameras | 4–10 | 200–235 (`elev + height <= 250`) |

## Meshy.ai Suggested Prompts

| Device | Prompt |
| :--- | :--- |
| Temp/humidity sensor | `"Sonoff SNZB-02 temperature and humidity sensor, small white square IoT device, realistic"` |
| Motion sensor | `"PIR motion detector sensor, white dome shape, ceiling mount, realistic"` |
| Smart bulb | `"Philips Hue smart LED bulb, white, realistic"` |
| Wall switch | `"white wall light switch with single rocker button, realistic"` |
| Smart plug | `"smart home wall plug adapter with LED indicator, white, realistic"` |
| Ceiling light | `"round flat ceiling light fixture, white, modern, realistic"` |

## Current HA Device Catalog

| Index | Catalog ID | Name | Model |
| :--- | :--- | :--- | :--- |
| #101 | `ha_sensor_temperature` | Temperature Sensor | Cube |
| #102 | `ha_sensor_humidity` | Humidity Sensor | Cube |
| #104 | `ha_sensor_motion` | Motion Sensor | Cube |
| #105 | `ha_sensor_light` | Light Sensor | Cube |
| #106 | `ha_sensor_motion_light` | Motion & Light Sensor | Cube |
| #107 | `ha_light_bulb` | Smart Light Bulb | Cube |
| #108 | `ha_light_dimmer` | Smart Dimmer | Cube |
| #109 | `ha_switch_plug` | Smart Plug | Cube |
| #110 | `ha_switch_regular` | Wall Switch (Regular) | Cube |
| #111 | `ha_switch_pressure` | Wall Switch (Pressure/Dimmer) | Cube |
| #112 | `ha_light_ceiling` | Smart Ceiling Light | Cube |
| #103 | `ha_sensor_temp_humidity` | Temperature & Humidity Sensor | Meshy.ai |
| #113 | `ha_climate_ac` | Smart Air Conditioner | Meshy.ai (3-mat) |

## Removing Old Catalog Entries Before Replacement

```python
import json, re
path = "sweethome3d/www/lib/resources/DefaultFurnitureCatalog.json"
cat = json.load(open(path, encoding="utf-8"))
target = "ha_sensor_temp_humidity"
n = next((re.search(r"#(\d+)$", k).group(1) for k, v in cat.items()
          if k.startswith("catalogId#") and v == target), None)
if n:
    for k in [k for k in list(cat) if k.endswith(f"#{n}")]:
        del cat[k]
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(cat, f, indent=2, ensure_ascii=False); f.write("\n")
```
