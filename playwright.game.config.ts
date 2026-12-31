import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const PYTHON = process.env.STUDIO_PYTHON ?? ".toolchain/venv/bin/python";
const gameDir = resolve(process.env.COLOR_DUEL_DIR ?? "../color-duel");
const lugas = existsSync(resolve(gameDir, "contracts/pack.ts"));
const baseURL = "http://127.0.0.1:4176";

export default defineConfig({
  testDir: "tests/game-integration",
  testMatch: lugas ? /lugas\.spec\.ts$/ : /game\.spec\.ts$/,
  timeout: 120_000,
  forbidOnly: true,
  use: {
    baseURL,
    headless: true,
  },
  webServer: {
    command: lugas
      ? `${PYTHON} tests/game-integration/prepare_lugas.py && bun tests/game-integration/.serve-lugas/server.js --studio-test`
      : `${PYTHON} tests/game-integration/prepare_game.py && node tests/static-server.mjs 4176 tests/game-integration/.serve`,
    env: lugas ? { PORT: "4176", COLOR_DUEL_ROOT: "tests/game-integration/.serve-lugas" } : undefined,
    url: `${baseURL}${lugas ? "/api/v1/catalog" : "/index.html"}`,
    reuseExistingServer: false,
    timeout: 600_000,
  },
});
