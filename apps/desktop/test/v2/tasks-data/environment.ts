/** JSDOM supplies no matchMedia; production query preferences read this browser API at module load. */
Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: (query: string) => ({
  matches: false, media: query, onchange: null, addListener() {}, removeListener() {},
  addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
}) });
