#!/usr/bin/env python3
"""A fake `claude` CLI for tests. It never talks to any service.

It checks that it was started with the flags the tutor needs, then replays
testdata/stream_basic.jsonl once per user message on stdin (stream mode), or prints one
result object (json mode, used by the solver).

Environment knobs: FAKE_CLAUDE_MCP_STATUS (default "connected"), FAKE_CLAUDE_CRASH=1.
"""
import json
import os
import sys

argv = sys.argv[1:]


def fail(msg):
    sys.stderr.write("fake_claude: " + msg + "\n")
    sys.exit(2)


def value(flag):
    if flag not in argv:
        fail("missing " + flag)
    i = argv.index(flag)
    if i + 1 >= len(argv):
        fail(flag + " has no value")
    return argv[i + 1]


def need(flag):
    if flag not in argv:
        fail("missing " + flag)


need("-p")
need("--strict-mcp-config")
if value("--tools") != "":
    fail("--tools must be empty")
if value("--permission-mode") != "dontAsk":
    fail("permission mode")
if value("--setting-sources") != "":
    fail("setting sources must be empty")
mcp_arg = value("--mcp-config")
if mcp_arg.lstrip().startswith("{"):
    mcp = json.loads(mcp_arg)
    if mcp.get("mcpServers") != {}:
        fail("--mcp-config with servers must be a 0600 file, not inline JSON (tokens show in ps)")
else:
    import stat
    # Windows has no mode bits; the file's privacy comes from the profile directory's ACL.
    if os.name != "nt" and stat.S_IMODE(os.stat(mcp_arg).st_mode) != 0o600:
        fail("--mcp-config file must be mode 0600")
    with open(mcp_arg) as f:
        mcp = json.load(f)
key_state = "present" if os.environ.get("ANTHROPIC_API_KEY") else "absent"
tok_state = "present" if os.environ.get("ANTHROPIC_AUTH_TOKEN") else "absent"

if value("--output-format") == "json":
    # Solver: no MCP servers, no tools, prompt on stdin.
    if mcp.get("mcpServers") != {}:
        fail("solver must have no MCP servers")
    prompt = sys.stdin.read()
    print(json.dumps({"type": "result", "subtype": "success", "is_error": False,
                      "result": "solved(%s) key=%s" % (prompt.strip(), key_state)}))
    sys.exit(0)

if value("--input-format") != "stream-json" or value("--output-format") != "stream-json":
    fail("stream-json in and out")
need("--verbose")
need("--include-partial-messages")
if value("--allowedTools") != "mcp__tutorio__*":
    fail("allowedTools")
server = mcp["mcpServers"]["tutorio"]
if server["type"] != "http" or server["headers"]["Authorization"] != "Bearer tok":
    fail("mcp server config")
if "BE A TUTOR" not in value("--append-system-prompt"):
    fail("system prompt")
disallowed = value("--disallowedTools")
for t in ("Bash", "Read", "Write", "Edit", "WebFetch", "WebSearch"):
    if t not in disallowed:
        fail("disallowed " + t)
resume = value("--resume") if "--resume" in argv else "none"
model = value("--model") if "--model" in argv else "none"

here = os.path.dirname(os.path.abspath(__file__))
template = open(os.path.join(here, "stream_basic.jsonl")).read()
template = (template.replace("__STATUS__", os.environ.get("FAKE_CLAUDE_MCP_STATUS", "connected"))
            .replace("__KEY__", key_state).replace("__TOK__", tok_state)
            .replace("__RESUME__", resume).replace("__MODEL__", model))

for line in sys.stdin:
    msg = json.loads(line)
    if msg.get("type") == "control_request":
        sys.stderr.write("interrupt received\n")
        sys.stderr.flush()
        continue
    if os.environ.get("FAKE_CLAUDE_CRASH") == "1":
        sys.stderr.write("fatal: claude crashed\n")
        sys.stderr.flush()
        sys.exit(1)
    sys.stdout.write(template)
    sys.stdout.flush()
