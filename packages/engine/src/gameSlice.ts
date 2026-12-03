/**
 * Game slice - manages global game state
 */

import { createAction, createSlice } from "@reduxjs/toolkit";
import { EntityState, EnvironmentState, Position } from "./types";

/** Replace floor-local state and move the player as one turn. */
export const changeLevel = createAction<{
  position: Position;
  entities: EntityState;
  environments: EnvironmentState;
}>("game/changeLevel");

const initialGameState = {
  turnCount: 0,
};

/**
 * Game slice handles turn management and other global game state
 */
export const gameSlice = createSlice({
  name: "game",
  initialState: initialGameState,
  reducers: {
    /**
     * Increment the turn counter
     */
    incrementTurn: (state) => {
      state.turnCount += 1;
    },
    /**
     * Reset the turn counter
     */
    resetTurn: (state) => {
      state.turnCount = 0;
    },
  },
});

export const { incrementTurn, resetTurn } = gameSlice.actions;
export default gameSlice.reducer;
