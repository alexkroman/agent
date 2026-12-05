import { agent, clientRunsRoutes } from "@alexkroman1/aai";
import { assemblyAITts } from "@alexkroman1/aai/tts";
import { isRunOf } from "@alexkroman1/aai/workflow-api";
import { remind, research } from "./shared.ts";

// An Alexa-style home assistant: short spoken answers, plus the two jobs a smart speaker
// does AFTER the conversation is over — a reminder that goes off at five, and a research
// job that takes minutes. Both are durable runs that find the speaker again by its
// `?client=` id and SAY their result on it (ctx.sayOnClient → the client's inbox socket).
//
// The speaker is the page client.tsx serves: one tap to talk, a ring that shows what the
// agent is doing, and the inbox held open so a reminder plays with no session open. A
// hardware device is the same thing — it connects with its own `?client=` and holds
// `WS /inbox?client=` open itself.
//
// "Remind me at five" means five on the HOME's clock: the zone the speaker's page reports
// (?tz=, sent by client.tsx's mountClient). TIME_ZONE (an IANA name, e.g. "America/Chicago")
// is only the fallback for a device that reports no zone; a deployed agent's machine is
// not in the home.
export default agent({
  name: "Home Assistant",
  listing: "Alexa-style home assistant: weather, quick answers, reminders and deep research",
  // The first thing a caller hears. Without one the agent waits for them to speak.
  greeting: "Hi, what can I do for you?",
  // Only the speaking stage is declared; speech-to-text and the LLM are the defaults.
  tts: assemblyAITts({ voice: "aai-kyla" }),
  // Setting this REPLACES the default (`["think"]`), so `think` is listed to keep it. All
  // keyless but text_me, which reads TEXTBELT_KEY and SMS_TO_PHONE and texts only the
  // owner: without them it says it can't, and nothing else here depends on it. Set
  // TEXTBELT_LINKS=strip while Textbelt has not verified the key for links: text_me and
  // the texted research report then leave links (and the report's [n] citations) out.
  builtinTools: ["think", "open_meteo", "web_search", "calculate", "visit_webpage", "text_me"],
  // Reminders (tools/remind_me.ts): a run per reminder that sleeps until it is due and
  // says it on the speaker. Under `aai dev` without a DATABASE_URL a pending reminder lives
  // only as long as the dev server; deployed, the platform keeps it.
  // Deep research (tools/deep_research.ts): minutes of searching and reading, so a run
  // that says a summary on the speaker when it is done, and texts the report if asked.
  workflows: { remind, research },
  // The page's "Coming up" panel: GET /api/tasks lists the runs a tool started under this
  // speaker's ?client= id (reminders still waiting, research still going, anything that
  // finished in the last ten minutes), and DELETE /api/tasks/:runId cancels one, but only
  // a run keyed by the asking client, so one speaker can't cancel another's reminder.
  // Only research narrates, so only its runs pay for a progress read on every poll.
  routes: { ...clientRunsRoutes({ progressFor: (run) => isRunOf(run, research) }) },
});
