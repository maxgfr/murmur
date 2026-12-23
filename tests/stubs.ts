/** Browser globals the widget's session needs, for tests running outside a browser. */
export function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

/** Goes to another page of the same tab. */
export function visit(pathname: string, hostname = "site.test") {
  const g = globalThis as unknown as Record<string, unknown>;
  g.location = { hostname, pathname, href: `https://${hostname}${pathname}`, search: "" };
}

export function installBrowserGlobals(pathname = "/docs/page") {
  const g = globalThis as unknown as Record<string, unknown>;
  g.sessionStorage = memoryStorage();
  g.localStorage = memoryStorage();
  visit(pathname);
}
