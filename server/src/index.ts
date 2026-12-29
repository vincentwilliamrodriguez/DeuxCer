import { createApp } from "./app.js";
import { getServerBindConfig, loadEnv } from "./config.js";

loadEnv();

const { host, port } = getServerBindConfig();
const instance = createApp();

const server = instance.app.listen(port, host, () => {
  console.log(`DeuxCer API listening on http://${host}:${port}`);
});

function shutdown(signal: string): void {
  console.log(`Received ${signal}, shutting down DeuxCer API...`);
  server.close(() => {
    instance.close();
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
