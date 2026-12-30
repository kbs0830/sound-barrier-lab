import { defineConfig } from "vite";

export default defineConfig({
  // 相對路徑：放在任何子路徑下都能跑
  base: "./",
  build: { modulePreload: { polyfill: false } },
});
