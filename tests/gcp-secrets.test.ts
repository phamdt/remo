import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
  spawn: spawnMock,
}));

import { loadGcpSecretsIntoEnv } from "../src/security/gcp-secrets.js";

describe("loadGcpSecretsIntoEnv", () => {
  const envBackup: Record<string, string | undefined> = {};

  beforeEach(() => {
    envBackup.REMO_GCP_PROJECT = process.env.REMO_GCP_PROJECT;
    envBackup.REMOTE_AGENT_TOKEN = process.env.REMOTE_AGENT_TOKEN;
    envBackup.CURSOR_API_KEY = process.env.CURSOR_API_KEY;
    process.env.REMO_GCP_PROJECT = "your-gcp-project";
    delete process.env.REMOTE_AGENT_TOKEN;
    delete process.env.CURSOR_API_KEY;
    spawnMock.mockReset();
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(envBackup)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it("loads mapped secrets via gcloud when unset", async () => {
    spawnMock.mockImplementation((_cmd: string, args: string[]) => {
      const secretArg = args.find((arg) => arg.startsWith("--secret="));
      const secretName = secretArg?.slice("--secret=".length);
      const child = {
        stdout: { on: vi.fn((event: string, cb: (chunk: Buffer) => void) => {
          if (event === "data" && secretName === "remo-remote-agent-token") {
            cb(Buffer.from("test-token"));
          }
        }) },
        stderr: { on: vi.fn() },
        on: vi.fn((event: string, cb: (code: number) => void) => {
          if (event === "close") {
            cb(0);
          }
        }),
      };
      return child;
    });

    await loadGcpSecretsIntoEnv();

    expect(process.env.REMOTE_AGENT_TOKEN).toBe("test-token");
    expect(spawnMock).toHaveBeenCalled();
  });
});
