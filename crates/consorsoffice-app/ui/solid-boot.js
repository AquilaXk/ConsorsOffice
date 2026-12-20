import * as Solid from "./vendor/solid-js/solid.js";

// Publishes the vendored reactive runtime onto the shell host before DOMContentLoaded (PD-535).
const host = globalThis.__EASYOFFICE_HOST_ENV__ || globalThis;
host.__EASYOFFICE_SOLID__ = Solid;
if (Array.isArray(host.__EASYOFFICE_SOLID_READY_CBS__)) {
  const pending = host.__EASYOFFICE_SOLID_READY_CBS__.splice(0);
  for (const fn of pending) {
    try {
      fn(Solid);
    } catch {
      // Keep independent shell boot hooks isolated.
    }
  }
}
