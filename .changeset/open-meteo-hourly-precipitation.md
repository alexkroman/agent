---
"@alexkroman1/aai": minor
---

The `open_meteo` builtin now reports which hours of each forecast day have
precipitation: every `daily` row carries `precipitationHours`, the local hours
(`HH:MM`) with a forecast amount above zero or a chance of at least 50%, each
with its conditions, chance and amount. A dry day carries an empty list.
