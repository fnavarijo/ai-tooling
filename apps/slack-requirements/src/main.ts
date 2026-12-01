import { createBoltApp } from "./bolt-app.js";
import { loadEnv } from "./env.js";

const config = loadEnv(process.env);
if (!config.ok) {
  console.error(config.error);
  process.exit(1);
}

const app = await createBoltApp(config.env);
await app.start();
console.log("slack-requirements connected over Socket Mode");
