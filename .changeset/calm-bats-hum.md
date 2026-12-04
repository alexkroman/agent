---
"aai-server": patch
---

Bring the platform env docs back in line with the server: the example env file
moves to the repo root (the only .env dev-server.mjs loads), drops the dead
SUPABASE_S3_*, SUPABASE_ACCESS_TOKEN, SUPABASE_PROJECT_REF and APP_DB_URLS
entries, and documents AAI_PUBLIC_ORIGIN and AAI_LOCAL_DEV; modal_deploy.py and
dev-server --print stop describing per-app databases and a Management API
stand-in.
