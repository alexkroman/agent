import "@alexkroman1/aai-ui/styles.css";
import { mountClient } from "@alexkroman1/aai-ui";
import { OrderSidebar } from "./order-sidebar.tsx";

// The name and each tool's icon and label come from the agent (`agent.ts`,
// `tool({ ui })` in `tools/`), served with the client config.
mountClient({
  sidebar: OrderSidebar,
  theme: { primary: "#E8A025", mode: "dark" },
});
