---
"@alexkroman1/aai": minor
---

The `open_meteo` builtin now reports each forecast day's `sunrise` and `sunset`
as local `HH:MM` (null on a polar day or night), its peak UV index
(`uvIndexMax`) and strongest wind gust (`windGustsMax`), and the current
`uvIndex` and `windGusts`. Gusts are in the result's wind unit.
