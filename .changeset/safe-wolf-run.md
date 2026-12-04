---
"@alexkroman1/aai-runtime": patch
---

Session start retries the client bind (and the resume-owner read) on a transient Postgres connection error — CONNECTION_CLOSED, ECONNRESET, ETIMEDOUT, CONNECT_TIMEOUT — twice with a short backoff, and a bind that still fails now fails the start naming the backend's error, attached as its `cause`.
