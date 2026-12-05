---
"@alexkroman1/aai-ui": minor
---

`@alexkroman1/aai-ui/testing` now exports `stubGeolocation(permission)`, a fake
`navigator.geolocation` and `navigator.permissions` for specs of a page that
uses `browserLocation()`. The rest of `navigator` is left alone, so
`userAgent` is still there for react-dom. The stub records each
`getCurrentPosition` in `asks`. Each call waits in `pending` until the spec
answers it with `pending[i].ok(lat, lng)` or `.fail(code)`. A spec can change
the permission by assigning to `permission`, and `"unsupported"` removes the
Permissions API. `restore()` puts back exactly what was there before.
