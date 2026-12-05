---
"@alexkroman1/aai": patch
"aai-server": patch
---

run_code: one shared program for every executor. The capture program
(async-function wrapper, capturing console with String formatting, the
100,000-character cap) and the answer formatting now live on
@alexkroman1/aai/host-internal, and the guest's worker, the self-hosted
AAI_RUN_CODE=deno executor and createVmRunCode all run it, held to one parity
table. The Deno executor's answers now match the deployed guest's: objects print
with String, console.error/warn are captured in call order, a static import or a
TypeScript annotation is an error, and a thrown error answers its message. A
snippet awaiting a promise that never settles now times out in the guest instead
of answering 'ended without a result'. Ships to the platform through aai-server
(aai-guest-core is bundled into the guest harness).
