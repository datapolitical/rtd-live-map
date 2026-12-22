// A static server for dist/ that answers range requests (the zoom 16 and 17 archives are read by range), with the
// _headers-free essentials: unknown paths get index.html like Cloudflare Pages does for a single page app. Used by the
// zoom 17 checks (scripts/z17-check.mjs); not part of the deploy.
// Options: hide: a RegExp; paths matching it answer 404 (then index.html for the non-file paths, as Pages would).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".webp": "image/webp", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".pmtiles": "application/octet-stream", ".txt": "text/plain", ".webmanifest": "application/manifest+json" };

export function serve(dist, { hide = null, log = null } = {}) {
  const root = path.resolve(dist);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const p = decodeURIComponent(url.pathname);
    if (log) log(p, req.headers.range || "");
    let file = path.join(root, p);
    if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
    const hidden = hide && hide.test(p);
    if (hidden || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      if (fs.existsSync(file) && fs.statSync(file).isDirectory() && fs.existsSync(path.join(file, "index.html")) && !hidden) file = path.join(file, "index.html");
      else if (/^\/(tiles|vendor|live)\//.test(p) && /\.[a-z0-9]+$/.test(p) && !/manifest\/.*\.json$/.test(p)) { res.writeHead(404); return res.end(); }
      else file = path.join(root, "index.html"); // like Pages: an unknown address answers with the page
    }
    const size = fs.statSync(file).size, type = TYPES[path.extname(file)] || "application/octet-stream";
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    if (m) {
      const start = m[1] === "" ? Math.max(0, size - +m[2]) : +m[1], end = m[1] === "" || m[2] === "" ? size - 1 : Math.min(+m[2], size - 1);
      if (start > end || start >= size) { res.writeHead(416, { "content-range": `bytes */${size}` }); return res.end(); }
      res.writeHead(206, { "content-type": type, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1, "accept-ranges": "bytes" });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { "content-type": type, "content-length": size, "accept-ranges": "bytes" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) })));
}
