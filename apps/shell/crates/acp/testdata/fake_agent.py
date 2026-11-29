#!/usr/bin/env python3
"""A scripted ACP agent for tests. Behaviour is picked by words in the prompt text.

FAKE_AUTH=1 makes session/new fail with auth_required.
"""
import json
import os
import sys


def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def read():
    line = sys.stdin.readline()
    if not line:
        sys.exit(0)
    return json.loads(line)


def update(sid, u):
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": u}})


def text(sid, t):
    update(sid, {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": t}})


def ask_permission(sid, title, kind, rid):
    send({"jsonrpc": "2.0", "id": rid, "method": "session/request_permission", "params": {
        "sessionId": sid,
        "toolCall": {"toolCallId": "tc-" + str(rid), "title": title, "kind": kind},
        "options": [
            {"optionId": "allow", "name": "Allow", "kind": "allow_once"},
            {"optionId": "reject", "name": "Reject", "kind": "reject_once"},
        ]}})
    while True:
        m = read()
        if m.get("id") == rid and "result" in m:
            return m["result"]["outcome"].get("optionId", "cancelled")


sid = "sess-1"
mcp_seen = []
while True:
    m = read()
    method = m.get("method")
    rid = m.get("id")
    if method == "initialize":
        assert m["params"]["protocolVersion"] == 1
        caps = m["params"]["clientCapabilities"]
        assert caps["fs"] == {"readTextFile": False, "writeTextFile": False} and caps["terminal"] is False
        send({"jsonrpc": "2.0", "id": rid, "result": {
            "protocolVersion": 1,
            "agentCapabilities": {"mcpCapabilities": {"http": True}},
            "authMethods": []}})
    elif method == "session/new":
        if os.environ.get("FAKE_AUTH") == "1":
            send({"jsonrpc": "2.0", "id": rid, "error": {"code": -32000, "message": "Authentication required"}})
            continue
        mcp_seen = m["params"]["mcpServers"]
        send({"jsonrpc": "2.0", "id": rid, "result": {"sessionId": sid}})
    elif method == "session/prompt":
        t = m["params"]["prompt"][0]["text"]
        stop = "end_turn"
        if "crash" in t:
            sys.stderr.write("fatal: boom\n")
            sys.stderr.flush()
            sys.exit(3)
        if "mcpinfo" in t:
            s = mcp_seen[0] if mcp_seen else {}
            text(sid, "mcp=%s;%s;%s;" % (s.get("name"), s.get("type"), s.get("headers", [{}])[0].get("value")))
        if "sysprompt" in t:
            text(sid, "has_system=%s;" % ("BE A TUTOR" in t))
        if "hello" in t:
            text(sid, "Hel")
            text(sid, "lo;")
        if "thought" in t:
            update(sid, {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "thinking"}})
        if "tool" in t:
            update(sid, {"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "tutorio: next_action", "kind": "other", "status": "pending"})
            chosen = ask_permission(sid, "tutorio: next_action", "other", 100)
            update(sid, {"sessionUpdate": "tool_call_update", "toolCallId": "t1",
                         "status": "completed" if chosen == "allow" else "failed"})
            text(sid, "tool:" + chosen + ";")
        if "deny" in t:
            chosen = ask_permission(sid, "Edit notes.md", "edit", 101)
            text(sid, "edit:" + chosen + ";")
            chosen = ask_permission(sid, "curl tutorio.example", "fetch", 102)
            text(sid, "fetch:" + chosen + ";")
        if "fs" in t:
            send({"jsonrpc": "2.0", "id": 200, "method": "fs/read_text_file", "params": {"sessionId": sid, "path": "/etc/passwd"}})
            r = read()
            send({"jsonrpc": "2.0", "id": 201, "method": "terminal/create", "params": {"sessionId": sid, "command": "ls"}})
            r2 = read()
            text(sid, "fs:%s;term:%s;" % (r.get("error", {}).get("code"), r2.get("error", {}).get("code")))
        if "wait" in t:
            while True:
                n = read()
                if n.get("method") == "session/cancel":
                    stop = "cancelled"
                    break
        send({"jsonrpc": "2.0", "id": rid, "result": {"stopReason": stop}})
