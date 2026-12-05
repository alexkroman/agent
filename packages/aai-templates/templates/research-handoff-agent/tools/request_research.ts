import { tool } from "@alexkroman1/aai";
import { z } from "zod";
import research from "../workflows/research.ts";

export default tool({
  description: "Start researching a topic. Returns immediately; the work continues after the call.",
  inputSchema: z.object({
    topic: z.string().min(3),
    requestedBy: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "The caller's name, if they have given it — printed on the filed report. Leave it out otherwise.",
      ),
  }),
  execute: async ({ topic, requestedBy }, ctx) => {
    // The definition, not the string "research": that types the input against
    // the workflow's own schema. With no `key`, the run is filed under the
    // session's key — `agent({ workflowKey })`: the caller's number on a call,
    // else the session id — which is what the run builtins and `file_it_now`
    // look it up by, on this call or a later one. That is the only correlation
    // the run needs, so it is not passed as "who asked": a reader of the filed
    // report could do nothing with it.
    const runId = await ctx.workflows.start(
      research,
      { topic, requestedBy },
      {
        // The run finishes minutes later, with no turn to land in — so the
        // session takes one, built from the run's output. The instruction is a
        // sentence for the MODEL: it alone knows what this caller has been told.
        notify: "Tell them the research came back, then read the summary in one sentence.",
      },
    );
    return { started: true, runId, topic };
  },
});
