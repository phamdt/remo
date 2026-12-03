import { spawn } from "node:child_process";

const SECRET_ENV_MAP: Record<string, string> = {
  "remo-remote-agent-token": "REMOTE_AGENT_TOKEN",
  "remo-cursor-api-key": "CURSOR_API_KEY",
  "remo-github-token": "GITHUB_TOKEN",
};

const PLACEHOLDER_VALUES = new Set(["unset", "placeholder", "changeme"]);

function resolveProjectId(): string | undefined {
  return process.env.REMO_GCP_PROJECT ?? process.env.GOOGLE_CLOUD_PROJECT;
}

async function readSecret(projectId: string, secretName: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn(
      "gcloud",
      [
        "secrets",
        "versions",
        "access",
        "latest",
        `--secret=${secretName}`,
        `--project=${projectId}`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", () => resolve(undefined));
    child.on("close", (code) => {
      if (code !== 0) {
        console.warn(`[gcp-secrets] skip ${secretName}: ${stderr.trim()}`);
        resolve(undefined);
        return;
      }
      resolve(stdout.trim() || undefined);
    });
  });
}

/** Loads missing env vars from GCP Secret Manager when running on GCE. */
export async function loadGcpSecretsIntoEnv(): Promise<void> {
  const projectId = resolveProjectId();
  if (!projectId) {
    return;
  }

  for (const [secretName, envVar] of Object.entries(SECRET_ENV_MAP)) {
    if (process.env[envVar]) {
      continue;
    }

    const value = await readSecret(projectId, secretName);
    if (!value || PLACEHOLDER_VALUES.has(value)) {
      continue;
    }
    process.env[envVar] = value;
    console.log(`[gcp-secrets] loaded ${envVar} from ${secretName}`);
  }
}
