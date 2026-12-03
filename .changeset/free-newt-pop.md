---
"aai-server": patch
---

Webhook signature verification for `/:slug/phone` now uses the shared algorithm in aai-runtime (`verifyPhoneWebhook` on `/internal`); behaviour unchanged.
