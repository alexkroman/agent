import { expectDeployable } from "@alexkroman1/aai-runtime/testing";
import { describeAgent } from "@alexkroman1/aai-runtime/testing/vitest";
import { expect, test } from "vitest";
import agentDef from "./agent.ts";

// The three invariants every starter owes — the config passes the conversion
// `aai build`/`aai deploy` run, the platform can name it, every stage its mode
// needs is filled — are `describeAgent`'s built-in case, thrown by name.
describeAgent(agentDef, () => {
  test("declares at least one stage itself, which is what makes it a pipeline", () => {
    // WHICH stage is deliberately not asserted: `agent.ts` invites you to move
    // the declaration ("Declare only the stage you want elsewhere"), so naming
    // one here would redden on the edit the comment above it asks for.
    const declared = (["stt", "llm", "tts"] as const).filter(
      (stage) => agentDef[stage] !== undefined,
    );
    expect(declared.length).toBeGreaterThan(0);
  });

  test("a stage you declare survives, and every stage you leave unset defaults to AssemblyAI", () => {
    // The template's whole subject, stated so it survives a swap: the config a
    // deploy carries agrees with the def wherever the def has an opinion, and
    // fills the AssemblyAI default wherever it does not. `expectDeployable`
    // already checks the first half (a declared stage survives as declared,
    // its provider AND its options — a dropped model id would run the gateway's
    // default); WHICH default fills the rest is this template's claim, so it is
    // here.
    const config = expectDeployable(agentDef);
    if (config.mode !== "pipeline") {
      // Switched the def to `s2s`? Then there is no cascade to fill — S2S
      // REPLACES the pipeline rather than joining it, which `expectDeployable`
      // asserted and `stages.test.ts` is the worked example for.
      expect(config.mode).toBe("s2s");
      return;
    }
    for (const stage of ["stt", "llm", "tts"] as const) {
      expect(config[stage]?.kind, stage).toBe(agentDef[stage]?.kind ?? "assemblyai");
    }
  });
});

/*
 * The other stage swaps live BESIDE this file rather than in it.
 *
 * `stages.test.ts` is the provider catalog — every STT, LLM, TTS and S2S
 * factory, the option type each takes, and the published defaults — and
 * `modes.test.ts` is which stages a mode even has. They are specs and not
 * `agent.ts` for the reason `agent.ts` declares one stage: a deployed agent
 * needs a key per vendor it names, and the all-AssemblyAI default is what makes
 * this starter run the moment it is deployed.
 */
