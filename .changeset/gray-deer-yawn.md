---
"@alexkroman1/aai": minor
---

requireEnv and requireStepEnv now throw a typed MissingEnvError (carrying envName, same message), exported from @alexkroman1/aai and @alexkroman1/aai/step, so a tool's onError can make only a missing credential fatal. New fatalOnMissingEnv: a ready-made ToolErrorHandler that re-throws MissingEnvError and returns toolFailure(errorMessage(err)) for every other throw. topic-briefing-agent uses it instead of a blanket re-throw.
