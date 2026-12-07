import "dotenv/config";
import { app } from "./app.js";
import { initAppDatabase, shutdownAppDatabase } from "./db/databaseClient.js";
import { closeRateLimitRedis } from "./middlewares/rateLimit.middleware.js";

const port = Number(process.env.PORT || 3000);
let server = null;

async function startServer() {
  await initAppDatabase();
  server = app.listen(port, () => {
    console.log(`LedgerGuard backend is running at http://localhost:${port}`);
  });
}

async function handleShutdown(signal) {
  console.log(`${signal} received, shutting down LedgerGuard backend...`);
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await closeRateLimitRedis();
  await shutdownAppDatabase();
  process.exit(0);
}

process.on("SIGINT", () => handleShutdown("SIGINT"));
process.on("SIGTERM", () => handleShutdown("SIGTERM"));

startServer().catch((err) => {
  console.error("Failed to start LedgerGuard backend:", err);
  process.exit(1);
});
