// A small HTTP CONNECT proxy that shapes the link for a browser check: every chunk is delayed by `latency` ms each way
// and the downstream is limited to `bps` bytes per second, so a page, its files, the relay's socket and the worker's own
// requests all feel the same poor connection (the browser's DevTools throttling does not cover navigations). Counts the
// bytes that came down since the last reset. Changed while running: set({ latency, bps }).
import http from "node:http";
import net from "node:net";

export async function startShaper() {
  const profile = { latency: 0, bps: Infinity };
  const count = { down: 0, up: 0 };
  const server = http.createServer((req, res) => { res.writeHead(501); res.end(); });
  const shape = (from, to, counter) => {
    let free = 0;
    from.on("data", (chunk) => {
      const now = Date.now();
      const start = Math.max(now + profile.latency, free);
      free = start + (counter === "down" && Number.isFinite(profile.bps) ? (chunk.length / profile.bps) * 1000 : 0);
      count[counter] += chunk.length;
      setTimeout(() => { if (!to.destroyed) to.write(chunk); }, Math.max(0, free - now));
    });
    from.on("end", () => setTimeout(() => { if (!to.destroyed) to.end(); }, Math.max(0, free - Date.now()) + 1));
    from.on("error", () => to.destroy());
  };
  server.on("connect", (req, client, head) => {
    const [host, port] = req.url.split(":");
    const upstream = net.connect(Number(port) || 443, host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head && head.length) upstream.write(head);
      shape(client, upstream, "up");
      shape(upstream, client, "down");
    });
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    server: `http://127.0.0.1:${server.address().port}`,
    set: (next) => { profile.latency = next.latency ?? 0; profile.bps = next.bps ?? Infinity; },
    resetBytes: () => { count.down = 0; count.up = 0; },
    bytes: () => ({ ...count }),
    close: () => server.close()
  };
}
