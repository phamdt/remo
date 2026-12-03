import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}));

import { runViaCli } from "../src/agent/cli-runner.js";

function mockCursorAgent(stdoutLines: string[], exitCode = 0) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const child = new EventEmitter() as EventEmitter & {
    stdout: PassThrough;
    stderr: PassThrough;
    kill: ReturnType<typeof vi.fn>;
  };
  child.stdout = stdout;
  child.stderr = stderr;
  child.kill = vi.fn();

  spawnMock.mockReturnValue(child);

  queueMicrotask(() => {
    for (const line of stdoutLines) {
      stdout.write(`${line}\n`);
    }
    child.emit("close", exitCode);
  });

  return child;
}

describe("runViaCli", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("parses stream-json success and returns result text", async () => {
    mockCursorAgent([
      JSON.stringify({
        type: "system",
        subtype: "init",
        session_id: "sess_123",
      }),
      JSON.stringify({
        type: "assistant",
        message: {
          content: [{ type: "text", text: "CLI_OK" }],
        },
      }),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "CLI_OK",
      }),
    ]);

    const controller = new AbortController();
    const result = await runViaCli({
      runId: "run_test",
      workspaceRoot: "/tmp/workspace",
      mode: "plan_only",
      prompt: "Reply CLI_OK",
      eventsPath: "/tmp/events.jsonl",
      modelId: "auto",
      timeoutMs: 5_000,
      signal: controller.signal,
      metaPath: "/tmp/agent-meta.json",
    });

    expect(result.ok).toBe(true);
    expect(result.resultText).toBe("CLI_OK");
    expect(spawnMock).toHaveBeenCalledWith(
      "cursor-agent",
      expect.arrayContaining(["--plan", "--output-format", "stream-json"]),
      expect.objectContaining({ cwd: "/tmp/workspace" }),
    );
  });

  it("returns cancelled when aborted before spawn completes", async () => {
    const child = mockCursorAgent([]);
    const controller = new AbortController();
    controller.abort();

    const result = await runViaCli({
      runId: "run_cancel",
      workspaceRoot: "/tmp/workspace",
      mode: "plan_only",
      prompt: "noop",
      eventsPath: "/tmp/events.jsonl",
      modelId: "auto",
      timeoutMs: 5_000,
      signal: controller.signal,
      metaPath: "/tmp/agent-meta.json",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toBe("cancelled");
    expect(child.kill).not.toHaveBeenCalled();
  });
});
