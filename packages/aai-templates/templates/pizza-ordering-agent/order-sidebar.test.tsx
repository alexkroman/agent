// @vitest-environment jsdom
/**
 * The page's sidebar, rendered the way `mountClient()` renders it: under a
 * session, with the REAL hooks reading it. `createTestSession()` is that
 * session with no microphone and no socket — move it with `update`, and the
 * mounted sidebar re-renders as it would on the agent's next push.
 *
 * The pushed frame is built with `orderSlot.projected(order)`, the very
 * projection the agent's `sync: true` slot sends, so the spec cannot hand the page a
 * shape the agent never would.
 */

import { createTestSession } from "@alexkroman1/aai-ui/testing";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { OrderSidebar } from "./order-sidebar.tsx";
import { type OrderState, orderSlot, type Pizza } from "./shared.ts";

// Testing Library cleans up after each test on its own only when the runner
// sets `globals: true`; this package's config does not.
afterEach(cleanup);

const LARGE_PEPPERONI: Pizza = {
  id: 1,
  size: "large",
  crust: "thin",
  toppings: ["pepperoni", "extra_cheese"],
  quantity: 2,
};

/** The frame the agent pushes for `order`, keyed by the slot the hook reads. */
function pushed(order: Partial<OrderState>) {
  const stored: OrderState = { pizzas: [], nextId: 1, customerName: null, ...order };
  return { agentState: { [orderSlot.key]: orderSlot.projected(stored) } };
}

describe("OrderSidebar", () => {
  test("shows the empty cart before the agent has pushed anything", () => {
    const session = createTestSession({ snapshot: { state: "listening" } });
    render(<OrderSidebar />, { wrapper: session.wrapper });
    expect(screen.getByText(/your order is empty/i)).toBeTruthy();
  });

  test("renders each pizza and the total the agent pushed", () => {
    const session = createTestSession({ snapshot: { state: "listening" } });
    render(<OrderSidebar />, { wrapper: session.wrapper });

    act(() => session.update(pushed({ pizzas: [LARGE_PEPPERONI], nextId: 2 })));

    expect(screen.getByText("2x Large thin crust")).toBeTruthy();
    // Underscores read as spaces: the agent stores what the caller said.
    expect(screen.getByText("pepperoni, extra cheese")).toBeTruthy();
    // (14.99 + 1.50 + 1.50) × 2, priced by the same `pizzaPrice` as the agent.
    expect(screen.getAllByText("$35.98")).toHaveLength(2); // the line, then the total
    expect(screen.queryByText(/your order is empty/i)).toBeNull();
  });

  test("swaps the cart for the confirmation once the order is placed", () => {
    const session = createTestSession({ snapshot: { state: "listening" } });
    render(<OrderSidebar />, { wrapper: session.wrapper });

    act(() =>
      session.update(
        pushed({ placed: { orderNumber: 4821, total: "$35.98", estimatedMinutes: 25 } }),
      ),
    );

    expect(screen.getByRole("heading", { name: "Order Placed" })).toBeTruthy();
    expect(screen.getByText("$35.98")).toBeTruthy();
    expect(screen.getByText(/Order #4821/)).toBeTruthy();
    expect(screen.getByText(/Ready in ~25 minutes/)).toBeTruthy();
  });

  test("calls nothing on the session: the sidebar only reads", () => {
    const session = createTestSession({ snapshot: { state: "listening" } });
    render(<OrderSidebar />, { wrapper: session.wrapper });
    act(() => session.update(pushed({ pizzas: [LARGE_PEPPERONI] })));
    expect(session.calls).toEqual([]);
  });
});
