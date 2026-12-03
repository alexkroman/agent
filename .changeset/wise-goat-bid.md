---
"@alexkroman1/aai-runtime": minor
---

Add `cookieSignIn` to `@alexkroman1/aai-runtime/auth`: a cookie sign-in kit for
self-hosted apps — `/login`, `/auth/start`, `/auth/callback` and `/logout`
routes, a PKCE (S256) OAuth round trip against your own provider with state
bound to a short-lived signed cookie, a signed HttpOnly SameSite=Lax session
cookie read back by `user(req)`, open-redirect-safe `next`, and an opt-in
loopback-only dev login.
