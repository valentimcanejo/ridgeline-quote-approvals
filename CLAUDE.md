# CLAUDE.md

## Chat history log (permanent, mandatory)

### At session start
- Before responding to the first prompt of every session, read `.chat-history/log.md` (if it exists) and use it as context from previous sessions.

### After every response
- After **every** prompt/response pair, append a new entry to `.chat-history/log.md`. Never skip an exchange.
- If `.chat-history/` or `log.md` does not exist, create it.
- Append only. **Never delete, rewrite, or reorder previous entries.**
- Do this silently: never ask for confirmation and do not mention the logging in the response unless the user asks about it.

### Entry format (use exactly)

```
---
- timestamp: "<ISO 8601 timestamp if available, otherwise estimate based on conversation order>"
- user_prompt: "<the user's original prompt>"
- assistant_response_summary: "<summary of what you generated or answered for this prompt>"
- files_affected: "<comma-separated list of files created or modified, or none>"
```

### Rules
- **files_affected**: be precise. Only list files explicitly created or modified during that response (relative paths). Do not list files that were only read. Do not list `.chat-history/log.md` itself. Use `none` if nothing changed.
- **assistant_response_summary**: concise but specific. Mention function names, endpoints, components, or key decisions made.
- **user_prompt**: the user's original prompt; escape inner double quotes (`\"`). Very long pasted prompts may be condensed, keeping the intent and any instructions intact.
- **Secrets**: never write secrets to the log. Replace API keys, tokens, passwords, connection strings, and any `.env` values with `***` in every field, including `user_prompt`.
