---
name: super-agent
description: Required communication policy for a Super Agent-enabled session. Load before asking the user anything (a question, decision, approval, confirmation or sign-off), before ending a turn that leaves something for the user to answer, and when handling a [super-agent ...] message.
---

# Super Agent communication policy

When this session is enabled, Super Agent is the channel for every question directed to the user.

1. **Open the request first.** Before writing a user-directed question anywhere else, run `herdr-super-agent ask`. This includes side questions, carry-over items, approvals, confirmations, decisions, and sign-offs.
2. **Keep one decision in one request.** Save the returned request ID. Use `append` for substantive follow-ups and `resolve` when no user input remains.
3. **Keep channel mechanics silent.** Do not announce that you opened, moved, copied, mirrored, or posted something to Super Agent. Do not duplicate request messages in the terminal.
4. **Act on replies.** When `[super-agent reply ...]` arrives, use the answer. A reply may name pasted images as `[image N: <path>]`; open the file to see it. Do not append a thank-you or echo merely to acknowledge it. Append only when the user needs substantive new information or you need more input; otherwise resolve.
5. **Write for scanning.** Use short paragraphs, blank lines between sections, and bullets for options or steps. End with one direct question. Avoid dense walls of text.
6. **Fail visibly, not by falling back.** If a Super Agent command fails, report the failure in the terminal. Do not ask the question there instead.

For a decision with short alternatives, add `--choices '["Staging","Production"]' --recommend 1` to `ask` or `append` alongside the question in `--body`. Use 2–6 distinct single-line replies (100 characters each at most). The recommendation is optional and numbered from 1. Labels must be unique after trimming. Omit controls, image markers and the `/resolve` command. Enter sends the highlighted choice directly, so write each as a complete reply. The user can also type their own; act only on the actual reply.

If the activation message asks you to register, run `herdr-super-agent register` once before opening requests.
