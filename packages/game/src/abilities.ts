/**
 * Ability content - concrete spells and techniques, plus targeting rules
 *
 * The engine resolves damage, range, and cooldowns; this module supplies the
 * actual abilities and the game's line-of-sight rule for ranged targeting.
 */

import { AbilityDefinition, Enemy, Position, manhattanDistance } from "@vscdc/engine";
import { Level, isWalkable } from "./level";

// ============================================
// Ability Definitions
// ============================================

/** ID of the Arc Bolt spell */
export const ARC_BOLT_ID = "arc_bolt";

/** ID of the Power Strike technique */
export const POWER_STRIKE_ID = "power_strike";

/**
 * Arc Bolt - mage spell. A ranged bolt that ignores your weapon.
 * Range 4, power 4, cooldown 2.
 */
export function createArcBolt(): AbilityDefinition {
  return {
    id: ARC_BOLT_ID,
    name: "Arc Bolt",
    description: "Hurl crackling energy at an enemy in line of sight (range 4, 4 power).",
    targeting: "enemy",
    range: 4,
    cooldown: 2,
    effect: { type: "damage", power: 4 },
  };
}

/**
 * Power Strike - warrior technique. A heavy melee blow that adds your attack.
 * Range 1, power 2 + attack, cooldown 3.
 */
export function createPowerStrike(): AbilityDefinition {
  return {
    id: POWER_STRIKE_ID,
    name: "Power Strike",
    description: "A heavy blow against an adjacent enemy (attack + 2 power).",
    targeting: "enemy",
    range: 1,
    cooldown: 3,
    effect: { type: "damage", power: 2, addPlayerAttack: true },
  };
}

// ============================================
// Targeting
// ============================================

/**
 * A valid target for an ability, with the information needed to choose wisely
 */
export interface AbilityTarget {
  enemy: Enemy;
  /** Manhattan distance from the player */
  distance: number;
  /** Damage the ability would deal right now */
  predictedDamage: number;
}

/**
 * Check whether there is an unobstructed line between two positions.
 * Uses Bresenham's line; every intermediate tile must be walkable. Diagonal
 * steps are blocked when both orthogonal neighbors are walls (no corner
 * cutting). Endpoints are not checked, and entities never block sight.
 * @param level The level to test against
 * @param from Start position
 * @param to End position
 * @returns true if the line is clear
 */
export function hasLineOfSight(level: Level, from: Position, to: Position): boolean {
  const points = getLinePoints(from, to);
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    if (prev.x !== curr.x && prev.y !== curr.y) {
      const sideA = isWalkable(level, curr.x, prev.y);
      const sideB = isWalkable(level, prev.x, curr.y);
      if (!sideA && !sideB) {
        return false;
      }
    }
    const isEndpoint = i === points.length - 1;
    if (!isEndpoint && !isWalkable(level, curr.x, curr.y)) {
      return false;
    }
  }
  return true;
}

/**
 * Check whether an enemy is a legal ability target from a position:
 * within Manhattan range and in line of sight.
 */
export function isTargetInReach(
  level: Level,
  from: Position,
  target: Position,
  range: number
): boolean {
  return manhattanDistance(from, target) <= range && hasLineOfSight(level, from, target);
}

/**
 * Compute the tiles on a Bresenham line from `from` to `to`, inclusive
 */
function getLinePoints(from: Position, to: Position): Position[] {
  const points: Position[] = [];
  let x = from.x;
  let y = from.y;
  const dx = Math.abs(to.x - from.x);
  const dy = -Math.abs(to.y - from.y);
  const sx = from.x < to.x ? 1 : -1;
  const sy = from.y < to.y ? 1 : -1;
  let err = dx + dy;

  for (;;) {
    points.push({ x, y });
    if (x === to.x && y === to.y) {
      return points;
    }
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}
