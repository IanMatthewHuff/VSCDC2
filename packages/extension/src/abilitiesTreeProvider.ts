/**
 * Tree data provider for displaying the player's abilities and cooldowns
 */

import * as vscode from "vscode";
import { AbilityStatus } from "@vscdc/game";

/** Command invoked when an ability is clicked in the tree */
export const USE_ABILITY_COMMAND = "vscdc.useAbility";

/**
 * Tree item representing one learned ability
 */
export class AbilityItem extends vscode.TreeItem {
  constructor(public readonly status: AbilityStatus) {
    super(status.definition.name, vscode.TreeItemCollapsibleState.None);
    const { definition } = status;
    this.description = formatAbilityAvailability(status);
    this.tooltip = `${definition.description}\nRange ${definition.range} · Cooldown ${definition.cooldown}`;
    this.iconPath = new vscode.ThemeIcon(status.ready ? "zap" : "watch");
    this.contextValue = status.ready ? "abilityReady" : "abilityCooldown";
    this.command = {
      command: USE_ABILITY_COMMAND,
      title: "Use Ability",
      arguments: [definition.id],
    };
  }
}

/**
 * Format an ability's availability for display, e.g. "Ready" or "2 turns"
 * @param status The ability status
 * @returns Short availability text
 */
export function formatAbilityAvailability(status: AbilityStatus): string {
  if (status.ready) {
    return "Ready";
  }
  const n = status.cooldownRemaining;
  return `${n} turn${n === 1 ? "" : "s"}`;
}

/**
 * Resolve the ability ID from a command argument. The command may be invoked
 * with an ability ID (tree item click), an AbilityItem (inline menu button),
 * or something unrelated (keybinding / command palette).
 * @returns The ability ID, or undefined to prompt the user to choose
 */
export function resolveAbilityIdArgument(arg: unknown): string | undefined {
  if (typeof arg === "string") {
    return arg;
  }
  if (arg instanceof AbilityItem) {
    return arg.status.definition.id;
  }
  return undefined;
}

/**
 * Provides tree data for the abilities view
 */
export class AbilitiesTreeProvider implements vscode.TreeDataProvider<AbilityItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<AbilityItem | undefined | null | void>();
  readonly onDidChangeTreeData: vscode.Event<AbilityItem | undefined | null | void> =
    this._onDidChangeTreeData.event;

  private abilities: AbilityStatus[] | null = null;

  /**
   * Update the abilities shown (null clears the view) and refresh the tree
   */
  setAbilities(abilities: AbilityStatus[] | null): void {
    this.abilities = abilities;
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: AbilityItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: AbilityItem): Thenable<AbilityItem[]> {
    if (element || !this.abilities) {
      return Promise.resolve([]);
    }
    return Promise.resolve(this.abilities.map((status) => new AbilityItem(status)));
  }

  dispose(): void {
    this._onDidChangeTreeData.dispose();
  }
}
