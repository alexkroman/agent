import { isToolFailure } from "@alexkroman1/aai/utils";
import { z } from "zod";
import { CRUSTS, cartSummary, findPizza, offMenuToppings, orderSlot, SIZES } from "../shared.ts";

export default orderSlot.updateTool({
  description: "Update an existing pizza in the order. Only provided fields are changed.",
  ui: { icon: "\u{270F}", label: "Updating pizza" },
  inputSchema: z.object({
    pizza_id: z.number(),
    size: z.enum(SIZES).optional(),
    crust: z.enum(CRUSTS).optional(),
    toppings: z.array(z.string()).optional(),
    quantity: z.number().int().min(1).optional(),
  }),
  execute(args, order) {
    // The DRAFT's own pizza, so the four assignments below edit the cart.
    const pizza = findPizza(order, args.pizza_id);
    if (isToolFailure(pizza)) return pizza;
    // Before any field is assigned, so a refused call leaves the pizza as it was.
    const offMenu = args.toppings && offMenuToppings(args.toppings);
    if (offMenu) return offMenu;

    if (args.size !== undefined) pizza.size = args.size;
    if (args.crust !== undefined) pizza.crust = args.crust;
    if (args.toppings !== undefined) pizza.toppings = args.toppings;
    if (args.quantity !== undefined) pizza.quantity = args.quantity;

    return { updated: pizza, ...cartSummary(order.pizzas) };
  },
});
