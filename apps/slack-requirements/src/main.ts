import { pino } from "pino";
import { createBoltApp } from "./bolt-app.js";
import { loadEnv } from "./env.js";

const logger = pino({ name: "slack-requirements" });

const config = loadEnv(process.env);
if (!config.ok) {
  logger.fatal(config.error);
  process.exit(1);
}

try {
  const app = await createBoltApp(config.env, logger);
  await app.start();
  logger.info("connected over Socket Mode");
} catch (error) {
  logger.fatal({ err: error }, "failed to start");
  process.exit(1);
}
