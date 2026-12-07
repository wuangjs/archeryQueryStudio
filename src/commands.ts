import * as vscode from "vscode";
import type { WorkbenchController } from "./webview/workbench";
import type { ArcheryService } from "./services/archeryService";
import type { ConnectionStore } from "./services/connectionStore";

export interface CommandDependencies {
  store: ConnectionStore;
  service: ArcheryService;
  controller: WorkbenchController;
  output: vscode.OutputChannel;
}

export function registerCommands(context: vscode.ExtensionContext, deps: CommandDependencies): void {
  const { store, service, controller, output } = deps;

  const register = (command: string, handler: (...args: unknown[]) => unknown | Promise<unknown>): void => {
    context.subscriptions.push(
      vscode.commands.registerCommand(command, async (...args: unknown[]) => {
        try {
          await handler(...args);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          output.appendLine(`[command:${command}] ${message}`);
          void vscode.window.showErrorMessage(`Archery：${message}`);
        }
      }),
    );
  };

  register("archeryQueryStudio.addConnection", async () => {
    await controller.showConnectionForm();
  });

  register("archeryQueryStudio.openQueryConsole", async () => {
    await controller.show();
  });

  register("archeryQueryStudio.editConnection", async () => {
    const connectionId = await pickConnectionId(store);
    if (connectionId) {
      await controller.showConnectionForm(connectionId);
    }
  });

  register("archeryQueryStudio.removeConnection", async () => {
    const connectionId = await pickConnectionId(store);
    if (!connectionId) {
      return;
    }
    const config = store.get(connectionId);
    if (!config) {
      return;
    }
    const choice = await vscode.window.showWarningMessage(
      `确定删除 Archery 连接“${config.name}”吗？保存在 SecretStorage 中的凭据也会被删除。`,
      { modal: true },
      "删除",
    );
    if (choice !== "删除") {
      return;
    }
    await store.remove(connectionId);
    service.invalidateConnection(connectionId, true);
    controller.notifyConnectionRemoved(connectionId);
    controller.postConnections();
  });

  register("archeryQueryStudio.showLogs", async () => {
    output.show(true);
  });
}

async function pickConnectionId(store: ConnectionStore): Promise<string | undefined> {
  const connections = store.list();
  if (connections.length === 0) {
    await vscode.commands.executeCommand("archeryQueryStudio.addConnection");
    return undefined;
  }
  if (connections.length === 1) {
    return connections[0].id;
  }
  const picked = await vscode.window.showQuickPick(
    connections.map((config) => ({
      label: config.name,
      description: config.baseUrl,
      detail: `用户：${config.username}`,
      id: config.id,
    })),
    { title: "选择 Archery 连接", placeHolder: "请选择要操作的连接" },
  );
  return picked?.id;
}
