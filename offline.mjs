// This lab runs in its own Node process. Never inherit opt-in tracing from a shell.
for (const key of Object.keys(process.env)) {
  if (/^(LANGCHAIN|LANGSMITH)_/i.test(key)) delete process.env[key];
}
