import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";
import { clientAgentErrorMessage } from "../security/errors.js";
import { sanitizeLogMessage } from "../security/log-sanitize.js";
import { runEventBus } from "../services/event-bus.js";
import type { RunMode } from "../types.js";

export type CliAgentMeta = {
  backend: "cli";
  sessionId?: string;
};

export type CliRunnerOptions = {
  runId: string;
  workspaceRoot: string;
  mode: RunMode;
  prompt: string;
  promptContext?: string;
  eventsPath: string;
  modelId: string;
  timeoutMs: number;
  signal: AbortSignal;
  metaPath: string;
};

export type CliRunnerResult = {
  ok: boolean;
  resultText?: string;
  error?: string;
};

function buildPrompt(promptContext: string | undefined, prompt: string): string {
  return promptContext ? `${promptContext}\n\n${prompt}` : prompt;
}

function buildArgs(
  mode: RunMode,
  modelId: string,
  resumeSessionId?: string,
): string[] {
  const args = [
    "-f",
    "--print",
    "--output-format",
    "stream-json",
  ];
  if (mode === "plan_only") {
    args.push("--plan");
  }
  if (modelId && modelId !== "auto") {
    args.push("--model", modelId);
  }
  if (resumeSessionId) {
    args.push("--resume", resumeSessionId);
  }
  return args;
}

function readCliMeta(metaPath: string): CliAgentMeta | undefined {
  if (!fs.existsSync(metaPath)) {
    return undefined;
  }
  return JSON.parse(fs.readFileSync(metaPath, "utf8")) as CliAgentMeta;
}

function writeCliMeta(metaPath: string, meta: CliAgentMeta): void {
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf8");
}

export async function runViaCli(
  options: CliRunnerOptions,
): Promise<CliRunnerResult> {
  const existingMeta = readCliMeta(options.metaPath);
  const args = buildArgs(
    options.mode,
    options.modelId,
    existingMeta?.sessionId,
  );
  const fullPrompt = buildPrompt(options.promptContext, options.prompt);
  args.push(fullPrompt);

  return new Promise((resolve) => {
    if (options.signal.aborted) {
      resolve({ ok: false, error: "cancelled" });
      return;
    }

    const child = spawn("cursor-agent", args, {
      cwd: options.workspaceRoot,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        USER: process.env.USER,
        LANG: process.env.LANG,
        LC_ALL: process.env.LC_ALL,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let resultText = "";
    let sessionId = existingMeta?.sessionId;
    let settled = false;

    const finish = (result: CliRunnerResult) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeout);
      options.signal.removeEventListener("abort", onAbort);
      resolve(result);
    };

    const onAbort = () => {
      child.kill("SIGTERM");
      finish({ ok: false, error: "cancelled" });
    };

    options.signal.addEventListener("abort", onAbort);

    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      finish({ ok: false, error: "Agent run failed" });
    }, options.timeoutMs);

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return;
      }

      let event: Record<string, unknown>;
      try {
        event = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      if (event.type === "system" && event.subtype === "init") {
        const nextSessionId =
          typeof event.session_id === "string" ? event.session_id : undefined;
        if (nextSessionId) {
          sessionId = nextSessionId;
          writeCliMeta(options.metaPath, { backend: "cli", sessionId });
        }
        return;
      }

      if (event.type === "assistant") {
        const message = event.message as
          | { content?: Array<{ type?: string; text?: string }> }
          | undefined;
        const text = message?.content
          ?.filter((block) => block.type === "text")
          .map((block) => block.text ?? "")
          .join("");
        if (text) {
          runEventBus.publish(
            options.runId,
            { type: "log", message: sanitizeLogMessage(text) },
            options.eventsPath,
          );
        }
        return;
      }

      if (event.type === "result") {
        const text =
          typeof event.result === "string" ? event.result : resultText;
        resultText = text;
        const ok = event.subtype === "success" && event.is_error !== true;
        finish({
          ok,
          resultText: text,
          error: ok ? undefined : "agent error",
        });
      }
    };

    const stdout = readline.createInterface({ input: child.stdout });
    stdout.on("line", handleLine);

    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (error) => {
      finish({ ok: false, error: clientAgentErrorMessage(error) });
    });

    child.on("close", (code) => {
      stdout.close();
      if (settled) {
        return;
      }
      if (code === 0 && resultText) {
        finish({ ok: true, resultText });
        return;
      }
      finish({
        ok: false,
        error: clientAgentErrorMessage(
          new Error(stderr.trim() || `cursor-agent exited with code ${code ?? "unknown"}`),
        ),
      });
    });
  });
}
