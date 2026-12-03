// Copyright 2026 the AAI authors. MIT license.

import { describe, expect, test } from "vitest";
import { z } from "zod";
import type { KnownLiterals } from "../is-known.ts";
import {
  ASSEMBLYAI_TTS_DEFAULT_VOICE,
  ASSEMBLYAI_TTS_VOICES,
  type AssemblyAITtsVoice,
  defaultAssemblyAIVoice,
  isCatalogVoice,
} from "./tts-voices.ts";

describe("ASSEMBLYAI_TTS_VOICES", () => {
  test("the catalog and the open voice type's literals are one list", () => {
    // Spelled twice (the list and `AssemblyAITtsVoice`) so neither publishes a
    // closed union; this is what keeps the two copies equal. The record is total
    // over the type's literals at compile time, and equal to the list at run time.
    const literals: Record<KnownLiterals<AssemblyAITtsVoice>, true> = {
      "aai-aaliyah": true,
      "aai-abdiel": true,
      "aai-annabelle": true,
      "aai-april": true,
      "aai-audrey": true,
      "aai-buford": true,
      "aai-carrie": true,
      "aai-cloyd": true,
      "aai-dorsey": true,
      "aai-ernest": true,
      "aai-ewald": true,
      "aai-gunnar": true,
      "aai-hailey": true,
      "aai-kyla": true,
      "aai-lilla": true,
      "aai-nancy": true,
      "aai-percival": true,
      "aai-peter": true,
      "aai-sara": true,
      "aai-steven": true,
      "aai-titus": true,
      "aai-troy": true,
      "aai-yasmin": true,
      "aai-antonioluis": true,
      "aai-constanza": true,
      "aai-malvina": true,
      "aai-oriol": true,
      "aai-gunther": true,
      "aai-jorg": true,
      "aai-magdalena": true,
      "aai-giada": true,
      "aai-donatien": true,
      "aai-benicio": true,
      "aai-nelson": true,
    };
    expect(Object.keys(literals).sort((a, b) => Number(a > b) - Number(a < b))).toEqual(
      [...ASSEMBLYAI_TTS_VOICES].sort((a, b) => Number(a > b) - Number(a < b)),
    );
  });

  test("every entry is a library slug, the only form the service takes", () => {
    // A bare name (`kyla`) is refused with 3012; the retired `voice` param took them.
    for (const voice of ASSEMBLYAI_TTS_VOICES) expect(voice).toMatch(/^aai-[a-z]+$/);
  });

  test("is what z.enum takes, for a form that offers a voice", () => {
    expect(z.enum(ASSEMBLYAI_TTS_VOICES).parse("aai-carrie")).toBe("aai-carrie");
  });
});

describe("isCatalogVoice", () => {
  test("answers for the listed slugs only — not a bare name, not a prototype key", () => {
    expect(isCatalogVoice("aai-kyla")).toBe(true);
    expect(isCatalogVoice("kyla")).toBe(false);
    expect(isCatalogVoice("toString")).toBe(false);
  });
});

describe("ASSEMBLYAI_TTS_DEFAULT_VOICE", () => {
  test("is a voice the catalog lists", () => {
    expect(isCatalogVoice(ASSEMBLYAI_TTS_DEFAULT_VOICE)).toBe(true);
  });
});

describe("defaultAssemblyAIVoice", () => {
  test("is the docs' default voice per language, Kyla for English or none", () => {
    expect(ASSEMBLYAI_TTS_DEFAULT_VOICE).toBe("aai-kyla");
    expect(defaultAssemblyAIVoice()).toBe("aai-kyla");
    expect(defaultAssemblyAIVoice("en")).toBe("aai-kyla");
    expect(defaultAssemblyAIVoice("es")).toBe("aai-antonioluis");
    expect(defaultAssemblyAIVoice("de")).toBe("aai-magdalena");
    expect(defaultAssemblyAIVoice("it")).toBe("aai-giada");
    expect(defaultAssemblyAIVoice("pt")).toBe("aai-nelson");
    expect(defaultAssemblyAIVoice("fr")).toBe("aai-donatien");
    expect(defaultAssemblyAIVoice("xx")).toBe("aai-kyla");
    expect(defaultAssemblyAIVoice("toString")).toBe("aai-kyla");
  });

  test("every per-language default is a voice the catalog lists", () => {
    for (const lang of ["en", "es", "de", "it", "pt", "fr"]) {
      expect(isCatalogVoice(defaultAssemblyAIVoice(lang))).toBe(true);
    }
  });
});
