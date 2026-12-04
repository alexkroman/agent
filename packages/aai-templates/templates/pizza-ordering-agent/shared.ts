import { type DeepReadonly, type SlotDraftOf, sessionSlot } from "@alexkroman1/aai";
import { formatMoney, roundMoney, type ToolFailure, toolFailure } from "@alexkroman1/aai/utils";

export const SIZES = ["small", "medium", "large"] as const;
export const CRUSTS = ["thin", "regular", "thick", "stuffed"] as const;

export interface Pizza {
  id: number;
  size: (typeof SIZES)[number];
  crust: (typeof CRUSTS)[number];
  toppings: string[];
  quantity: number;
}

export const MENU = {
  sizes: { small: 8.99, medium: 11.99, large: 14.99 },
  crusts: { thin: 0, regular: 0, thick: 1.0, stuffed: 2.0 },
  toppings: {
    pepperoni: 1.5,
    sausage: 1.5,
    mushrooms: 1.0,
    onions: 1.0,
    green_peppers: 1.0,
    black_olives: 1.0,
    bacon: 2.0,
    ham: 1.5,
    pineapple: 1.0,
    jalapenos: 1.0,
    extra_cheese: 1.5,
    spinach: 1.0,
    tomatoes: 1.0,
    anchovies: 1.5,
    chicken: 2.0,
  },
} as const;

/**
 * The cart's price, in whole cents.
 *
 * `roundMoney` on the way out for the same reason {@link pizzaPrice} uses it,
 * and it is not redundant with rounding each line: three rounded lines still
 * sum to a value a float cannot hold exactly, and this total is what a spec
 * compares and what `place_order` stores.
 */
export function calculateTotal(pizzas: readonly ReadonlyPizza[]): number {
  return roundMoney(pizzas.reduce((total, pizza) => total + pizzaPrice(pizza), 0));
}

/**
 * The menu as prompt prose, generated from `MENU` so the agent can never
 * quote a price the pricing code doesn't charge.
 */
export function menuText(): string {
  const price = (amount: number, upcharge = false) =>
    amount === 0 ? "free" : `${upcharge ? "+" : ""}${formatMoney(amount)}`;
  const list = (items: Record<string, number>, upcharge = false) =>
    Object.entries(items)
      .map(([name, amount]) => `${name.replaceAll("_", " ")} (${price(amount, upcharge)})`)
      .join(", ");
  return [
    "Menu info:",
    `- Sizes: ${list(MENU.sizes)}`,
    `- Crusts: ${list(MENU.crusts, true)}`,
    `- Toppings: ${list(MENU.toppings)}`,
  ].join("\n");
}

/**
 * A topping name as the price table keys it.
 *
 * `menuText()` renders `extra_cheese` as "extra cheese", so the menu the model
 * reads and the table that charges for it are spelled differently — and the raw
 * lookup below then missed and charged a $1.00 unknown-topping default (since
 * removed) for a $1.50 topping. `agent.eval.test.ts` found it against a live model: a large
 * pepperoni with extra cheese was quoted at the menu's $17.99 and rung up at
 * $17.49. Normalizing here keeps ONE spelling authoritative for pricing while
 * the cart still stores what the caller actually said, which is what the
 * sidebar and the read-back description show.
 */
export function toppingKey(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replaceAll(/[\s-]+/g, "_");
}

/**
 * One pizza's price, snapped to whole cents by `roundMoney`.
 *
 * Menu prices are dollars in a float, so the arithmetic drifts off a cent the
 * moment it is done: a large stuffed pepperoni-and-mushroom for two is
 * `38.980000000000004`. `formatMoney` prints that as `$38.98` and leaves the
 * value alone, which is the trap — the number the sidebar SHOWS and the number
 * a total is summed from would be different things, and this template's whole
 * claim is that the price quoted is the price charged. `roundMoney` rounds on
 * the same basis `formatMoney` does, so the two can never disagree.
 */
export function pizzaPrice(p: ReadonlyPizza): number {
  const base = MENU.sizes[p.size];
  const crust = MENU.crusts[p.crust];
  const toppings = p.toppings.reduce((sum, t) => sum + toppingPrice(t), 0);
  return roundMoney((base + crust + toppings) * p.quantity);
}

/** Whether `name`, once {@link toppingKey} normalizes it, is a menu topping. */
function isMenuTopping(key: string): key is keyof typeof MENU.toppings {
  return Object.hasOwn(MENU.toppings, key);
}

/**
 * A topping's menu price. THROWS on an off-menu name rather than inventing one:
 * `add_pizza` and `update_pizza` refuse those with {@link offMenuToppings}
 * before they reach the cart, so a miss here is a bug, not a price.
 */
function toppingPrice(name: string): number {
  const key = toppingKey(name);
  if (!isMenuTopping(key)) throw new Error(`"${name}" is not a menu topping.`);
  return MENU.toppings[key];
}

/**
 * The failure the model hears for any topping not on the menu, or `undefined`
 * when every one is. It lists the real toppings, spelled as `menuText()` says
 * them, so the model can offer an alternative instead of quoting a price no
 * menu line states. Checked after {@link toppingKey}, so "extra cheese" and
 * "Green Peppers" pass.
 */
