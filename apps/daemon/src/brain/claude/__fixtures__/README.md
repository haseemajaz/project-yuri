Recorded (F0, Claude Code 2.1.310, sanitised): `stream-think.jsonl`, `stream-tool.jsonl`, `stream-error.jsonl`.

SYNTHETIC (hand-built from the shapes in docs/superpowers/specs/2026-10-25-brain-spikes.md, not captured):
`stream-deny.jsonl` (deny tool_result, turn continues to a success result), `stream-subagent.jsonl` (sub-agent
events carrying `parent_tool_use_id`, tool `Agent`), `stream-sigint.jsonl` (SIGINT -> `error_during_execution`).
