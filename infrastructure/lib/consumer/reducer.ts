export interface GameState {
  items: number[];
}

export interface PlayerEvent {
  type: string;
  payload?: unknown;
}

export interface DerivedState {
  count: number;
  items: number[];
}

const initialState: GameState = { items: [] };

export function reduce(state: GameState | null, event: PlayerEvent): GameState {
  const current = state ?? initialState;
  switch (event.type) {
    case "push": {
      const value = event.payload as number;
      return { items: [...current.items, value] };
    }
    case "pop":
      return { items: current.items.slice(0, -1) };
    case "reset":
      return { ...initialState };
    default:
      return current;
  }
}

export function deriveClientState(state: GameState): DerivedState {
  return { count: state.items.length, items: state.items };
}
