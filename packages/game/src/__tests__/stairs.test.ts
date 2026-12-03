import { describe, expect, it, vi } from "vitest";
import { GameEventType } from "@vscdc/engine";
import { createGame, getTileAt, isWalkable, TileType } from "../index";

describe("demo stairs", () => {
  it("transitions in both directions in one turn and preserves floor and player state", () => {
    const game = createGame({ excludeEnemies: true });
    const firstLevel = game.level;
    const stairs = getTileAt(firstLevel, 5, 4);
    expect(stairs?.type).toBe(TileType.StairsDown);
    expect(stairs?.displayChar).toBe(">");
    expect(isWalkable(firstLevel, 5, 4)).toBe(true);

    game.movePlayer(-1, 0);
    game.movePlayer(0, -1); // Damage the first floor's dummy.
    const dummy = game.getEntityAt({ x: 2, y: 2 });
    const player = game.engine.getState().player;
    const destroyed = vi.fn();
    game.engine.onEvent(GameEventType.ENTITY_DESTROYED, destroyed);

    game.engine.movePlayerTo(4, 4);
    const turn = game.engine.getTurnCount();
    expect(game.movePlayer(1, 0)).toEqual({ success: true, actionType: "move" });
    expect(game.engine.getTurnCount()).toBe(turn + 1);
    expect(game.level.name).toBe("Test Level 2");
    expect(game.engine.getPlayerPosition()).toEqual({ x: 1, y: 1 });
    expect(getTileAt(game.level, 1, 1)?.type).toBe(TileType.StairsUp);
    expect(getTileAt(game.level, 1, 1)?.displayChar).toBe("<");
    expect(isWalkable(game.level, 1, 1)).toBe(true);
    expect(game.getEntities()).toHaveLength(1);
    expect(game.getEntityAt({ x: 4, y: 3 })?.name).toBe("Target Dummy");
    expect(game.getNPCs()).toHaveLength(0);
    expect(game.getEnvironments()).toHaveLength(0);
    expect(game.engine.getState().player).toEqual({ ...player, position: { x: 1, y: 1 } });
    expect(destroyed).not.toHaveBeenCalled();

    // Leaving the arrival tile does not immediately retrigger it.
    game.movePlayer(1, 0);
    expect(game.level.name).toBe("Test Level 2");
    game.movePlayer(-1, 0);
    expect(game.level).toBe(firstLevel);
    expect(game.engine.getPlayerPosition()).toEqual({ x: 5, y: 4 });
    expect(game.getEntityAt({ x: 2, y: 2 })).toEqual(dummy);
    expect(game.getNPCAt({ x: 1, y: 2 })?.name).toBe("Sage");
    expect(game.getEnvironmentAt({ x: 4, y: 1 })?.type).toBe("lava");
    expect(destroyed).not.toHaveBeenCalled();

    // Floor-local changes persist on a subsequent visit.
    game.movePlayer(-1, 0);
    game.movePlayer(1, 0);
    game.engine.movePlayerTo(4, 2);
    game.movePlayer(0, 1);
    expect(game.getEntityAt({ x: 4, y: 3 })?.health.current).toBe(5);
    game.engine.movePlayerTo(2, 1);
    game.movePlayer(-1, 0);
    game.movePlayer(-1, 0);
    game.movePlayer(1, 0);
    expect(game.getEntityAt({ x: 4, y: 3 })?.health.current).toBe(5);
  });

  it("does not use a stair while an enemy blocks it", () => {
    const game = createGame({ excludeEnemies: true });
    const dummy = game.getEntities()[0];
    game.engine.moveEntity(dummy.id, { x: 5, y: 4 });
    game.engine.movePlayerTo(4, 4);
    expect(game.movePlayer(1, 0).actionType).toBe("attack");
    expect(game.level.name).toBe("Test Level");
    expect(game.engine.getPlayerPosition()).toEqual({ x: 4, y: 4 });
  });
});
