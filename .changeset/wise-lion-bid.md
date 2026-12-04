---
"@alexkroman1/aai": patch
"aai-server": patch
---

Merge the duplicated capped body readers into readBody/readStreamCapped on
@alexkroman1/aai/host-internal. The studio chat and session-init surfaces now
answer an over-cap body with 413 instead of a dropped connection, and the
workflow API's reader settles when a client closes mid-upload instead of parking
forever.
