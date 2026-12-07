// Smoke-renders the built webview bundle in jsdom and asserts the workbench
// shell actually mounts. Catches runtime crashes and missing DOM hooks without
// needing a full VS Code host or a browser.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";

const bundle = readFileSync(resolve("dist", "webview.js"), "utf8");
const styles = readFileSync(resolve("dist", "webview.css"), "utf8");

const bootstrap = {
  type: "bootstrap",
  version: "0.1.30",
  connections: [
    {
      id: "conn-1",
      name: "Prod-流星马",
      baseUrl: "https://archery.example.com",
      username: "alice",
      authMode: "password",
      allowInsecureTls: false,
      hasPassword: true,
      hasToken: false,
    },
  ],
  settings: { defaultLimit: 100, allowInsecureTls: false },
  snapshot: {
    activeConnectionId: "conn-1",
    tabs: [
      {
        id: "tab-1",
        title: "orders",
        connectionId: "conn-1",
        instanceName: "prod-mysql",
        dbName: "shop",
        schemaName: "",
        sql: "SELECT * FROM `shop`.`orders` LIMIT 100;",
      },
    ],
    activeTabId: "tab-1",
    tableFilterHistory: [],
  },
};

function mount(surface = "panel", sidebarPreference?: "open" | "closed") {
  const dom = new JSDOM(
    `<!DOCTYPE html><html><head><style>${styles}</style></head>
     <body data-surface="${surface}">
       <div id="app" class="app-loading"></div>
     </body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true, url: "https://example.test/" },
  );
  const { window } = dom;
  const sent: Array<Record<string, unknown>> = [];
  window.acquireVsCodeApi = () => ({
    postMessage(message: Record<string, unknown>) {
      sent.push(message);
    },
    getState: () => undefined,
    setState: () => undefined,
  });
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as never;
  // jsdom does not implement these layout-adjacent APIs the CodeMirror host
  // touches while mounting.
  (window.Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => undefined;
  (window.HTMLElement.prototype as unknown as { scrollTo: () => void }).scrollTo = () => undefined;
  if (sidebarPreference) {
    window.localStorage.setItem("archeryQueryStudio.sidebar", sidebarPreference);
  }
  window.eval(bundle);
  return { dom, window, sent };
}

function receive(window: JSDOM["window"], message: unknown): void {
  window.eval(`window.dispatchEvent(new MessageEvent("message", { data: ${JSON.stringify(message)} }))`);
}

const catalogInstances = [
  { instance_name: "dev-mysql", db_type: "mysql" },
  { instance_name: "prod-mysql", db_type: "mysql" },
];

function catalogData(message: Record<string, unknown>): unknown | undefined {
  if (message.type === "listInstances") {
    return { instances: catalogInstances };
  }
  if (message.type === "listResources") {
    switch (message.resourceType) {
      case "database":
        return {
          items: [
            { name: "shop", raw: {} },
            { name: "analytics", raw: {} },
          ],
        };
      case "table":
        return {
          items: [{ name: message.dbName === "analytics" ? "visits" : "orders", raw: {} }],
        };
      default:
        return { items: [] };
    }
  }
  return undefined;
}

async function pump(
  window: JSDOM["window"],
  sent: Array<Record<string, unknown>>,
  until: () => boolean,
  timeout = 1500,
): Promise<void> {
  const answered = new Set<string>();
  const deadline = Date.now() + timeout;
  while (!until() && Date.now() < deadline) {
    for (const message of sent) {
      const requestId = message.requestId;
      if (typeof requestId !== "string" || answered.has(requestId)) {
        continue;
      }
      const data = catalogData(message);
      if (data === undefined) {
        continue;
      }
      answered.add(requestId);
      receive(window, { type: "response", requestId, ok: true, data });
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("webview mount", () => {
  it("renders the full three-column shell after bootstrap", async () => {
    const { window, sent } = mount();
    expect(sent.some((message) => message.type === "ready")).toBe(true);

    receive(window, bootstrap);
    await new Promise((resolve) => setTimeout(resolve, 30));

    const document = window.document;
    expect(document.querySelector(".shell")).not.toBeNull();
    expect(document.querySelector(".titlebar")).not.toBeNull();
    expect(document.querySelector("#sidebar")).not.toBeNull();
    expect(document.querySelector("#sidebar-resizer")).not.toBeNull();
    expect(document.querySelector("#workspace")).not.toBeNull();
    expect(document.querySelector("#editor-pane")).not.toBeNull();
    expect(document.querySelector("#result-pane")).not.toBeNull();
    expect(document.querySelector("#run-query")).not.toBeNull();
    expect(document.querySelectorAll("#query-tabs .query-tab").length).toBe(1);
    const connectionSelect = document.querySelector("#connection-select");
    expect(connectionSelect?.querySelectorAll("option").length).toBe(1);
    expect(connectionSelect?.textContent).toContain("Prod-流星马");
    // The in-workbench object browser is visible by default and can be
    // collapsed from the title bar; no drawer leftovers from the view experiment.
    expect(document.querySelector("#sidebar")?.classList.contains("collapsed")).toBe(false);
    expect(document.querySelector("#sidebar-backdrop")).toBeNull();
    expect(document.body.classList.contains("surface-view")).toBe(false);
    expect(document.body.classList.contains("drawer-open")).toBe(false);
    expect(window.document.querySelector("#app")?.className).toBe("app");

    window.close();
  });

  it("keeps the in-workbench browser open by default", async () => {
    const { window } = mount("panel", "open");
    receive(window, bootstrap);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const sidebar = window.document.querySelector("#sidebar");
    expect(sidebar?.classList.contains("collapsed")).toBe(false);
    expect(window.document.body.classList.contains("drawer-open")).toBe(false);
    window.close();
  });

  it("collapses the object browser when the user closed it before", async () => {
    const { window } = mount("panel", "closed");
    receive(window, bootstrap);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(window.document.querySelector("#sidebar")?.classList.contains("collapsed")).toBe(true);
    window.close();
  });

  it("keeps the instance selection when the last query tab is closed", async () => {
    const { window, sent } = mount();
    receive(window, bootstrap);
    const instanceSelect = () =>
      window.document.querySelector<HTMLSelectElement>("#instance-select");
    await pump(window, sent, () => instanceSelect()?.value === "prod-mysql");
    expect(instanceSelect()?.value).toBe("prod-mysql");

    const tab = window.document.querySelector<HTMLElement>("#query-tabs .query-tab");
    tab?.dispatchEvent(
      new window.MouseEvent("contextmenu", { bubbles: true, clientX: 20, clientY: 20 }),
    );
    const closeButton = window.document.querySelector<HTMLElement>(
      "[data-tab-action='close-current']",
    );
    expect(closeButton).not.toBeNull();
    closeButton?.click();
    await pump(window, sent, () => false, 60);

    expect(window.document.querySelectorAll("#query-tabs .query-tab").length).toBe(1);
    expect(instanceSelect()?.value).toBe("prod-mysql");
    window.close();
  });

  it("does not refetch instances or databases when switching database", async () => {
    const { window, sent } = mount();
    receive(window, bootstrap);
    const databaseNames = () =>
      [...window.document.querySelectorAll<HTMLElement>("#db-list [data-db]")].map(
        (item) => item.dataset.db,
      );
    await pump(window, sent, () => databaseNames().includes("analytics"));
    expect(databaseNames()).toEqual(["shop", "analytics"]);

    const before = sent.length;
    window.document.querySelector<HTMLElement>("#db-list [data-db='analytics']")?.click();
    await pump(window, sent, () =>
      Boolean(window.document.querySelector("#table-list")?.textContent?.includes("visits")),
    );

    const requests = sent.slice(before);
    expect(requests.some((message) => message.type === "listInstances")).toBe(false);
    expect(
      requests.some(
        (message) =>
          message.type === "listResources" && message.resourceType === "database",
      ),
    ).toBe(false);
    expect(
      requests.some(
        (message) =>
          message.type === "listResources" &&
          message.resourceType === "table" &&
          message.dbName === "analytics",
      ),
    ).toBe(true);
    expect(databaseNames()).toEqual(["shop", "analytics"]);
    expect(window.document.querySelector<HTMLSelectElement>("#instance-select")?.value).toBe(
      "prod-mysql",
    );
    // Browsing another database must not rewrite the query tab context.
    const contextPath = window.document.querySelector("#context-path")?.textContent ?? "";
    expect(contextPath).toContain("shop");
    expect(contextPath).not.toContain("analytics");
    window.close();
  });

  it("shows the welcome overlay when no connection exists", async () => {
    const { window } = mount();
    receive(window, { ...bootstrap, connections: [], snapshot: undefined });
    await new Promise((resolve) => setTimeout(resolve, 30));
    const welcome = window.document.querySelector("#welcome") as HTMLElement | null;
    expect(welcome).not.toBeNull();
    expect(welcome?.hidden).toBe(false);
    window.close();
  });
});
