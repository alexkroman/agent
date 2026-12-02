---
"@alexkroman1/aai": patch
---

google_places: a session location that is a "lat,lng" pair (a browser
geolocation fix) is used as the coordinates directly. It was sent to Places text
search, which rejects coordinates with a 400, so located sessions got no
location bias and no drive times or distances.