export function offMenuToppings(toppings: readonly string[]): ToolFailure | undefined {
  const unknown = toppings.filter((t) => !isMenuTopping(toppingKey(t)));
  if (unknown.length === 0) return undefined;
  const menu = Object.keys(MENU.toppings)
    .map((key) => key.replaceAll("_", " "))
    .join(", ");
  return toolFailure(`We don't have ${unknown.join(" or ")}. Toppings are: ${menu}.`);
}

// ── Order state ──────────────────────────────────────────────────────────────
// The in-progress order is session-scoped scratch, so it lives in one
// `sessionSlot` keyed per session — concurrent customers each get their own
// cart.

export interface OrderState {
  pizzas: Pizza[];
  nextId: number;
  customerName: string | null;
  /**
   * The confirmation, once checkout happens. In state rather than only in
   * `place_order`'s return value because the UI has to keep showing it after
   * the cart is cleared — and `syncState` can only project what state holds.
   */
  placed?: { orderNumber: number; total: string; estimatedMinutes: number };
}

const EMPTY_ORDER: OrderState = { pizzas: [], nextId: 1, customerName: null };

/**
 * The session's cart, as one typed slot. The default is a plain value — the
 * slot clones it per session — and `view` is what the browser sees: the cart
 * and its total, since `syncState` is where you decide what leaves the server.
 */
export const orderSlot = sessionSlot("order", EMPTY_ORDER, {
  // Synced to the page as `view` projects it, after every tool call.
  sync: true,
  view: (order): OrderView => {
    const placed = order.placed;
    return {
      pizzas: order.pizzas,
      total: placed?.total ?? formatMoney(calculateTotal(order.pizzas)),
      orderPlaced: Boolean(placed),
      ...(placed
        ? { orderNumber: placed.orderNumber, estimatedMinutes: placed.estimatedMinutes }
        : {}),
    };
  },
});

/**
 * The running cart, as every tool that touches it reports it back.
 *
 * All five spelled the total as `formatMoney(calculateTotal(order.pizzas))`
 * themselves — one price formatter per file to keep in step with the one the
 * sidebar renders and the one `menuText()` quotes — and two counted the items
 * beside it. Spread it (`{ added, ...cartSummary(order.pizzas) }`) so a tool's
 * own field stays the thing you read first.
 */
export function cartSummary(pizzas: readonly ReadonlyPizza[]): {
  orderTotal: string;
  itemCount: number;
} {
  return { orderTotal: formatMoney(calculateTotal(pizzas)), itemCount: pizzas.length };
}

/**
 * The pizza an id names, or the failure the model should hear.
 *
 * `remove_pizza` and `update_pizza` each opened with the same `findIndex`, the
 * same `=== -1`, and the same sentence written out twice — two spellings of one
 * rule, which is how the two drift apart. Returning `Pizza | ToolFailure` is the
 * SDK's propagation shape: the caller narrows with `isToolFailure` and forwards
 * the failure unchanged rather than re-wording it.
 *
 * It takes the DRAFT, so what comes back is the cart's own pizza — a caller
 * inside an `updateTool` window can edit it in place, and `indexOf` finds it
 * when the caller is removing it.
 */
export function findPizza(order: SlotDraftOf<typeof orderSlot>, id: number): Pizza | ToolFailure {
  return order.pizzas.find((p) => p.id === id) ?? toolFailure("Pizza not found in the order.");
}

/**
 * A pizza as a READ hands it out: deep-frozen, and typed to say so.
 *
 * `pizzaPrice` and `calculateTotal` take the readonly shape because they are
 * pure and are called from both halves of the slot — a mutable `Pizza` still
 * satisfies it, so an `updateTool` draft passes unchanged.
 */
export type ReadonlyPizza = DeepReadonly<Pizza>;

/**
 * Clear the cart after checkout so a follow-up order starts fresh. The
 * `placed` confirmation is passed through, because the UI is still showing
 * it — clearing the pizzas is what "reset" means here, not forgetting the
 * order that was just submitted.
 *
 * It takes the DRAFT, not the context, and that is the shape to copy. It used to
 * call `orderSlot.set(ctx, …)` — which is a second write to the same slot from
 * inside a mutating tool body, so the draft stored on the way out overwrote it
 * and the cart was never cleared. `slot.set` refuses that outright now; a helper
 * called from inside a mutation mutates what it was handed.
 */
export function resetOrder(
  order: SlotDraftOf<typeof orderSlot>,
  placed?: OrderState["placed"],
): void {
  Object.assign(order, structuredClone(EMPTY_ORDER));
  if (placed) order.placed = placed;
  else delete order.placed;
}

/** What the browser sees — the shape `orderSlot`'s `view` projects. */
export interface OrderView {
  /** Readonly, because the projection hands the client the slot's own list
   *  rather than a copy — see {@link ReadonlyPizza}. */
  pizzas: readonly ReadonlyPizza[];
  total: string;
  orderPlaced: boolean;
  orderNumber?: number;
  estimatedMinutes?: number;
}
