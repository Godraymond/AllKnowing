// A small local web server for the page under test (so reloads, storage and the microphone behave as on a site).
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".json": "application/json", ".webm": "video/webm" };
module.exports = (root = process.env.PAGE_ROOT || path.join(__dirname, "..")) => new Promise((resolve) => {
  const srv = http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(req.url.split("?")[0]).replace(/^\/+/, "") || "index.html");
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); res.end("not found"); return; }
      res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
      res.end(data);
    });
  });
  srv.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${srv.address().port}/index.html`, close: () => srv.close() }));
});
