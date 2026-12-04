import { describe, it, expect } from "vitest";
import {
  createGame,
  createDungeonCrawl,
  createArcBolt,
  createPowerStrike,
  hasLineOfSight,
  createTestLevel,
  TileType,
  ARC_BOLT_ID,
  POWER_STRIKE_ID,
  BASE_ENEMY_XP,
  Level,
  Enemy,
} from "../index";
import { validateAbilityDefinition, GameEventType, ExperienceGainedEvent } from "@vscdc/engine";

/** Open 7x7 room with an interior wall tile at (3, 2) */
function levelWithWall(): Level {
  const level = createTestLevel();
  level.tiles[2][3] = { ...level.tiles[2][3], type: TileType.Wall };
  return level;
}

function weakEnemy(position: { x: number; y: number }, id = "weak"): Enemy {
  return {
    id,
    name: "Weakling",
    type: "test",
    position,
    displayChar: "w",
    color: "red",
    health: { current: 2, max: 2 },
    attack: 0,
    defense: 0,
    level: 1,
  };
}

describe("ability content", () => {
  it("Arc Bolt and Power Strike are valid definitions", () => {
    expect(validateAbilityDefinition(createArcBolt())).toBeNull();
    expect(validateAbilityDefinition(createPowerStrike())).toBeNull();
  });

  it("Power Strike scales with player attack", () => {
    const game = createGame({ excludeEnemies: true });
    game.engine.learnAbility(createPowerStrike());
    game.movePlayer(0, -1); // to (3,2), adjacent to the dummy at (2,2)
    const expected = 2 + game.engine.getPlayerAttack() - 1;
    expect(game.getAbilityTargets(POWER_STRIKE_ID)[0].predictedDamage).toBe(expected);
  });
});

describe("hasLineOfSight", () => {
  const level = levelWithWall();

  it("is clear across open floor", () => {
    expect(hasLineOfSight(level, { x: 1, y: 1 }, { x: 5, y: 5 })).toBe(true);
  });

  it("is blocked by an intermediate wall", () => {
    expect(hasLineOfSight(level, { x: 3, y: 1 }, { x: 3, y: 4 })).toBe(false);
  });

  it("ignores the endpoints themselves", () => {
    expect(hasLineOfSight(level, { x: 3, y: 1 }, { x: 3, y: 2 })).toBe(true);
  });

  it("blocks diagonal corner-cutting between two walls", () => {
    const pinched = createTestLevel();
    pinched.tiles[2][3] = { ...pinched.tiles[2][3], type: TileType.Wall };
    pinched.tiles[3][2] = { ...pinched.tiles[3][2], type: TileType.Wall };
    expect(hasLineOfSight(pinched, { x: 2, y: 2 }, { x: 3, y: 3 })).toBe(false);
  });
});

describe("GameSession abilities", () => {
  it("both factories grant Arc Bolt, ready to use", () => {
    for (const game of [createGame(), createDungeonCrawl({ seed: 42 })]) {
      const abilities = game.getAbilities();
      expect(abilities.map((a) => a.definition.id)).toEqual([ARC_BOLT_ID]);
      expect(abilities[0].ready).toBe(true);
    }
  });

  it("lists in-range targets nearest first with predicted damage", () => {
    const game = createGame();
    const targets = game.getAbilityTargets(ARC_BOLT_ID);
    expect(targets.map((t) => [t.enemy.name, t.distance, t.predictedDamage])).toEqual([
      ["Target Dummy", 2, 3],
      ["Goblin", 4, 4],
    ]);
  });

  it("never lists NPCs, even when in range", () => {
    const game = createGame({ excludeEnemies: true });
    const ids = game.getAbilityTargets(ARC_BOLT_ID).map((t) => t.enemy.id);
    expect(game.getNPCs().length).toBeGreaterThan(0);
    for (const npc of game.getNPCs()) {
      expect(ids).not.toContain(npc.id);
      expect(game.useAbility(ARC_BOLT_ID, npc.id)).toEqual({ success: false, reason: "invalid_target" });
    }
  });

  it("excludes enemies beyond range", () => {
    const level = createTestLevel();
    const game = createGame({ excludeEnemies: true });
    game.engine.movePlayerTo(1, 1);
    game.engine.addEntity(weakEnemy({ x: level.width - 2, y: level.height - 2 })); // distance 8
    expect(game.getAbilityTargets(ARC_BOLT_ID).map((t) => t.enemy.id)).not.toContain("weak");
    expect(game.useAbility(ARC_BOLT_ID, "weak")).toEqual({ success: false, reason: "out_of_range" });
  });

  it("returns no targets for an unknown ability", () => {
    expect(createGame().getAbilityTargets("nope")).toEqual([]);
  });

  it("casting Arc Bolt damages the dummy for 3 and advances one turn", () => {
    const game = createGame({ excludeEnemies: true });
    const dummy = game.getEntities()[0];
    const turn = game.engine.getTurnCount();

    const result = game.useAbility(ARC_BOLT_ID, dummy.id);

    expect(result).toMatchObject({ success: true, damage: 3, targetDestroyed: false });
    expect(game.engine.getEntityById(dummy.id)?.health.current).toBe(3);
    expect(game.engine.getTurnCount()).toBe(turn + 1);
    expect(game.getAbilities()[0].cooldownRemaining).toBe(2);
  });

  it("rejects a target behind a wall", () => {
    const game = createGame({ excludeEnemies: true });
    game.level.tiles[3][4] = { ...game.level.tiles[3][4], type: TileType.Wall };
    game.engine.addEntity(weakEnemy({ x: 5, y: 3 }));
    expect(game.useAbility(ARC_BOLT_ID, "weak")).toEqual({ success: false, reason: "no_line_of_sight" });
    expect(game.getAbilityTargets(ARC_BOLT_ID).map((t) => t.enemy.id)).not.toContain("weak");
  });

  it("awards kill XP exactly once", () => {
    const game = createGame({ excludeEnemies: true });
    game.engine.addEntity(weakEnemy({ x: 5, y: 3 }));
    const gains: number[] = [];
    game.engine.onEvent(GameEventType.EXPERIENCE_GAINED, (e) => {
      gains.push((e as ExperienceGainedEvent).amount);
    });

    const result = game.useAbility(ARC_BOLT_ID, "weak");

    expect(result).toMatchObject({ success: true, targetDestroyed: true });
    expect(game.engine.getEntityById("weak")).toBeUndefined();
    expect(gains).toEqual([BASE_ENEMY_XP]);
  });

  it("enemies act after a successful cast but not after a rejected one", () => {
    const game = createGame();
    const goblinStart = () => game.getEntities().find((e) => e.type === "goblin")!.position;
    const before = { ...goblinStart() };

    game.useAbility(ARC_BOLT_ID, "missing");
    expect(goblinStart()).toEqual(before);

    const dummy = game.getEntities().find((e) => e.type === "target_dummy")!;
    game.useAbility(ARC_BOLT_ID, dummy.id);
    expect(goblinStart()).not.toEqual(before);
  });

  it("wait advances the turn and ticks cooldowns", () => {
    const game = createGame({ excludeEnemies: true });
    const dummy = game.getEntities()[0];
    game.useAbility(ARC_BOLT_ID, dummy.id);
    expect(game.useAbility(ARC_BOLT_ID, dummy.id)).toEqual({ success: false, reason: "on_cooldown" });

    game.wait();
    game.wait();

    expect(game.getAbilities()[0].ready).toBe(true);
    expect(game.useAbility(ARC_BOLT_ID, dummy.id)).toMatchObject({ success: true, targetDestroyed: true });
  });
});
