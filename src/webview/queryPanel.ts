import * as vscode from "vscode";
import type { Logger } from "../services/logger";
import type { ArcheryService } from "../services/archeryService";
import type { ConnectionStore } from "../services/connectionStore";
import {
  createHtml,
  type WorkbenchController,
  type WorkbenchShowOptions,
  type WorkbenchSurface,
} from "./workbench";

export interface QueryPanelDependencies {
  context: vscode.ExtensionContext;
  extensionUri: vscode.Uri;
  extensionVersion: string;
  store: ConnectionStore;
  service: ArcheryService;
  controller: WorkbenchController;
  logger: Logger;
  onShowLogs: () => void;
}

/**
 * The workbench rendered in an editor tab. The activity bar view is the primary
 * entry point; this panel stays available when a full-width workbench is needed.
 */
export class QueryPanel {
  private readonly surface: PanelSurface;

  constructor(private readonly deps: QueryPanelDependencies) {
    this.surface = new PanelSurface(deps);
    this.deps.controller.register(this.surface, deps.onShowLogs);
  }

  get visible(): boolean {
    return this.surface.visible;
  }

  async show(options: WorkbenchShowOptions = {}): Promise<void> {
    await this.surface.show(options);
  }

  async showConnectionForm(connectionId?: string): Promise<void> {
    await this.show({
      context: connectionId ? { connectionId } : {},
      action: connectionId ? "edit-connection" : "add-connection",
    });
  }

  showHistory(): void {
    void this.show({ action: "show-history", context: {} });
  }

  notifyConnectionRemoved(connectionId: string): void {
    this.surface.post({ type: "connectionRemoved", connectionId });
  }

  postConnections(): void {
    this.deps.controller.postConnections();
  }

  dispose(): void {
    this.surface.dispose();
  }
}

class PanelSurface implements WorkbenchSurface {
  readonly id = "panel" as const;
  priority = true;
  private panel?: vscode.WebviewPanel;
  private visibility?: vscode.Disposable;
  private isReady = false;
  private pending?: WorkbenchShowOptions;

  constructor(private readonly deps: QueryPanelDependencies) {}

  get visible(): boolean {
    return this.panel?.visible ?? false;
  }

  get ready(): boolean {
    return this.isReady;
  }

  markReady(): void {
    this.isReady = true;
    const pending = this.pending;
    this.pending = undefined;
    if (pending) {
      this.deps.controller.deliver(this, pending);
    }
  }

  post(message: Parameters<WorkbenchSurface["post"]>[0]): void {
    if (!this.panel?.visible) {
      return;
    }
    void this.panel.webview.postMessage(message);
  }

  async show(options: WorkbenchShowOptions = {}): Promise<void> {
    this.priority = true;
    const panel = this.ensurePanel();
    // Reveal in the group the user is actually working in; a hard-coded column
    // can land the workbench in an existing split and look half-width.
    panel.reveal(vscode.ViewColumn.Active, false);
    if (!this.isReady) {
      this.pending = mergeOptions(this.pending, options);
      return;
    }
    this.deps.controller.deliver(this, options);
  }

  dispose(): void {
    this.visibility?.dispose();
    this.visibility = undefined;
    this.panel?.dispose();
    this.panel = undefined;
    this.isReady = false;
    this.pending = undefined;
  }

  private ensurePanel(): vscode.WebviewPanel {
    if (this.panel) {
      return this.panel;
    }
    const panel = vscode.window.createWebviewPanel(
      "archeryQueryStudio.workbench",
      "Archery SQL 工作台",
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.deps.extensionUri, "dist")],
      },
    );
    panel.iconPath = vscode.Uri.joinPath(this.deps.extensionUri, "media", "activity.svg");
    panel.webview.html = createHtml(panel.webview, this.deps.extensionUri, "panel");
    this.panel = panel;
    this.visibility = panel.onDidChangeViewState(() => {
      this.priority = panel.visible;
    });
    panel.webview.onDidReceiveMessage(
      (message: unknown) => void this.deps.controller.onMessage(this, message),
      undefined,
      [],
    );
    panel.onDidDispose(
      () => {
        this.visibility?.dispose();
        this.visibility = undefined;
        this.panel = undefined;
        this.isReady = false;
        this.pending = undefined;
      },
      undefined,
      [],
    );
    return panel;
  }
}

function mergeOptions(
  previous: WorkbenchShowOptions | undefined,
  next: WorkbenchShowOptions,
): WorkbenchShowOptions {
  return {
    context: next.context ?? previous?.context,
    action: next.action ?? previous?.action,
  };
}
