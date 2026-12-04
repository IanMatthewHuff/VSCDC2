/**
 * Game controller that manages the active game session
 * and handles player commands
 */

import * as vscode from "vscode";
import {
  GameSession,
  createGame,
  createDungeonCrawl,
  CreateGameOptions,
  CreateDungeonCrawlOptions,
  getTileAt,
  getDialogHandler,
  getEnvironmentEffect,
  DialogTree,
  DialogNode,
  NPC,
  EnvironmentType,
  EquipmentSlotEnum,
  EquipmentItem as GameEquipmentItem,
  ConsumableItem,
  ItemTypeEnum,
  AbilityStatus,
  AbilityTarget,
  AbilityFailureReason,
} from "@vscdc/game";
import {
  GameEventType,
  AttackEvent,
  EntityDestroyedEvent,
  EnvironmentEnteredEvent,
  EnvironmentDamageEvent,
  EquipmentEquippedEvent,
  EquipmentUnequippedEvent,
  ExperienceGainedEvent,
  LevelUpEvent,
  StatPointSpentEvent,
  AnyGameEvent,
  StatType,
} from "@vscdc/engine";
import { GameDocumentProvider, GAME_DOCUMENT_URI } from "./gameDocumentProvider";
import { PlayerTreeProvider } from "./playerTreeProvider";
import { EquipmentTreeProvider } from "./equipmentTreeProvider";
import { InventoryTreeProvider, InventoryItem } from "./inventoryTreeProvider";
import { CursorLocationTreeProvider } from "./cursorLocationTreeProvider";
import { AbilitiesTreeProvider, formatAbilityAvailability } from "./abilitiesTreeProvider";

/**
 * Context key that indicates when the game is active
 */
export const GAME_ACTIVE_CONTEXT = "vscdc.gameActive";

/**
 * Output channels for game logging
 */
export interface GameOutputChannels {
  /** Combined log of all game events */
  gameLog: vscode.OutputChannel;
  /** Combat-specific events (attacks, damage, deaths) */
  combatLog: vscode.OutputChannel;
  /** Dialog-specific events (NPC conversations) */
  dialogLog: vscode.OutputChannel;
  /** Other events (equipment changes, etc.) */
  otherLog: vscode.OutputChannel;
}

/**
 * Controller for managing the active game session
 */
/**
 * Number of header lines in the game document before the map grid starts
 * (level name, turn count, empty line)
 */
const MAP_HEADER_LINES = 3;

export class GameController {
  private gameSession: GameSession | null = null;
  private documentProvider: GameDocumentProvider;
  private playerTreeProvider: PlayerTreeProvider;
  private equipmentTreeProvider: EquipmentTreeProvider;
  private inventoryTreeProvider: InventoryTreeProvider;
  private cursorLocationTreeProvider: CursorLocationTreeProvider;
  private abilitiesTreeProvider: AbilitiesTreeProvider;
  private outputChannels: GameOutputChannels;
  private gameEditor: vscode.TextEditor | null = null;
  private eventUnsubscribers: Array<() => void> = [];
  private disposables: vscode.Disposable[] = [];

  /** Decoration type for lava environments (orange background) */
  private lavaDecorationType: vscode.TextEditorDecorationType;
  /** Decoration type for valid ability targets while targeting */
  private targetDecorationType: vscode.TextEditorDecorationType;
  /** Decoration type for the currently highlighted ability target */
  private focusedTargetDecorationType: vscode.TextEditorDecorationType;
  /** True while an ability selection/targeting flow is open */
  private abilityFlowActive = false;

  constructor(
    private context: vscode.ExtensionContext,
    documentProvider: GameDocumentProvider,
    playerTreeProvider: PlayerTreeProvider,
    equipmentTreeProvider: EquipmentTreeProvider,
    inventoryTreeProvider: InventoryTreeProvider,
    cursorLocationTreeProvider: CursorLocationTreeProvider,
    abilitiesTreeProvider: AbilitiesTreeProvider,
    outputChannels: GameOutputChannels
  ) {
    this.documentProvider = documentProvider;
    this.playerTreeProvider = playerTreeProvider;
    this.equipmentTreeProvider = equipmentTreeProvider;
    this.inventoryTreeProvider = inventoryTreeProvider;
    this.cursorLocationTreeProvider = cursorLocationTreeProvider;
    this.abilitiesTreeProvider = abilitiesTreeProvider;
    this.outputChannels = outputChannels;

    // Create decoration types for environments
    this.lavaDecorationType = vscode.window.createTextEditorDecorationType({
      backgroundColor: "rgba(255, 100, 0, 0.5)",
    });
    this.targetDecorationType = vscode.window.createTextEditorDecorationType({
      backgroundColor: "rgba(80, 160, 255, 0.35)",
      border: "1px solid rgba(80, 160, 255, 0.8)",
    });
    this.focusedTargetDecorationType = vscode.window.createTextEditorDecorationType({
      backgroundColor: "rgba(80, 160, 255, 0.75)",
    });

    // Subscribe to cursor/selection changes to update cursor location view
    this.disposables.push(
      vscode.window.onDidChangeTextEditorSelection((event) => {
        this.handleSelectionChange(event);
      })
    );
  }

