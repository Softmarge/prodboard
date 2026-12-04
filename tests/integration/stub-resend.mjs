import http from "http"; import fs from "fs";
const log = "/tmp/emails.jsonl"; fs.writeFileSync(log, "");
http.createServer((req, res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
  const body = JSON.parse(b || "null"); const msgs = Array.isArray(body) ? body : [body];
  for (const m of msgs) fs.appendFileSync(log, JSON.stringify({ path: req.url, to: m.to, subject: m.subject, text: m.text, html: m.html }) + "\n");
  res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(Array.isArray(body) ? { data: msgs.map(() => ({ id: "x" })) } : { id: "x" }));
}); }).listen(4010);
