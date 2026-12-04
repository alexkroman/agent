import { z } from "zod";
import { CRUSTS, cartSummary, offMenuToppings, orderSlot, type Pizza, SIZES } from "../shared.ts";

export default orderSlot.updateTool({
  description: "Add a pizza to the order. Use when the customer has decided on a pizza.",
  ui: { icon: "\u{1F355}", label: "Adding pizza" },
  inputSchema: z.object({
    size: z.enum(SIZES),
    crust: z.enum(CRUSTS),
    toppings: z
      .array(z.string())
      .describe("List of topping names, e.g. ['pepperoni', 'mushrooms']"),
    quantity: z.number().int().min(1).default(1),
  }),
  execute(args, order) {
    // An off-menu topping is refused before the cart changes: it has no price.
    const offMenu = offMenuToppings(args.toppings);
    if (offMenu) return offMenu;

    const pizza: Pizza = {
      id: order.nextId,
      size: args.size,
      crust: args.crust,
      toppings: args.toppings,
      quantity: args.quantity,
    };
    order.pizzas.push(pizza);
    order.nextId++;

    return { added: pizza, ...cartSummary(order.pizzas) };
  },
});
