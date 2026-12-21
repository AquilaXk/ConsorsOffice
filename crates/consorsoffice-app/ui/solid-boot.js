import * as Solid from "./vendor/solid-js/solid.js";

// Publishes the vendored reactive runtime onto the shell host before DOMContentLoaded (PD-538).
const host = globalThis.__CONSORSOFFICE_HOST_ENV__ || globalThis;
host.__CONSORSOFFICE_SOLID__ = Solid;
if (Array.isArray(host.__CONSORSOFFICE_SOLID_READY_CBS__)) {
  const pending = host.__CONSORSOFFICE_SOLID_READY_CBS__.splice(0);
  for (const fn of pending) {
    try {
      fn(Solid);
    } catch {
      // Keep independent shell boot hooks isolated.
    }
  }
}
