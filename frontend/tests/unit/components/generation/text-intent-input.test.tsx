import { fireEvent, render, screen } from "@testing-library/react";
import { TextIntentInput } from "@/components/generation/text-intent-input";

import { expect, it } from "@jest/globals";

import { mockFn } from "../../../test-mocks";

it("releases the composing parameter owner on unmount", () => {
  const state = mockFn();
  const view = render(
    <TextIntentInput
      aria-label="negative"
      value=""
      onEdit={() => {}}
      onCompositionState={state}
    />,
  );
  fireEvent.compositionStart(screen.getByLabelText("negative"));
  expect(state).toHaveBeenLastCalledWith(true);
  view.unmount();
  expect(state).toHaveBeenLastCalledWith(false);
});
