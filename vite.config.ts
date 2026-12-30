import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Emits `dist/client/precache-manifest.json` after Vite finishes building so
 * `public/sw.js` precaches the complete app shell, worker bundle, IBM Plex
 * fonts, icons, and SQLite-WASM binary for 0-network offline cold launches.
 */
function deuxcerPwaPrecachePlugin(outDirRel: string): Plugin {
  return {
    name: "deuxcer-pwa-precache",
    apply: "build",
    closeBundle() {
      const outDir = path.resolve(outDirRel);
      if (!fs.existsSync(outDir)) return;

      const urls = new Set<string>(["/", "/index.html"]);
      const hash = crypto.createHash("sha256");

      function walk(dir: string) {
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full);
          } else if (entry.isFile()) {
            const rel = path
              .relative(outDir, full)
              .split(path.sep)
              .join("/");
            if (rel === "sw.js" || rel === "precache-manifest.json") continue;
            if (rel.endsWith(".map")) continue;
            urls.add(`/${rel}`);
            hash.update(rel);
            const stat = fs.statSync(full);
            hash.update(String(stat.size));
            hash.update(String(Math.floor(stat.mtimeMs)));
          }
        }
      }

      walk(outDir);
      const manifest = {
        version: hash.digest("hex").slice(0, 12),
        generatedAt: new Date().toISOString(),
        urls: Array.from(urls).sort(),
      };
      fs.writeFileSync(
        path.join(outDir, "precache-manifest.json"),
        `${JSON.stringify(manifest, null, 2)}\n`,
        "utf8",
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), deuxcerPwaPrecachePlugin("dist/client")],
  optimizeDeps: {
    exclude: ["@sqlite.org/sqlite-wasm"],
  },
  worker: {
    format: "es",
  },
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
  },
  server: {
    port: 5175,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3458",
        changeOrigin: true,
      },
    },
  },
});
