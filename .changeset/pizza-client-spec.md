---
"@alexkroman1/aai-cli": patch
"@alexkroman1/aai": patch
---

Templates: `client.tsx` specs now run. The `pizza-ordering-agent` template moves
its sidebar into `order-sidebar.tsx` and ships `order-sidebar.test.tsx`, a jsdom
spec rendering it under `createTestSession()`. The scaffold gains `jsdom` and
`@testing-library/react` devDependencies, so a new project can run the
`render(<Page />, { wrapper: session.wrapper })` spec the agent guide describes,
and the guide now says to keep the component outside `client.tsx` (importing
that file runs `mountClient()`).
