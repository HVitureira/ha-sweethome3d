// Custom icon set for HASweetHome3D Home Assistant Add-on.
// Prefix "hasweethome3d" -> referenced in sweethome3d/config.yaml via:
//   panel_icon: hasweethome3d:logo
// Deployed to /homeassistant/www/ha-sweethome3d-icons.js (served at /local/)
// and registered automatically as a Lovelace module resource on add-on start.
(() => {
  const PREFIX = "hasweethome3d";
  const VIEW_BOX = "0 0 24 24";

  // Strictly closed monochrome 24x24 subpaths (fill-rule="nonzero" safe, zero open strokes).
  // Distilled from the HASweetHome3D isometric 3D smart-home cutaway logo.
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

  // Register on both modern (window.customIcons) and legacy (window.customIconsets) APIs
  // without clobbering any other custom icon packs.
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

  // Work around Home Assistant Frontend's ha-icon.ts `_legacy` latch bug:
  // When <ha-sidebar> mounts before Lovelace resources load, ha-icon sets `this._legacy = true`
  // (rendering an empty <iron-icon>) and never resets `_legacy = false` when customIcons
  // resolves later. Clearing `_legacy` (or cycling through an `mdi:` prefix) unlatches it.
  function refreshMountedIcons(root) {
    if (!root) return;
    const stack = [root];
    const prefixWithColon = `${PREFIX}:`;
    while (stack.length > 0) {
      const node = stack.pop();
      if (!node) continue;
      if (
        node.tagName === "HA-ICON" &&
        typeof node.icon === "string" &&
        node.icon.startsWith(prefixWithColon) &&
        !isIconResolved(node)
      ) {
        try {
          if ("_legacy" in node && typeof node._loadIcon === "function") {
            node._legacy = false;
            node._loadIcon();
          } else {
            // Temporarily assign an MDI prefix so HA's ha-icon.ts executes `this._legacy = false`,
            // then restore our custom icon asynchronously on the next animation frame (avoiding
            // Lit's synchronous microtask property-batching no-op).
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
      if (node.shadowRoot) stack.push(node.shadowRoot);
      if (node.children) {
        for (let i = 0; i < node.children.length; i++) {
          stack.push(node.children[i]);
        }
      }
    }
  }

  if (typeof document !== "undefined") {
    const runRefresh = () => refreshMountedIcons(document.querySelector("home-assistant"));
    queueMicrotask(runRefresh);
    if (typeof setTimeout === "function") {
      setTimeout(runRefresh, 300);
      setTimeout(runRefresh, 1500);
    }
  }
})();
