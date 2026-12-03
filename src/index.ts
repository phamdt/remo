import { loadGcpSecretsIntoEnv } from "./security/gcp-secrets.js";
import { startServer } from "./server.js";

await loadGcpSecretsIntoEnv();
startServer();
