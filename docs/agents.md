# Super Agent commands

Only an enabled main agent can open requests. Child terminals report to the main agent. After the person enables Super Agent for this session, run this command from the main agent’s own tool environment:

```bash
herdr-super-agent register
```

## Ask a question

Open one request per decision. Put the question in `--body`. Leave the reply open-ended by default, especially when asking for wording, feedback or an explanation.

```bash
herdr-super-agent ask --title "Release notes" --body "What should the release headline say?"
```

Save the `request` ID from the result. The reply arrives in the main agent’s conversation as `[super-agent reply request=… message=…]` followed by the text.

## Follow up or resolve

For a follow-up about the same decision, use `append` with the original request ID. In the examples below, set `request` to the ID returned by `ask`.

```bash
herdr-super-agent append "$request" --body "Where should the headline appear?" \
  --choices '["Changelog only","Changelog and blog"]'
```

Both `ask` and `append` accept `--choices` when a short list makes answering easier. The person can still type a custom reply.

- Supply a JSON array of 2–6 single-line replies, each at most 100 characters. Replies must be nonblank and distinct after trimming.
- Leave out control characters, the `/resolve` command and `[image N]` markers.
- To mark a recommendation, pass its position starting at 1. For example, `--recommend 2` marks the second choice.

When you no longer need input, resolve the request:

```bash
herdr-super-agent resolve "$request"
```

## Session identity

Registration uses `PI_SESSION_ID` for Pi, `CLAUDE_CODE_SESSION_ID` for Claude Code and `CODEX_SESSION_ID` for Codex. For Codex, `CODEX_THREAD_ID` must match `CODEX_SESSION_ID` so only the root session can open requests.

Super Agent rejects commands from these providers if the required session information is missing. For compatibility, apps without a session integration remain tied to the original process.
