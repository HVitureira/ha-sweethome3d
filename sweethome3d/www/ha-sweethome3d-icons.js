// Custom icon set for the HASweetHome3D Home Assistant Add-on.
//
// Registered under prefix "hasweethome3d", referenced in sweethome3d/config.yaml via:
//   panel_icon: hasweethome3d:logo
//
// Deployed automatically to /homeassistant/www/ha-sweethome3d-icons.js (served by
// Home Assistant at /local/ha-sweethome3d-icons.js) and registered as a Lovelace
// module resource on add-on startup.
//
// Wrapped in an IIFE so loading this file more than once (for example via both a
// Lovelace resource and `frontend: extra_module_url`, or as a classic script) can
// never throw a redeclaration SyntaxError.
(() => {
  const PREFIX = "hasweethome3d";
  const VIEW_BOX = "0 0 24 24";

  // Monochrome 24x24 vector distillation of the HASweetHome3D isometric smart-home logo.
  // Home Assistant's <ha-svg-icon> renders a single <path> with `fill: currentColor`,
  // `stroke: none`, and the default SVG `fill-rule="nonzero"`. Every subpath below is
  // therefore closed (Z), with outer silhouettes wound clockwise (solid) and interior
  // cutouts wound counter-clockwise (holes).
  const ICONS = {
    logo:
      // 5 radiating smart-home IoT rays above the house (CW -> solid)
      "M11.1 1.4H12.7V5.0H11.1Z " +
      "M6.4 2.7L7.7 1.9L9.6 5.0L8.3 5.8Z " +
      "M15.8 1.9L17.1 2.7L15.2 5.8L13.9 5.0Z " +
      "M3.0 5.3L3.9 4.1L6.7 6.3L5.8 7.5Z " +
      "M19.7 3.7L20.7 4.9L18.3 6.9L17.3 5.7Z " +
      // Outer 3D isometric cutaway house with pitched right-front gable (CW -> solid)
      "M2.6 11.4L11.6 6.9L14.3 8.4L16.8 8.0L21.5 13.0L20.4 13.5V18.2L12.0 22.5L2.6 17.8Z " +
      // Top-left isometric cutaway cavity (CCW -> hole)
      "M11.5 8.7L5.0 12.0L11.2 15.1L14.2 13.6L13.1 9.6Z " +
      // Central 3D smart hub diamond inside cutaway (CW -> solid)
      "M11.1 10.4L13.3 11.5L11.1 12.6L8.9 11.5Z " +
      // Left isometric cutaway floor-plan room window (CCW -> hole)
      "M4.4 13.4V17.0L10.8 20.2V16.6Z " +
      // Left interior 3D cube/furniture element inside cutaway (CW -> solid)
      "M6.0 15.4L8.5 16.6V18.3L6.0 17.1Z " +
      // Right pitched-gable doorway cutout (CCW -> hole)
      "M15.4 14.7V19.2L18.4 17.7V13.2Z",
  };

  async function getIcon(name) {
    const key =
      typeof name === "string" && Object.prototype.hasOwnProperty.call(ICONS, name)
        ? name
        : "logo";
    return { path: ICONS[key], viewBox: VIEW_BOX };
  }

  async function getIconList() {
    return Object.keys(ICONS).map((name) => ({ name }));
  }

  // Register on both modern (`window.customIcons`, HA 2021.8+) and legacy
  // (`window.customIconsets`) registries in place so HA's Proxy in `custom_icons.ts`
  // sees our prefix without clobbering any third-party/HACS icon packs.
  window.customIcons = window.customIcons || {};
  window.customIcons[PREFIX] = { getIcon, getIconList };

  window.customIconsets = window.customIconsets || {};
  window.customIconsets[PREFIX] = getIcon;

  function isIconResolved(node) {
    if (node._legacy === false && typeof node._path === "string" && node._path.length > 0) {
      return true;
    }
    const svgIcon =
      node.shadowRoot && typeof node.shadowRoot.querySelector === "function"
        ? node.shadowRoot.querySelector("ha-svg-icon")
        : null;
    return Boolean(svgIcon && typeof svgIcon.path === "string" && svgIcon.path.length > 0);
  }

  /**
   * Unlatch any already-mounted `<ha-icon icon="hasweethome3d:*">` elements.
   *
   * Why this is needed (upstream HA Frontend quirk in `src/components/ha-icon.ts`):
   * Lovelace resources load *after* `<ha-sidebar>` mounts. On first render, `<ha-icon>`
   * does not find `window.customIcons["hasweethome3d"]` yet and sets `this._legacy = true`,
   * which renders an empty `<iron-icon>` tag. When `_loadIcon()` runs later, `ha-icon.ts`
   * resolves the custom path and returns early *before* `this._legacy = false` (which only
   * runs for `mdi:*` icons), leaving the sidebar icon stuck blank indefinitely.
   *
   * Returns `true` if at least one matching `<ha-icon>` was found in `root`.
   */
  function refreshMountedIcons(root) {
    if (!root) return false;
    const stack = [root];
    const prefixWithColon = `${PREFIX}:`;
    let found = false;

    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;

      if (
        node.tagName === "HA-ICON" &&
        typeof node.icon === "string" &&
        node.icon.startsWith(prefixWithColon)
      ) {
        found = true;
        if (!isIconResolved(node)) {
          try {
            if ("_legacy" in node && typeof node._loadIcon === "function") {
              node._legacy = false;
              node._loadIcon();
            } else {
              // Minification-safe fallback: assigning an `mdi:` prefix briefly makes
              // `ha-icon.ts` execute its own `this._legacy = false` branch; restoring
              // on the next animation frame avoids Lit's synchronous batching no-op.
              const current = node.icon;
              node.icon = "mdi:blank";
              const restore = () => {
                node.icon = current;
              };
              if (typeof requestAnimationFrame === "function") {
                requestAnimationFrame(restore);
              } else {
                setTimeout(restore, 0);
              }
            }
          } catch {
            // Ignore transient Lit/shadow DOM errors
          }
        }
      }

      if (node.shadowRoot) stack.push(node.shadowRoot);
      if (node.children) {
        for (let i = 0; i < node.children.length; i++) {
          stack.push(node.children[i]);
        }
      }
    }

    return found;
  }

  /**
   * Scope the lookup to `<ha-sidebar>` (~20 nodes) instead of traversing the user's
   * entire Lovelace dashboard tree, falling back to `<home-assistant>` only if HA's
   * top-level shadow DOM structure changes in a future release.
   */
  function findSidebarRoot() {
    const ha = document.querySelector("home-assistant");
    if (!ha) return null;
    const main =
      ha.shadowRoot && typeof ha.shadowRoot.querySelector === "function"
        ? ha.shadowRoot.querySelector("home-assistant-main")
        : null;
    const sidebar =
      main && main.shadowRoot && typeof main.shadowRoot.querySelector === "function"
        ? main.shadowRoot.querySelector("ha-sidebar")
        : null;
    return sidebar || ha;
  }

  if (typeof document !== "undefined") {
    // Run immediately on the next microtask. Only schedule bounded one-shot retries
    // (300ms, then 1200ms) if `<ha-sidebar>` has not mounted yet — zero timers and
    // zero ongoing background work in the common case where the icon is already present.
    const runRefresh = () => refreshMountedIcons(findSidebarRoot());
    queueMicrotask(() => {
      if (!runRefresh() && typeof setTimeout === "function") {
        setTimeout(() => {
          if (!runRefresh()) {
            setTimeout(runRefresh, 1200);
          }
        }, 300);
      }
    });
  }
})();
