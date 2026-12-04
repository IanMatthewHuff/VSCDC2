/**
 * Ability system - shared actions and pure helpers for active abilities
 *
 * Abilities are game-agnostic: the engine knows how to validate a definition,
 * track cooldowns, and resolve effects. Concrete abilities (names, numbers)
 * live in the game package.
 */

import { createAction } from "@reduxjs/toolkit";
import { AbilityDefinition, LearnedAbility, Position } from "./types";

/**
 * Payload for a committed ability use. Handled by several slices so that
 * damage, cooldown, and turn advancement are applied as one atomic update.
 */
export interface AbilityUsedPayload {
  abilityId: string;
  abilityName: string;
  attackerId: string;
  attackerName: string;
  targetId: string;
  targetName: string;
  /** Target's max HP (kept for reporting since lethal hits remove the target) */
  targetMaxHp: number;
  /** Damage to apply to the target (already reduced by defense) */
  damage: number;
  /** Turn count at which the ability becomes ready again */
  readyAtTurn: number;
}

/**
 * Shared action dispatched when the player successfully uses an ability
 */
export const abilityUsed = createAction<AbilityUsedPayload>("abilities/abilityUsed");

/**
 * Reasons an ability use can be rejected
 */
export type AbilityFailureReason =
  | "unknown_ability"
  | "on_cooldown"
  | "invalid_target"
  | "out_of_range"
  | "no_line_of_sight"
  | "player_dead";

/**
 * Availability snapshot of a learned ability
 */
export interface AbilityStatus {
  definition: AbilityDefinition;
  readyAtTurn: number;
  /** Turn-advancing actions remaining until ready (0 when ready) */
  cooldownRemaining: number;
  ready: boolean;
}

/**
 * Validate an ability definition.
 * @param definition The definition to validate
 * @returns An error message, or null if the definition is valid
 */
export function validateAbilityDefinition(definition: AbilityDefinition): string | null {
  if (typeof definition.id !== "string" || definition.id.trim() === "") {
    return "Ability id must be a non-empty string";
  }
  if (definition.targeting !== "enemy") {
    return `Unsupported targeting: ${String(definition.targeting)}`;
  }
  if (!isNonNegativeInteger(definition.range) || definition.range < 1) {
    return "Ability range must be a positive integer";
  }
  if (!isNonNegativeInteger(definition.cooldown)) {
    return "Ability cooldown must be a non-negative integer";
  }
  if (definition.effect?.type !== "damage") {
    return `Unsupported effect: ${String(definition.effect?.type)}`;
  }
  if (!isNonNegativeInteger(definition.effect.power)) {
    return "Ability power must be a non-negative integer";
  }
  return null;
}

/**
 * Build the availability status of a learned ability at a given turn.
 * @param ability The learned ability
 * @param currentTurn The current turn count
 */
export function getAbilityStatus(ability: LearnedAbility, currentTurn: number): AbilityStatus {
  const cooldownRemaining = Math.max(0, ability.readyAtTurn - currentTurn);
  return {
    definition: ability.definition,
    readyAtTurn: ability.readyAtTurn,
    cooldownRemaining,
    ready: cooldownRemaining === 0,
  };
}

/**
 * Compute the raw attack power of an ability's damage effect.
 * @param definition The ability definition
 * @param playerAttack The player's total attack (used by attack-scaling effects)
 */
export function getAbilityPower(definition: AbilityDefinition, playerAttack: number): number {
  const { effect } = definition;
  return effect.power + (effect.addPlayerAttack ? playerAttack : 0);
}

/**
 * Compute ability damage against a target: power - defense (minimum 0).
 */
export function calculateAbilityDamage(power: number, targetDefense: number): number {
  return Math.max(0, power - targetDefense);
}

/**
 * Manhattan distance between two positions
 */
export function manhattanDistance(a: Position, b: Position): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
