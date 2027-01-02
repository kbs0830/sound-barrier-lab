// 用正式建置的 dist 起一個本機伺服器，標頭照 public/_headers。只綁 127.0.0.1，port 自動挑。
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".png": "image/png",
};

export async function serve() {
  if (!existsSync(join(dist, "index.html"))) throw new Error("先建置：pnpm build");
  // _headers 只有一組 /* 規則
  const headers = Object.fromEntries(
    [...readFileSync(join(root, "public", "_headers"), "utf8").matchAll(/^\s+([\w-]+):\s*(.+?)\s*$/gm)].map((m) => [m[1], m[2]]),
  );
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    const file = join(dist, pathname === "/" ? "index.html" : pathname);
    const body = file.startsWith(dist + sep) && pathname !== "/_headers" ? await readFile(file).catch(() => null) : null;
    if (!body) return response.writeHead(404).end();
    response.writeHead(200, { ...headers, "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }).end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
