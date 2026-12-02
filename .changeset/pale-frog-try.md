---
"@alexkroman1/aai": patch
---

open_meteo: a "lat,lng" location — the session's browser geolocation fix, or one
the model passes — is forecast at those coordinates instead of sent to the
place-name geocoder, which read "41.88,-87.63" as "-87." and found nothing.
Units the caller did not choose come from the time zone the forecast names.
