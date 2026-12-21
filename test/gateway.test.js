import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { parseRotas, escolherDestino, criarGateway } from "../server.js";

function upstream(name) {
  return http.createServer((req, res) => {
    if (req.url.endsWith("/redir")) {
      res.writeHead(302, { location: `http://${req.headers.host}/x/home` });
      return res.end();
    }
    let body = "";
    req.on("data", c => (body += c));
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ name, url: req.url, method: req.method, host: req.headers.host,
        xfh: req.headers["x-forwarded-host"], referer: req.headers.referer || null, body }));
    });
  });
}

const listen = (s) => new Promise(r => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${s.address().port}`)));
let a, b, gw, urlA, urlB, gwUrl;

before(async () => {
  a = upstream("00002"); b = upstream("00000");
  urlA = await listen(a); urlB = await listen(b);
  const rotas = parseRotas(`sodiminas=${urlA}, bh3supplys=${urlB}/`);
  gw = http.createServer(criarGateway({ rotas, padrao: new URL(urlB), log: { error() {} } }));
  gwUrl = await listen(gw);
});
after(() => { a.close(); b.close(); gw.close(); });

const PUBLIC = "erp.consart.com.br";
async function call(path, { referer, method = "GET", body } = {}) {
  const u = new URL(gwUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: u.hostname, port: u.port, path, method,
      headers: { host: PUBLIC, ...(referer ? { referer } : {}) } }, (res) => {
      let d = ""; res.on("data", c => (d += c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, json: d.startsWith("{") ? JSON.parse(d) : d }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

test("prefixo vai para o serviço da empresa com o caminho intacto", async () => {
  const r = await call("/sodiminas/public/home/home.html?x=1");
  assert.equal(r.json.name, "00002");
  assert.equal(r.json.url, "/sodiminas/public/home/home.html?x=1");
  assert.equal(r.json.host, new URL(urlA).host);
  assert.equal(r.json.xfh, PUBLIC);
  assert.equal((await call("/bh3supplys")).json.name, "00000");
  assert.equal((await call("/SODIMINAS/")).json.name, "00002");
});

test("sem prefixo, vindo de página da empresa, vai para a empresa e o Referer troca de host", async () => {
  const r = await call("/api/products", { referer: `https://${PUBLIC}/sodiminas/public/home/home.html` });
  assert.equal(r.json.name, "00002");
  assert.equal(r.json.url, "/api/products");
  assert.equal(r.json.referer, `${urlA}/sodiminas/public/home/home.html`);
});

test("Referer de outro site não decide o destino", async () => {
  const r = await call("/api/products", { referer: "https://outro.com/sodiminas/x" });
  assert.equal(r.json.name, "00000");
});

test("prefixo explícito vence o Referer", async () => {
  const r = await call("/bh3supplys/x", { referer: `https://${PUBLIC}/sodiminas/y` });
  assert.equal(r.json.name, "00000");
});

test("sem prefixo e sem Referer vai para o PADRAO (links antigos, /prodnex, PDV)", async () => {
  assert.equal((await call("/")).json.name, "00000");
  assert.equal((await call("/prodnex/public/home/home.html")).json.url, "/prodnex/public/home/home.html");
  assert.equal((await call("/sodiminasx")).json.name, "00000");
});

test("POST com corpo passa inteiro", async () => {
  const r = await call("/sodiminas/api/login", { method: "POST", body: '{"u":"a"}' });
  assert.equal(r.json.method, "POST");
  assert.equal(r.json.body, '{"u":"a"}');
});

test("redirect absoluto para o .run.app volta relativo", async () => {
  const r = await call("/sodiminas/redir");
  assert.equal(r.status, 302);
  assert.equal(r.headers.location, "/x/home");
});

test("health", async () => {
  const r = await call("/_gateway/health");
  assert.deepEqual(r.json.rotas, ["/sodiminas", "/bh3supplys"]);
});

test("sem PADRAO, caminho desconhecido dá 404", () => {
  const rotas = parseRotas("sodiminas=https://a.run.app");
  assert.equal(escolherDestino({ url: "/x", host: PUBLIC }, rotas, null), null);
});

test("ROTAS inválida falha cedo", () => {
  assert.throws(() => parseRotas("semigual"));
  assert.throws(() => parseRotas("a b=https://x"));
  assert.throws(() => parseRotas("a=ftp://x"));
});

test("rotas.txt: demo-infinity (demo para leads) vai para o erp-demo", () => {
  const rotas = parseRotas("sodiminas=https://a.run.app, demo-infinity=https://erp-demo.run.app");
  const d = escolherDestino({ url: "/demo-infinity/public/login/login.html", host: "erp.consart.com.br" }, rotas, null);
  assert.equal(d.prefix, "/demo-infinity");
  assert.equal(d.target.host, "erp-demo.run.app");
  const viaRef = escolherDestino({ url: "/api/login", host: "erp.consart.com.br",
    referer: "https://erp.consart.com.br/demo-infinity/public/home/home.html" }, rotas, null);
  assert.equal(viaRef.prefix, "/demo-infinity");
});