  /**
   * Start a new game session with the test level
   * @param options Optional game creation options
   */
  async startGame(options?: CreateGameOptions): Promise<void> {
    const session = createGame(options);
    await this.initializeGameSession(session);
  }

  /**
   * Start a new dungeon crawl session with a procedurally generated level
   * @param options Optional dungeon crawl options
   */
  async startDungeonCrawl(options?: CreateDungeonCrawlOptions): Promise<void> {
    const session = createDungeonCrawl(options);
    await this.initializeGameSession(session);
  }

  /**
   * Initialize a game session (shared by startGame and startDungeonCrawl)
   */
  private async initializeGameSession(session: GameSession): Promise<void> {
    this.gameSession = session;
    this.documentProvider.setGameSession(this.gameSession);
    this.playerTreeProvider.setPlayerStats(this.gameSession.getPlayerStats());
    this.equipmentTreeProvider.setEquipment(this.gameSession.engine.getPlayerEquipment());
    this.inventoryTreeProvider.setInventory(
      this.gameSession.engine.getInventory(),
      this.gameSession.engine.getInventoryCapacity()
    );
    this.abilitiesTreeProvider.setAbilities(this.gameSession.getAbilities());

    // Update cursor location to initial position
    this.updateCursorLocation();

    // Subscribe to combat events
    this.subscribeToEvents();

    // Clear and initialize all output channels
    this.outputChannels.gameLog.clear();
    this.outputChannels.gameLog.appendLine("=== Game Log ===");
    this.outputChannels.gameLog.appendLine("");
    
    this.outputChannels.combatLog.clear();
    this.outputChannels.combatLog.appendLine("=== Combat Log ===");
    this.outputChannels.combatLog.appendLine("");
    
    this.outputChannels.dialogLog.clear();
    this.outputChannels.dialogLog.appendLine("=== Dialog Log ===");
    this.outputChannels.dialogLog.appendLine("");

    this.outputChannels.otherLog.clear();
    this.outputChannels.otherLog.appendLine("=== Other Log ===");
    this.outputChannels.otherLog.appendLine("");

    // Set context to indicate game is active (must be set before revealing views
    // since views have "when": "vscdc.gameActive" condition)
    await vscode.commands.executeCommand("setContext", GAME_ACTIVE_CONTEXT, true);

    // Open the game document
    const doc = await vscode.workspace.openTextDocument(GAME_DOCUMENT_URI);
    this.gameEditor = await vscode.window.showTextDocument(doc, {
      preview: false,
      preserveFocus: false,
    });

    // Reveal the player view in the sidebar (this focuses the view container)
    await vscode.commands.executeCommand("vscdc.playerView.focus");

    // Show the game log output channel (preserveFocus=true keeps editor focused)
    this.outputChannels.gameLog.show(true);

    // Apply initial environment decorations
    this.updateEnvironmentDecorations();

    // Subscribe to document changes to update decorations
    // This ensures decorations are applied AFTER the document content has been updated
    this.disposables.push(
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.uri.toString() === GAME_DOCUMENT_URI.toString()) {
          this.updateEnvironmentDecorations();
        }
      })
    );

    vscode.window.showInformationMessage("Game started! WASD to move character, Q to use an ability, X to wait, Arrow keys or mouse to move status cursor.");
  }

  /**
   * Log a message to the combat log (and game log)
   */
  private logCombat(message: string): void {
    this.outputChannels.combatLog.appendLine(message);
    this.outputChannels.gameLog.appendLine(`[Combat] ${message}`);
  }

  /**
   * Log a message to the dialog log (and game log)
   */
  private logDialog(message: string): void {
    this.outputChannels.dialogLog.appendLine(message);
    this.outputChannels.gameLog.appendLine(`[Dialog] ${message}`);
  }

  /**
   * Log a message to the other log (and game log)
   */
  private logOther(message: string): void {
    this.outputChannels.otherLog.appendLine(message);
    this.outputChannels.gameLog.appendLine(`[Other] ${message}`);
  }

  /**
   * Subscribe to game events for combat logging
   */
  private subscribeToEvents(): void {
    if (!this.gameSession) return;

    const engine = this.gameSession.engine;

    // Subscribe to attack events
    const unsubAttack = engine.onEvent(GameEventType.ATTACK, (event: AnyGameEvent) => {
      const attackEvent = event as AttackEvent;
      const verb = attackEvent.abilityName ? `cast ${attackEvent.abilityName} on` : "attacked";
      const message = `${attackEvent.attackerName} ${verb} ${attackEvent.targetName} for ${attackEvent.damage} damage. HP: ${attackEvent.targetRemainingHp}/${attackEvent.targetMaxHp}`;
      this.logCombat(message);
    });
    this.eventUnsubscribers.push(unsubAttack);

    // Subscribe to entity destroyed events
    const unsubDestroyed = engine.onEvent(
      GameEventType.ENTITY_DESTROYED,
      (event: AnyGameEvent) => {
        const destroyedEvent = event as EntityDestroyedEvent;
        const message = `${destroyedEvent.entityName} was destroyed by ${destroyedEvent.destroyedByName}!`;
        this.logCombat(message);
      }
    );
    this.eventUnsubscribers.push(unsubDestroyed);

    // Subscribe to environment entered events
    const unsubEnvEntered = engine.onEvent(
      GameEventType.ENVIRONMENT_ENTERED,
      (event: AnyGameEvent) => {
        const envEvent = event as EnvironmentEnteredEvent;
        const message = `${envEvent.characterName} entered ${envEvent.environmentType}`;
        this.logCombat(message);
      }
    );
    this.eventUnsubscribers.push(unsubEnvEntered);

    // Subscribe to environment damage events
    const unsubEnvDamage = engine.onEvent(
      GameEventType.ENVIRONMENT_DAMAGE,
      (event: AnyGameEvent) => {
        const dmgEvent = event as EnvironmentDamageEvent;
        const message = `${dmgEvent.characterName} took ${dmgEvent.damage} damage from ${dmgEvent.environmentType}! HP: ${dmgEvent.remainingHp}/${dmgEvent.maxHp}`;
        this.logCombat(message);
      }
    );
    this.eventUnsubscribers.push(unsubEnvDamage);

    // Subscribe to equipment equipped events
    const unsubEquipped = engine.onEvent(
      GameEventType.EQUIPMENT_EQUIPPED,
      (event: AnyGameEvent) => {
        const equipEvent = event as EquipmentEquippedEvent;
        const message = `Equipped ${equipEvent.itemName} (${equipEvent.slot})`;
        this.logOther(message);
      }
    );
    this.eventUnsubscribers.push(unsubEquipped);

    // Subscribe to equipment unequipped events
    const unsubUnequipped = engine.onEvent(
      GameEventType.EQUIPMENT_UNEQUIPPED,
      (event: AnyGameEvent) => {
        const unequipEvent = event as EquipmentUnequippedEvent;
        const message = `Unequipped ${unequipEvent.itemName} (${unequipEvent.slot})`;
        this.logOther(message);
      }
    );
    this.eventUnsubscribers.push(unsubUnequipped);

    // Subscribe to experience gained events
    const unsubXpGained = engine.onEvent(
      GameEventType.EXPERIENCE_GAINED,
      (event: AnyGameEvent) => {
        const xpEvent = event as ExperienceGainedEvent;
        const message = `Gained ${xpEvent.amount} XP (${xpEvent.source}). Total: ${xpEvent.newTotal}`;
        this.logCombat(message);
      }
    );
    this.eventUnsubscribers.push(unsubXpGained);

    // Subscribe to level up events
    const unsubLevelUp = engine.onEvent(
      GameEventType.LEVEL_UP,
      (event: AnyGameEvent) => {
        const levelEvent = event as LevelUpEvent;
        const message = `LEVEL UP! Now level ${levelEvent.newLevel}. Gained ${levelEvent.statPointsGained} stat points.`;
        this.logCombat(message);
        vscode.window.showInformationMessage(
          `Level Up! You are now level ${levelEvent.newLevel}. You have stat points to spend.`
        );
      }
    );
    this.eventUnsubscribers.push(unsubLevelUp);

    // Subscribe to stat point spent events
    const unsubStatSpent = engine.onEvent(
      GameEventType.STAT_POINT_SPENT,
      (event: AnyGameEvent) => {
        const statEvent = event as StatPointSpentEvent;
        const statName = statEvent.stat === "maxHealth" ? "Max Health" : 
                        statEvent.stat === "attack" ? "Attack" : "Defense";
        const message = `Increased ${statName} to ${statEvent.newValue}. ${statEvent.remainingPoints} points remaining.`;
        this.logOther(message);
      }
    );
    this.eventUnsubscribers.push(unsubStatSpent);
  }

  /**
   * Unsubscribe from all game events
   */
  private unsubscribeFromEvents(): void {
    for (const unsub of this.eventUnsubscribers) {
      unsub();
    }
    this.eventUnsubscribers = [];
  }

  /**
   * Handle VS Code text editor selection changes
   * Updates the cursor location view when the cursor moves in the game document
   */
  private handleSelectionChange(event: vscode.TextEditorSelectionChangeEvent): void {
    // Only handle selection changes in the game document
    if (event.textEditor.document.uri.toString() !== GAME_DOCUMENT_URI.toString()) {
      return;
    }

    if (!this.gameSession) return;

    // Get the cursor position (use the active/primary selection)
    const cursorPosition = event.selections[0].active;
    const gamePosition = this.convertEditorPositionToGamePosition(cursorPosition);

    if (!gamePosition) {
      // Cursor is outside the game map area
      this.cursorLocationTreeProvider.setLocationInfo(null);
      return;
    }

    this.updateCursorLocationAtPosition(gamePosition.x, gamePosition.y);
  }

  /**
   * Convert VS Code editor position (line, character) to game world position (x, y)
   * Returns null if the editor position is outside the game map area
   */
  private convertEditorPositionToGamePosition(
    editorPosition: vscode.Position
  ): { x: number; y: number } | null {
    if (!this.gameSession) return null;

    const { level } = this.gameSession;

    // Convert editor line/character to game coordinates
    // The game map starts after MAP_HEADER_LINES header lines
    const y = editorPosition.line - MAP_HEADER_LINES;
    const x = editorPosition.character;

    // Check if the position is within the game map bounds
    if (x < 0 || x >= level.width || y < 0 || y >= level.height) {
      return null;
    }

    return { x, y };
  }

  /**
   * Convert game world position (x, y) to VS Code editor range
   * Returns a range covering a single character at the specified position
   */
  private convertGamePositionToEditorRange(x: number, y: number): vscode.Range {
    const line = y + MAP_HEADER_LINES;
    const startChar = x;
    const endChar = x + 1;
    return new vscode.Range(line, startChar, line, endChar);
  }

  /**
   * Update the cursor location tree view with info at the specified game position
   */
  private updateCursorLocationAtPosition(x: number, y: number): void {
    if (!this.gameSession) return;

    const tile = getTileAt(this.gameSession.level, x, y);

    // If tile is undefined, position is out of bounds
    if (!tile) {
      this.cursorLocationTreeProvider.setLocationInfo(null);
      return;
    }

    // Build list of entities at the cursor position
    const entitiesAtPosition: Array<{ name: string; health: { current: number; max: number } }> = [];

    // Check if player is at this position
    const playerPos = this.gameSession.engine.getPlayerPosition();
    if (playerPos.x === x && playerPos.y === y) {
      entitiesAtPosition.push({
        name: this.gameSession.engine.getPlayerName(),
        health: this.gameSession.engine.getPlayerHealth(),
      });
    }

    // Get all enemies at the cursor position
    // Note: We filter all entities rather than using getEntityAt() because
    // getEntityAt() returns only one entity, but we need to support multiple entities per square
    const enemiesAtPosition = this.gameSession
      .getEntities()
      .filter((e) => e.position.x === x && e.position.y === y);

    for (const enemy of enemiesAtPosition) {
      entitiesAtPosition.push({
        name: enemy.name,
        health: enemy.health,
      });
    }

    // Get all NPCs at the cursor position
    const npcsAtPosition = this.gameSession
      .getNPCs()
      .filter((npc) => npc.position.x === x && npc.position.y === y);

    for (const npc of npcsAtPosition) {
      entitiesAtPosition.push({
        name: npc.name,
        health: npc.health,
      });
    }

    // Get environment at this position
    const environment = this.gameSession.getEnvironmentAt({ x, y });

    this.cursorLocationTreeProvider.setLocationInfo({
      position: { x, y },
      tile,
      entities: entitiesAtPosition,
      environment,
    });
  }

  /**
   * Update the cursor location tree view based on current editor cursor
   * Called when starting a game to initialize the view
   */
  private updateCursorLocation(): void {
    if (!this.gameEditor) return;

    const cursorPosition = this.gameEditor.selection.active;
    const gamePosition = this.convertEditorPositionToGamePosition(cursorPosition);

    if (gamePosition) {
      this.updateCursorLocationAtPosition(gamePosition.x, gamePosition.y);
    } else {
      this.cursorLocationTreeProvider.setLocationInfo(null);
    }
  }

  /**
   * Update environment decorations in the game editor
   * Applies visual highlighting to environment tiles (e.g., orange background for lava)
   */
  private updateEnvironmentDecorations(): void {
    if (!this.gameEditor || !this.gameSession) return;

    const environments = this.gameSession.getEnvironments();
    const lavaRanges: vscode.Range[] = [];

    for (const env of environments) {
      if (env.type === EnvironmentType.Lava) {
        const range = this.convertGamePositionToEditorRange(env.position.x, env.position.y);
        lavaRanges.push(range);
      }
    }

    // Apply decorations to the editor
    this.gameEditor.setDecorations(this.lavaDecorationType, lavaRanges);
  }

  /**
   * Stop the current game session
   */
  stopGame(): void {
    this.unsubscribeFromEvents();
    this.gameSession = null;
    this.gameEditor = null;
    this.playerTreeProvider.setPlayerStats(null);
    this.equipmentTreeProvider.setEquipment(null);
    this.inventoryTreeProvider.setInventory([], 20);
    this.cursorLocationTreeProvider.setLocationInfo(null);
    this.abilitiesTreeProvider.setAbilities(null);
    vscode.commands.executeCommand("setContext", GAME_ACTIVE_CONTEXT, false);
  }

  /**
   * Move the player up
   */
  moveUp(): void {
    this.handleMove(0, -1);
  }

  /**
   * Move the player down
   */
  moveDown(): void {
    this.handleMove(0, 1);
  }

  /**
   * Move the player left
   */
  moveLeft(): void {
    this.handleMove(-1, 0);
  }

  /**
   * Move the player right
   */
  moveRight(): void {
    this.handleMove(1, 0);
  }

  /**
   * Handle a movement command
   */
  private async handleMove(dx: number, dy: number): Promise<void> {
    if (!this.gameSession) return;

    const result = this.gameSession.movePlayer(dx, dy);

    // Update sidebar views after any action
    this.refreshAfterAction();

    if (result.actionType === "interact" && result.interactTarget) {
      // Handle NPC interaction
      await this.handleNPCInteraction(result.interactTarget);
    } else if (!result.success && result.actionType === "blocked") {
      this.showBlockedMessage();
    }
  }

  /**
   * Handle interaction with an NPC by showing dialog
   */
  private async handleNPCInteraction(npc: NPC): Promise<void> {
    const dialogHandler = getDialogHandler(npc.type);
    if (!dialogHandler) {
      vscode.window.showInformationMessage(`No dialog available for this NPC.`);
      return;
    }

    const dialogTree = dialogHandler(npc);
    if (!dialogTree) {
      vscode.window.showInformationMessage(`${npc.name} is not talkative right now.`);
      return;
    }

    // Log dialog start
    this.logDialog(`Started conversation with ${npc.name}`);

    // Run the dialog and collect the result path
    const resultPath = await this.runDialog(npc.name, dialogTree);

    // Log dialog end
    if (resultPath === null) {
      this.logDialog(`Conversation with ${npc.name} was cancelled`);
    } else {
      this.logDialog(`Ended conversation with ${npc.name}. Path: ${resultPath.join(" → ")}`);
    }
  }

  /**
   * Run a complete dialog tree and return the path of choices made
   * @param npcName Name of the NPC for display purposes
   * @param dialogTree The dialog tree to traverse
   * @returns Array of choice texts representing the path taken, or null if cancelled
   */
  private async runDialog(npcName: string, dialogTree: DialogTree): Promise<string[] | null> {
    const resultPath: string[] = [];
    let currentNodeId: string | null = dialogTree.startNodeId;

    while (currentNodeId !== null) {
      const node = dialogTree.nodes[currentNodeId];
      if (!node) {
        break;
      }

      const selectedChoice = await this.showDialogNode(npcName, node);

      if (selectedChoice === null) {
        // User cancelled (pressed Escape)
        return null;
      }

      // Log the choice
      this.logDialog(`  ${npcName}: "${node.text}"`);
      this.logDialog(`  You: "${selectedChoice.text}"`);

      // Add choice to result path
      resultPath.push(selectedChoice.text);

      // Move to next node (null means end of dialog)
      currentNodeId = selectedChoice.nextNodeId;
    }

    return resultPath;
  }

  /**
   * Display a single dialog node and return the player's choice
   * Shows NPC text lines at the top, then a separator, then player choices
   * 
   * @param npcName Name of the NPC for the title
   * @param node The dialog node to display
   * @returns The selected option, or null if cancelled
   */
  private async showDialogNode(
    npcName: string, 
    node: DialogNode
  ): Promise<{ text: string; nextNodeId: string | null } | null> {
    // Build quick pick items:
    // 1. NPC text lines as regular items (clicking re-shows the dialog)
    // 2. Separator to divide NPC text from choices
    // 3. Player choice options
    interface DialogQuickPickItem extends vscode.QuickPickItem {
      isNpcText?: boolean;
      nextNodeId?: string | null;
      optionText?: string;
    }

    // Normalize text to array (supports both string and string[])
    const textLines = Array.isArray(node.text) ? node.text : [node.text];

    const items: DialogQuickPickItem[] = [
      // NPC dialog text lines as non-actionable items
      // If clicked, we'll detect it and re-show the same node
      ...textLines.map((line) => ({
        label: `💬 ${line}`,
        isNpcText: true,
      })),
      // Separator between NPC text and player choices
      { 
        label: "Your response",
        kind: vscode.QuickPickItemKind.Separator,
      },
      // Player choice options
      ...node.options.map((option) => ({
        label: option.text,
        nextNodeId: option.nextNodeId,
        optionText: option.text,
      })),
    ];

    const selected = await vscode.window.showQuickPick(items, {
      title: `Talking to ${npcName}`,
      ignoreFocusOut: true,
    });

    if (!selected) {
      // User cancelled (pressed Escape)
      return null;
    }

    if (selected.isNpcText) {
      // User clicked the NPC text - re-show the same dialog node
      return this.showDialogNode(npcName, node);
    }

    return {
      text: selected.optionText!,
      nextNodeId: selected.nextNodeId ?? null,
    };
  }

  /**
   * Show a message when movement is blocked
   */
  private showBlockedMessage(): void {
    // Could show a status bar message or do nothing for now
    // vscode.window.setStatusBarMessage("Can't move there!", 1000);
  }

  /**
   * Check if there's an active game session
   */
  hasActiveGame(): boolean {
    return this.gameSession !== null;
  }

  /**
   * Use a consumable item from a specific slot
   */
  useConsumable(slot: number): void {
    if (!this.gameSession) return;

    // Use the consumable
    this.gameSession.useConsumable(slot);

    // Update UI
    this.playerTreeProvider.setPlayerStats(this.gameSession.getPlayerStats());
    this.equipmentTreeProvider.setEquipment(this.gameSession.engine.getPlayerEquipment());

    vscode.window.showInformationMessage(`Used consumable from slot ${slot + 1}`);
  }

  /**
   * Remove a consumable item from a specific slot
   */
  removeConsumable(slot: number): void {
    if (!this.gameSession) return;

    // Remove the consumable
    this.gameSession.removeConsumable(slot);

    // Update UI
    this.equipmentTreeProvider.setEquipment(this.gameSession.engine.getPlayerEquipment());

    vscode.window.showInformationMessage(`Removed consumable from slot ${slot + 1}`);
  }

  /**
   * Equip an equipment item from inventory
   * @param item The inventory tree item containing the equipment to equip
   */
  equipItem(item: InventoryItem): void {
    if (!this.gameSession || !item.itemData) return;

    const equipItem = item.itemData as GameEquipmentItem;
    const engine = this.gameSession.engine;

    // Equip to the appropriate slot based on item's slot type
    switch (equipItem.slot) {
      case EquipmentSlotEnum.Armor:
        // If there's already armor equipped, move it to inventory
        const currentArmor = engine.getPlayerEquipment().armor;
        if (currentArmor) {
          if (!engine.addToInventory(currentArmor)) {
            vscode.window.showWarningMessage("Inventory is full! Cannot unequip current armor.");
            return;
          }
        }
        engine.removeFromInventory(equipItem.id);
        engine.equipArmorItem(equipItem);
        break;
      case EquipmentSlotEnum.Head:
        const currentHead = engine.getPlayerEquipment().head;
        if (currentHead) {
          if (!engine.addToInventory(currentHead)) {
            vscode.window.showWarningMessage("Inventory is full! Cannot unequip current helmet.");
            return;
          }
        }
        engine.removeFromInventory(equipItem.id);
        engine.equipHeadItem(equipItem);
        break;
      case EquipmentSlotEnum.LeftArm:
        const currentLeftArm = engine.getPlayerEquipment().leftArm;
        if (currentLeftArm) {
          if (!engine.addToInventory(currentLeftArm)) {
            vscode.window.showWarningMessage("Inventory is full! Cannot unequip current left arm item.");
            return;
          }
        }
        engine.removeFromInventory(equipItem.id);
        engine.equipLeftArmItem(equipItem);
        break;
      case EquipmentSlotEnum.RightArm:
        const currentRightArm = engine.getPlayerEquipment().rightArm;
        if (currentRightArm) {
          if (!engine.addToInventory(currentRightArm)) {
            vscode.window.showWarningMessage("Inventory is full! Cannot unequip current right arm item.");
            return;
          }
        }
        engine.removeFromInventory(equipItem.id);
        engine.equipRightArmItem(equipItem);
        break;
    }

    // Update UI
    this.equipmentTreeProvider.setEquipment(engine.getPlayerEquipment());
    this.inventoryTreeProvider.setInventory(engine.getInventory(), engine.getInventoryCapacity());
    this.playerTreeProvider.setPlayerStats(this.gameSession.getPlayerStats());

    // Equipment changes are player actions - advance the world state
    this.gameSession.onEquipmentChanged();

    // Update player stats again after enemy turns (in case player took damage)
    this.playerTreeProvider.setPlayerStats(this.gameSession.getPlayerStats());

    vscode.window.showInformationMessage(`Equipped ${equipItem.name}`);
  }

  /**
   * Equip a consumable item to a quick slot
   * @param item The inventory tree item containing the consumable to equip
   */
  async equipToConsumableSlot(item: InventoryItem): Promise<void> {
    if (!this.gameSession || !item.itemData) return;

    const consumable = item.itemData as ConsumableItem;
    const engine = this.gameSession.engine;
    const equipment = engine.getPlayerEquipment();

    // Show quick pick to select which slot
    const slotOptions = [
      { label: "Slot 1", slot: 0, current: equipment.consumables[0]?.name || "Empty" },
      { label: "Slot 2", slot: 1, current: equipment.consumables[1]?.name || "Empty" },
      { label: "Slot 3", slot: 2, current: equipment.consumables[2]?.name || "Empty" },
    ];

    const selected = await vscode.window.showQuickPick(
      slotOptions.map(opt => ({
        label: opt.label,
        description: opt.current,
        slot: opt.slot,
      })),
      {
        title: `Equip ${consumable.name} to which slot?`,
        placeHolder: "Select a consumable slot",
      }
    );

    if (!selected) return;

    // If there's already a consumable in the slot, move it to inventory
    const currentConsumable = equipment.consumables[selected.slot];
    if (currentConsumable) {
      if (!engine.addToInventory(currentConsumable)) {
        vscode.window.showWarningMessage("Inventory is full! Cannot unequip current consumable.");
        return;
      }
      engine.removeConsumableItem(selected.slot);
    }

    // Remove from inventory and equip
    engine.removeFromInventory(consumable.id);
    engine.addConsumableItem(consumable, selected.slot);

    // Update UI
    this.equipmentTreeProvider.setEquipment(engine.getPlayerEquipment());
    this.inventoryTreeProvider.setInventory(engine.getInventory(), engine.getInventoryCapacity());

    // Equipment changes are player actions - advance the world state
    this.gameSession.onEquipmentChanged();

    // Update player stats after enemy turns (in case player took damage)
    this.playerTreeProvider.setPlayerStats(this.gameSession.getPlayerStats());

    vscode.window.showInformationMessage(`Equipped ${consumable.name} to slot ${selected.slot + 1}`);
  }

  /**
   * Drop an item from inventory (removes it permanently)
   * @param item The inventory tree item to drop
   */
  async dropItem(item: InventoryItem): Promise<void> {
    if (!this.gameSession || !item.itemData) return;

    const confirmDrop = await vscode.window.showWarningMessage(
      `Are you sure you want to drop ${item.itemData.name}? This cannot be undone.`,
      { modal: true },
      "Drop"
    );

    if (confirmDrop !== "Drop") return;

    const engine = this.gameSession.engine;
    engine.removeFromInventory(item.itemData.id);

    // Update UI
    this.inventoryTreeProvider.setInventory(engine.getInventory(), engine.getInventoryCapacity());

    vscode.window.showInformationMessage(`Dropped ${item.itemData.name}`);
  }

  /**
   * Open the level up dialog to spend stat points
   * Shows a Quick Pick dialog allowing the player to allocate stat points
   */
  async spendStatPoints(): Promise<void> {
    if (!this.gameSession) return;

    const engine = this.gameSession.engine;
    
    while (engine.canSpendStatPoints()) {
      const stats = this.gameSession.getPlayerStats();
      const remainingPoints = stats.statPoints;

      const options: Array<{ label: string; description: string; stat: StatType }> = [
        {
          label: "$(heart) +5 Max Health",
          description: `Current: ${stats.health.max}`,
          stat: "maxHealth",
        },
        {
          label: "$(symbol-misc) +1 Attack",
          description: `Current: ${stats.attack}`,
          stat: "attack",
        },
        {
          label: "$(shield) +1 Defense",
          description: `Current: ${stats.defense}`,
          stat: "defense",
        },
      ];

      const selected = await vscode.window.showQuickPick(options, {
        title: `Spend Stat Point (${remainingPoints} remaining)`,
        placeHolder: "Choose a stat to increase",
        ignoreFocusOut: true,
      });

      if (!selected) {
        // User cancelled - that's fine, they can spend later
        break;
      }

      // Spend the point
      engine.spendStatPoint(selected.stat);

      // Update UI
      this.playerTreeProvider.setPlayerStats(this.gameSession.getPlayerStats());
    }
  }

  // ============================================
  // Abilities
  // ============================================

  /**
   * Refresh the player, equipment, and ability views plus cursor location
   * after a turn-consuming action
   */
  private refreshAfterAction(): void {
    if (!this.gameSession) return;
    this.playerTreeProvider.setPlayerStats(this.gameSession.getPlayerStats());
    this.equipmentTreeProvider.setEquipment(this.gameSession.engine.getPlayerEquipment());
    this.abilitiesTreeProvider.setAbilities(this.gameSession.getAbilities());
    this.updateCursorLocation();
  }

  /**
   * Use an ability: choose the ability (unless given), then choose a target
   * from the enemies currently in range and line of sight. Valid targets are
   * highlighted on the map while choosing. Cancelling consumes no turn.
   * @param abilityId Optional ability to use (e.g. when clicked in the sidebar)
   */
  async useAbility(abilityId?: string): Promise<void> {
    if (!this.gameSession || this.abilityFlowActive) return;
    const session = this.gameSession;
    this.abilityFlowActive = true;
    try {
      const ability = abilityId
        ? session.getAbilities().find((a) => a.definition.id === abilityId)
        : await this.pickAbility(session.getAbilities());
      if (!ability || this.gameSession !== session) return;

      if (!ability.ready) {
        vscode.window.showInformationMessage(
          `${ability.definition.name} is recharging (${formatAbilityAvailability(ability)}).`
        );
        return;
      }

      const targets = session.getAbilityTargets(ability.definition.id);
      if (targets.length === 0) {
        vscode.window.showInformationMessage(
          `No enemies in range (${ability.definition.range}) and line of sight for ${ability.definition.name}.`
        );
        return;
      }

      const target = await this.pickAbilityTarget(ability, targets);
      if (!target || this.gameSession !== session) return;

      const result = session.useAbility(ability.definition.id, target.enemy.id);
      if (!result.success) {
        vscode.window.showWarningMessage(
          `${ability.definition.name} failed: ${describeAbilityFailure(result.reason)}.`
        );
      }
      this.refreshAfterAction();
    } finally {
      this.clearTargetDecorations();
      this.abilityFlowActive = false;
    }
  }

  /**
   * Spend a turn without moving (lets ability cooldowns recover)
   */
  waitTurn(): void {
    if (!this.gameSession || this.abilityFlowActive) return;
    this.gameSession.wait();
    this.refreshAfterAction();
  }

  /**
   * Show a quick pick of learned abilities
   * @returns The chosen ability, or undefined if cancelled or none are known
   */
  private async pickAbility(abilities: AbilityStatus[]): Promise<AbilityStatus | undefined> {
    if (abilities.length === 0) {
      vscode.window.showInformationMessage("You don't know any abilities yet.");
      return undefined;
    }
    const items = abilities.map((status) => ({
      label: `${status.ready ? "$(zap)" : "$(watch)"} ${status.definition.name}`,
      description: formatAbilityAvailability(status),
      detail: `${status.definition.description} Range ${status.definition.range}, cooldown ${status.definition.cooldown}.`,
      status,
    }));
    const selected = await vscode.window.showQuickPick(items, {
      title: "Use Ability",
      placeHolder: "Choose an ability",
    });
    return selected?.status;
  }

  /**
   * Highlight valid targets and show a quick pick to choose one
   * @returns The chosen target, or undefined if cancelled
   */
  private async pickAbilityTarget(
    ability: AbilityStatus,
    targets: AbilityTarget[]
  ): Promise<AbilityTarget | undefined> {
    this.showTargetDecorations(targets);
    const items = targets.map((target) => ({
      label: `${target.enemy.displayChar} ${target.enemy.name}`,
      description: `${target.predictedDamage} dmg · HP ${target.enemy.health.current}/${target.enemy.health.max}`,
      detail:
        `Distance ${target.distance}` +
        (target.predictedDamage >= target.enemy.health.current ? " · lethal" : ""),
      target,
    }));
    const selected = await vscode.window.showQuickPick(items, {
      title: `${ability.definition.name}: choose a target`,
      placeHolder: "Highlighted enemies are in range and line of sight",
      onDidSelectItem: (item) => {
        const focused = (item as (typeof items)[number]).target;
        this.showFocusedTargetDecoration(focused);
      },
    });
    return selected?.target;
  }

  /**
   * Highlight all valid ability targets on the map
   */
  private showTargetDecorations(targets: AbilityTarget[]): void {
    if (!this.gameEditor) return;
    const ranges = targets.map((t) =>
      this.convertGamePositionToEditorRange(t.enemy.position.x, t.enemy.position.y)
    );
    this.gameEditor.setDecorations(this.targetDecorationType, ranges);
  }

  /**
   * Emphasize the target currently highlighted in the quick pick
   */
  private showFocusedTargetDecoration(target: AbilityTarget): void {
    if (!this.gameEditor) return;
    const range = this.convertGamePositionToEditorRange(target.enemy.position.x, target.enemy.position.y);
    this.gameEditor.setDecorations(this.focusedTargetDecorationType, [range]);
  }

  /**
   * Remove all ability targeting highlights
   */
  private clearTargetDecorations(): void {
    if (!this.gameEditor) return;
    this.gameEditor.setDecorations(this.targetDecorationType, []);
    this.gameEditor.setDecorations(this.focusedTargetDecorationType, []);
  }

  dispose(): void {
    this.stopGame();
    this.lavaDecorationType.dispose();
    this.targetDecorationType.dispose();
    this.focusedTargetDecorationType.dispose();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables = [];
  }
}

/**
 * Human-readable explanation for a rejected ability use
 */
function describeAbilityFailure(reason: AbilityFailureReason): string {
  switch (reason) {
    case "unknown_ability":
      return "you don't know that ability";
    case "on_cooldown":
      return "it is still recharging";
    case "invalid_target":
      return "the target is gone";
    case "out_of_range":
      return "the target is out of range";
    case "no_line_of_sight":
      return "the target is not in line of sight";
    case "player_dead":
      return "you are dead";
  }
}
