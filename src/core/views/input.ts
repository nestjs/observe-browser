import type { HubInput } from "../types";
import type { View } from "./views";

/** A click or key press, and the view it happened in. */
export interface UserInput extends HubInput {
  v: View;
}

/** The last click or key press, for the requests it starts (`WireSpan.ui`). */
export let lastInput: UserInput | undefined;

/** Remembers a click or key press, and hands it back. */
export function rememberInput(last: UserInput): UserInput {
  return (lastInput = last);
}

export function resetInput(): void {
  lastInput = undefined;
}
