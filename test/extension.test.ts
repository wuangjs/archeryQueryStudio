import { beforeEach, describe, expect, it } from "vitest";
import { activate } from "../src/extension";
import { ConnectionStore } from "../src/services/connectionStore";
import {
  commands,
  createdPanels,
  createdTreeViews,
  ExtensionContextMock,
  resetMock,
  ViewColumn,
} from "./vscodeMock";

beforeEach(() => {
  resetMock();
});

describe("extension activation", () => {
  it("registers the workbench commands without a tree view", () => {
    const context = new ExtensionContextMock();
    activate(context as never);

    expect(createdTreeViews).toHaveLength(0);
    const names = [...commands.handlers.keys()];
    for (const name of [
      "archeryQueryStudio.openQueryConsole",
      "archeryQueryStudio.addConnection",
      "archeryQueryStudio.editConnection",
      "archeryQueryStudio.removeConnection",
      "archeryQueryStudio.showLogs",
    ]) {
      expect(names).toContain(name);
    }
    for (const removed of [
      "archeryQueryStudio.refreshExplorer",
      "archeryQueryStudio.refreshNode",
      "archeryQueryStudio.newQuery",
      "archeryQueryStudio.selectTop100",
      "archeryQueryStudio.describeTable",
      "archeryQueryStudio.copyName",
    ]) {
      expect(names).not.toContain(removed);
    }

    for (const disposable of context.subscriptions) {
      disposable.dispose();
    }
  });

  it("opens the editor panel and bootstraps the saved connection list", async () => {
    const context = new ExtensionContextMock();
    activate(context as never);

    await commands.executeCommand("archeryQueryStudio.openQueryConsole");
    expect(createdPanels).toHaveLength(1);
    const panel = createdPanels[0];
    // Both creation and reveal must target the active group, otherwise the
    // workbench can end up in an existing split and look half-width.
    expect(panel.createdColumn).toBe(ViewColumn.Active);
    expect(panel.revealedColumns).toEqual([ViewColumn.Active]);
    expect(panel.webview.html).toContain("Content-Security-Policy");
    expect(panel.webview.html).toContain("webview.js");
    expect(panel.webview.html).toContain("webview.css");

    panel.webview.receive({ type: "ready" });
    await tick();
    const bootstrap = panel.webview.messages.find(
      (message) => (message as { type?: string }).type === "bootstrap",
    ) as { connections: unknown[]; settings: { defaultLimit: number } };
    expect(bootstrap).toBeDefined();
    expect(bootstrap.connections).toEqual([]);
    expect(bootstrap.settings.defaultLimit).toBe(100);

    for (const disposable of context.subscriptions) {
      disposable.dispose();
    }
  });

  it("saves a connection through the workbench and keeps secrets out of settings", async () => {
    const context = new ExtensionContextMock();
    activate(context as never);
    await commands.executeCommand("archeryQueryStudio.addConnection");
    const panel = createdPanels[0];
    panel.webview.receive({ type: "ready" });
    await tick();

    panel.webview.receive({
      type: "saveConnection",
      requestId: "req-1",
      draft: {
        name: "生产",
        baseUrl: "https://archery.example.com",
        username: "alice",
        password: "secret",
        authMode: "password",
        allowInsecureTls: false,
      },
    });
    await tick();
    const response = panel.webview.messages.find(
      (message) =>
        (message as { type?: string }).type === "response" &&
        (message as { requestId?: string }).requestId === "req-1",
    ) as { ok: boolean; data: { connection: { name: string } } };
    expect(response.ok).toBe(true);
    expect(response.data.connection.name).toBe("生产");
    const saved = context.globalState.get("archeryQueryStudio.connections.v1") as Array<{
      id: string;
      name: string;
    }>;
    expect(saved[0].name).toBe("生产");
    expect(JSON.stringify(saved)).not.toContain("secret");

    for (const disposable of context.subscriptions) {
      disposable.dispose();
    }
  });
});
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

describe("ConnectionStore", () => {
  it("stores metadata and secrets separately and keeps secrets on edit", async () => {
    const context = new ExtensionContextMock();
    const store = new ConnectionStore(context as never);
    const saved = await store.save({
      name: " prod ",
      baseUrl: "archery.example.com/",
      username: "alice",
      password: "secret",
      authMode: "password",
      allowInsecureTls: false,
    });
    expect(saved.name).toBe("prod");
    expect(saved.baseUrl).toBe("https://archery.example.com");
    expect(store.list()).toHaveLength(1);
    expect(await context.secrets.get(`archeryQueryStudio.secret.${saved.id}.password`)).toBe("secret");
    expect(JSON.stringify(context.globalState.get("archeryQueryStudio.connections.v1"))).not.toContain("secret");

    await store.save({
      id: saved.id,
      name: "prod-readonly",
      baseUrl: saved.baseUrl,
      username: "alice",
      authMode: "password",
      allowInsecureTls: true,
    });
    expect(store.get(saved.id)?.name).toBe("prod-readonly");
    expect((await store.getSecret(saved.id)).password).toBe("secret");

    await store.remove(saved.id);
    expect(store.list()).toHaveLength(0);
    expect(await context.secrets.get(`archeryQueryStudio.secret.${saved.id}.password`)).toBeUndefined();
  });

  it("validates required credentials", async () => {
    const context = new ExtensionContextMock();
    const store = new ConnectionStore(context as never);
    await expect(
      store.save({
        name: "prod",
        baseUrl: "https://archery.example.com",
        username: "alice",
        authMode: "password",
        allowInsecureTls: false,
      }),
    ).rejects.toThrow("请填写 Archery 登录密码");
  });
});
