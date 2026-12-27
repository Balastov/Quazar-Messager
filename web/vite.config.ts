/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** CSP у страниц своя, в <meta>: у index.html и у watch.html (плеер «Совместного просмотра») они разные. */
const headers = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "frame-ancestors 'self'",
};

/**
 * Список файлов сборки для офлайн-оболочки: service worker (public/sw.js) докачивает их в кэш,
 * чтобы сайт открывался и без связи с сервером, на любом экране, а не только на уже открытых.
 */
function shellAssets(): Plugin {
  return {
    name: "quazar-shell-assets",
    apply: "build",
    generateBundle(_options, bundle) {
      const files = new Set(Object.keys(bundle).filter((file) => file.startsWith("assets/") && !file.endsWith(".map"))
        .map((file) => "/" + file));
      // Шрифты и фоны из public, на которые ссылаются стили, — без них оболочка ждёт сеть.
      for (const item of Object.values(bundle)) {
        if (item.type !== "asset" || !item.fileName.endsWith(".css")) continue;
        for (const [, url] of String(item.source).matchAll(/url\(["']?(\/(?!\/)[^"')]+)/g)) files.add(url);
      }
      this.emitFile({ type: "asset", fileName: "shell-assets.json", source: JSON.stringify({ files: [...files].sort() }) });
    },
  };
}

export default defineConfig({
  plugins: [react(), shellAssets()],
  server: {
    port: 3000,
    headers,
    proxy: {
      "/api": {
        target: "http://localhost:8000",
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
      "/media": {
        target: "http://localhost:8000",
      },
      // Настройки входа для ИИ-коннекторов (ChatGPT, Claude) — в корне сайта, отдаёт бэкенд.
      "/.well-known/oauth-": {
        target: "http://localhost:8000",
      },
      "/ws": {
        target: "ws://localhost:8000",
        ws: true,
      },
    },
  },
  preview: {
    headers,
  },
  build: { rollupOptions: { input: ["index.html", "watch.html"] } },
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts"],
    setupFiles: ["src/test/noNetwork.ts"],
  },
});
