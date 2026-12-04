import { describe, it, expect, vi } from "vitest";
import { AbilityStatus, createArcBolt } from "@vscdc/game";

vi.mock("vscode", () => {
  class MockEventEmitter<T> {
    event = vi.fn();
    fire = vi.fn();
    dispose = vi.fn();
  }

  return {
    EventEmitter: MockEventEmitter,
    TreeItem: class {
      label: string;
      collapsibleState?: number;
      constructor(label: string, collapsibleState?: number) {
        this.label = label;
        this.collapsibleState = collapsibleState;
      }
    },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ThemeIcon: class {
      constructor(public readonly id: string) {}
    },
  };
});

import {
  AbilitiesTreeProvider,
  AbilityItem,
  formatAbilityAvailability,
  resolveAbilityIdArgument,
} from "../abilitiesTreeProvider";

function status(cooldownRemaining: number): AbilityStatus {
  return {
    definition: createArcBolt(),
    readyAtTurn: 0,
    cooldownRemaining,
    ready: cooldownRemaining === 0,
  };
}

describe("AbilitiesTreeProvider", () => {
  it("shows nothing without a game", async () => {
    expect(await new AbilitiesTreeProvider().getChildren()).toEqual([]);
  });

  it("shows each ability with availability and a use command", async () => {
    const provider = new AbilitiesTreeProvider();
    provider.setAbilities([status(0), status(2)]);

    const [ready, cooling] = await provider.getChildren();

    expect(ready.label).toBe("Arc Bolt");
    expect(ready.description).toBe("Ready");
    expect(ready.contextValue).toBe("abilityReady");
    expect(ready.command).toMatchObject({ command: "vscdc.useAbility", arguments: ["arc_bolt"] });
    expect(cooling.description).toBe("2 turns");
    expect(cooling.contextValue).toBe("abilityCooldown");
  });

  it("formats a single remaining turn without plural", () => {
    expect(formatAbilityAvailability(status(1))).toBe("1 turn");
  });

  it("resolves ability IDs from strings and tree items only", () => {
    expect(resolveAbilityIdArgument("arc_bolt")).toBe("arc_bolt");
    expect(resolveAbilityIdArgument(new AbilityItem(status(0)))).toBe("arc_bolt");
    expect(resolveAbilityIdArgument({ path: "/x" })).toBeUndefined();
    expect(resolveAbilityIdArgument(undefined)).toBeUndefined();
  });
});
