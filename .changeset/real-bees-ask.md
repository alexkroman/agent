---
"aai-studio-server": patch
"aai-studio-client": patch
---

Studio front-end: every font size is a step of the @theme type scale instead of
an arbitrary text-[Npx], so identical text gets identical leading. New steps:
text-2xs, text-step, text-lede, text-md, text-title, text-headline, text-hero;
guard-invariants rule 40 bans text-[Npx] in aai-studio-client/src.
