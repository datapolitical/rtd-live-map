// Reproduction helper (a test tool, not part of the deploy): serves dist/ to a phone simulator on this machine, with a logger
// injected into the page and a switch that holds every tile request open for ever (no load, no error).
//   node scripts/sim-repro-server.mjs <dist> <port> <logFile> [earlyMapFile]
//   GET /__hang?on=1&n=5|on=0   hold the next n requests (all, without n), or stop holding; a phone allows 6 connections to one host over HTTP/1.1, so n stays below 6 for /tiles/img/ and /tiles/pm/ ; held ones are never answered
//   POST /__log          the page's own notes (visibility, colour scheme, a census of the tiles every 2 s), appended to logFile
// earlyMapFile replaces the page's early-map.js (to run main's copy against the same page).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const [dist, port, logFile, earlyFile] = process.argv.slice(2);
const root = path.resolve(dist);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".webp": "image/webp", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".pmtiles": "application/octet-stream", ".txt": "text/plain", ".webmanifest": "application/manifest+json" };
let hang = false, hangLeft = 0;
const held = [];
const LOGGER = `<script>(function(){
var T0=Date.now(),last=Date.now(),mq=matchMedia("(prefers-color-scheme: dark)");
function send(o){o.t=Date.now()-T0;o.vis=document.visibilityState;o.dark=mq.matches;try{fetch("/__log",{method:"POST",body:JSON.stringify(o),keepalive:true}).catch(function(){})}catch(e){}}
function census(){var imgs=[].slice.call(document.querySelectorAll("#map .leaflet-tile-pane img.leaflet-tile")),drawn=0,loading=0,faint=0,gone=0;
imgs.forEach(function(i){if(i.complete&&i.naturalWidth>0)drawn++;else if(!i.complete)loading++;var o=i.style.opacity===""?1:parseFloat(i.style.opacity);if(o<0.99)faint++;if(!i.isConnected)gone++});
var m=window.__leafletMap||window.__earlyMap,s=m?m.getSize():null,w=window.__rtdTileWatch;
return {imgs:imgs.length,drawn:drawn,loading:loading,faint:faint,zoom:m?m.getZoom():null,size:s?s.x+"x"+s.y:null,net:w?{scans:w.scans,acts:w.acts,replaced:w.replaced,unfaded:w.unfaded,rebuilds:w.rebuilds,lookRedraws:w.lookRedraws,schemeChanges:w.schemeChanges,lastAct:w.lastAct&&w.lastAct.did,last:w.lastScan&&w.lastScan.found}:null}}
["visibilitychange","pageshow","pagehide","freeze","resume","focus","blur","resize"].forEach(function(n){(n==="visibilitychange"||n==="freeze"||n==="resume"?document:window).addEventListener(n,function(){send({ev:n,c:census()})})});
mq.addEventListener("change",function(){send({ev:"scheme-change",c:census()})});
setInterval(function(){var n=Date.now(),gap=n-last;last=n;send({ev:gap>5000?"tick-after-gap":"tick",gap:gap,c:census()})},2000);
send({ev:"start",ua:navigator.userAgent,standalone:navigator.standalone===true});
})();</script>`;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const p = decodeURIComponent(url.pathname);
  if (p === "/__log") { let body = ""; req.on("data", (d) => (body += d)); req.on("end", () => { fs.appendFileSync(logFile, body + "\n"); res.writeHead(204); res.end(); }); return; }
  if (p === "/__hang") { hang = url.searchParams.get("on") === "1"; hangLeft = +(url.searchParams.get("n") || 1e9); fs.appendFileSync(logFile, JSON.stringify({ ev: "server-hang", on: hang, heldSoFar: held.length }) + "\n"); res.writeHead(200); return res.end("hang=" + hang + "\n"); }
  if (hang && hangLeft > 0 && /^\/tiles\/(img|pm)\//.test(p)) { hangLeft--; held.push(res); req.on("error", () => {}); return; } // never answered
  if (earlyFile && /^\/early-map(\.[0-9a-f]+)?\.js$/.test(p)) { res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" }); return res.end(fs.readFileSync(earlyFile)); }
  let file = path.join(root, p);
  if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (fs.existsSync(file) && fs.existsSync(path.join(file, "index.html"))) file = path.join(file, "index.html");
    else if (/^\/(tiles|vendor|live)\//.test(p) && /\.[a-z0-9]+$/.test(p)) { res.writeHead(404); return res.end(); }
    else file = path.join(root, "index.html");
  }
  const type = TYPES[path.extname(file)] || "application/octet-stream";
  if (path.basename(file) === "index.html") { const html = fs.readFileSync(file, "utf8").replace(/<head[^>]*>/i, (m) => m + LOGGER); res.writeHead(200, { "content-type": type, "cache-control": "no-store" }); return res.end(html); }
  const size = fs.statSync(file).size;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
  if (m) {
    const start = m[1] === "" ? Math.max(0, size - +m[2]) : +m[1], end = m[1] === "" || m[2] === "" ? size - 1 : Math.min(+m[2], size - 1);
    res.writeHead(206, { "content-type": type, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1, "accept-ranges": "bytes" });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { "content-type": type, "content-length": size, "accept-ranges": "bytes", "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
});
server.listen(+port, "127.0.0.1", () => console.log("serving", root, "on", port));
