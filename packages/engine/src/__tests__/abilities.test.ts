import { describe, it, expect } from "vitest";
import {
  GameEngine,
  GameEventType,
  Enemy,
  AbilityDefinition,
  AttackEvent,
  AbilityUsedEvent,
  EntityDestroyedEvent,
  validateAbilityDefinition,
} from "../index";

function bolt(overrides: Partial<AbilityDefinition> = {}): AbilityDefinition {
  return {
    id: "bolt",
    name: "Bolt",
    description: "Test bolt",
    targeting: "enemy",
    range: 3,
    cooldown: 2,
    effect: { type: "damage", power: 4 },
    ...overrides,
  };
}

function enemy(overrides: Partial<Enemy> = {}): Enemy {
  return {
    id: "e1",
    name: "Dummy",
    type: "test",
    position: { x: 2, y: 0 },
    displayChar: "D",
    color: "red",
    health: { current: 10, max: 10 },
    level: 1,
    defense: 1,
    ...overrides,
  };
}

/** Engine with the player at (0,0), one enemy, and the bolt learned */
function setup(enemyOverrides: Partial<Enemy> = {}, def: AbilityDefinition = bolt()): GameEngine {
  const engine = new GameEngine();
  engine.movePlayerTo(0, 0);
  engine.addEntity(enemy(enemyOverrides));
  engine.learnAbility(def);
  return engine;
}

describe("ability definitions", () => {
  it("accepts a valid definition", () => {
    expect(validateAbilityDefinition(bolt())).toBeNull();
  });

  it.each([
    ["empty id", bolt({ id: " " })],
    ["zero range", bolt({ range: 0 })],
    ["fractional range", bolt({ range: 1.5 })],
    ["negative cooldown", bolt({ cooldown: -1 })],
    ["negative power", bolt({ effect: { type: "damage", power: -2 } })],
  ])("rejects %s", (_label, def) => {
    expect(validateAbilityDefinition(def)).not.toBeNull();
    expect(new GameEngine().learnAbility(def)).toBe(false);
  });

  it("does not learn the same ability twice", () => {
    const engine = new GameEngine();
    expect(engine.learnAbility(bolt())).toBe(true);
    expect(engine.learnAbility(bolt({ name: "Other" }))).toBe(false);
    expect(engine.getAbilities()).toHaveLength(1);
    expect(engine.getAbilities()[0].definition.name).toBe("Bolt");
  });

  it("newly learned abilities are ready", () => {
    const status = setup().getAbility("bolt");
    expect(status?.ready).toBe(true);
    expect(status?.cooldownRemaining).toBe(0);
  });
});

describe("useAbility", () => {
  it("deals power minus defense and consumes exactly one turn", () => {
    const engine = setup();
    const turn = engine.getTurnCount();

    const result = engine.useAbility("bolt", "e1");

    expect(result).toMatchObject({ success: true, damage: 3, targetDestroyed: false });
    expect(engine.getEntityById("e1")?.health.current).toBe(7);
    expect(engine.getTurnCount()).toBe(turn + 1);
  });

  it("adds player attack for attack-scaling effects", () => {
    const engine = setup({}, bolt({ effect: { type: "damage", power: 2, addPlayerAttack: true } }));
    const expected = 2 + engine.getPlayerAttack() - 1;
    expect(engine.getAbilityDamage("bolt", "e1")).toBe(expected);
    expect(engine.useAbility("bolt", "e1")).toMatchObject({ success: true, damage: expected });
  });

  it("deals zero damage when defense exceeds power", () => {
    const engine = setup({ defense: 10 });
    expect(engine.useAbility("bolt", "e1")).toMatchObject({ success: true, damage: 0 });
    expect(engine.getEntityById("e1")?.health.current).toBe(10);
  });

  it("starts the cooldown and becomes ready after `cooldown` turns", () => {
    const engine = setup();
    engine.useAbility("bolt", "e1");

    expect(engine.getAbility("bolt")?.cooldownRemaining).toBe(2);
    expect(engine.useAbility("bolt", "e1")).toEqual({ success: false, reason: "on_cooldown" });

    engine.waitTurn();
    expect(engine.getAbility("bolt")?.cooldownRemaining).toBe(1);
    expect(engine.getAbility("bolt")?.ready).toBe(false);

    engine.waitTurn();
    expect(engine.getAbility("bolt")?.ready).toBe(true);
    expect(engine.useAbility("bolt", "e1").success).toBe(true);
  });

  it("zero-cooldown abilities can be used every turn", () => {
    const engine = setup({}, bolt({ cooldown: 0 }));
    expect(engine.useAbility("bolt", "e1").success).toBe(true);
    expect(engine.useAbility("bolt", "e1").success).toBe(true);
  });

  it("respects range boundaries", () => {
    expect(setup({ position: { x: 3, y: 0 } }).useAbility("bolt", "e1").success).toBe(true);
    expect(setup({ position: { x: 2, y: 2 } }).useAbility("bolt", "e1")).toEqual({
      success: false,
      reason: "out_of_range",
    });
  });

  it.each([
    ["unknown ability", "nope", "e1", "unknown_ability"],
    ["missing target", "bolt", "ghost", "invalid_target"],
  ])("rejects %s without changing state", (_label, abilityId, targetId, reason) => {
    const engine = setup();
    const before = engine.getState();
    expect(engine.useAbility(abilityId, targetId)).toEqual({ success: false, reason });
    expect(engine.getState()).toBe(before);
  });

  it("rejects use when the player is dead", () => {
    const engine = setup({ attack: 100, position: { x: 1, y: 0 } });
    engine.enemyAttackPlayer("e1");
    expect(engine.getPlayerHealth().current).toBe(0);
    expect(engine.useAbility("bolt", "e1")).toEqual({ success: false, reason: "player_dead" });
  });

  it("removes a killed target and emits attack, ability, and destroyed events", () => {
    const engine = setup({ health: { current: 3, max: 10 } });
    const order: GameEventType[] = [];
    const attacks: AttackEvent[] = [];
    const uses: AbilityUsedEvent[] = [];
    const destroyed: EntityDestroyedEvent[] = [];
    engine.onEvent(GameEventType.ATTACK, (e) => {
      order.push(e.type);
      attacks.push(e as AttackEvent);
    });
    engine.onEvent(GameEventType.ABILITY_USED, (e) => {
      order.push(e.type);
      uses.push(e as AbilityUsedEvent);
    });
    engine.onEvent(GameEventType.ENTITY_DESTROYED, (e) => {
      order.push(e.type);
      destroyed.push(e as EntityDestroyedEvent);
    });

    const result = engine.useAbility("bolt", "e1");

    expect(result).toMatchObject({ success: true, targetDestroyed: true });
    expect(engine.getEntityById("e1")).toBeUndefined();
    expect(order).toEqual([GameEventType.ATTACK, GameEventType.ABILITY_USED, GameEventType.ENTITY_DESTROYED]);
    expect(attacks[0]).toMatchObject({
      abilityId: "bolt",
      abilityName: "Bolt",
      damage: 3,
      targetRemainingHp: 0,
      targetMaxHp: 10,
    });
    expect(uses[0]).toMatchObject({ abilityId: "bolt", damage: 3, cooldownRemaining: 2 });
    expect(destroyed[0].entityId).toBe("e1");
  });
});
