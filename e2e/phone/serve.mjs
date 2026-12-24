// Serves the phone app that `expo export --platform web` made, with the API of the
// test server under the same address.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const root = path.resolve("mobile/dist-web");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".ttf": "font/ttf",
};

http
  .createServer((request, response) => {
    if (request.url.startsWith("/api/")) {
      const headers = { ...request.headers, host: "127.0.0.1:3101" };
      // The installed app sends no origin either.
      delete headers.origin;
      delete headers.referer;
      const forwarded = http.request(
        { host: "127.0.0.1", port: 3101, path: request.url, method: request.method, headers },
        (answer) => {
          response.writeHead(answer.statusCode, answer.headers);
          answer.pipe(response);
        },
      );
      forwarded.on("error", () => response.writeHead(502).end());
      request.pipe(forwarded);
      return;
    }

    const wanted = path.join(root, decodeURIComponent(request.url.split("?")[0]));
    const isFile = wanted.startsWith(root) && fs.existsSync(wanted) && fs.statSync(wanted).isFile();
    const file = isFile ? wanted : path.join(root, "index.html");
    response.writeHead(200, {
      "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
      // SQLite needs these two in a browser.
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "credentialless",
      // An installed app has all its screens, also without internet.
      "Cache-Control":
        file.includes("_expo") || file.includes("assets") ? "max-age=3600" : "no-cache",
    });
    fs.createReadStream(file).pipe(response);
  })
  .listen(3110, "127.0.0.1");
