---
"@alexkroman1/aai-runtime": patch
"aai-server": patch
---

Make workflow progress durable: stepReport()/stepEmit() chunks, lastLine and the
run stream route now persist beside the journal — in Postgres for a self-hosted
deployment with a DATABASE_URL, and on the platform (new /workflow-progress
route and aai_platform.workflow_progress tables) for a deployed agent — so a run
resumed in another process keeps its progress log.
