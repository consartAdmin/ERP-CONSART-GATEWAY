// ╔══════════════════════════════════════════════════════════════════════╗
// ║ ERP CONSART GATEWAY                                                 ║
// ║ erp.consart.com.br/<empresa> → serviço Cloud Run de cada cliente     ║
// ╚══════════════════════════════════════════════════════════════════════╝
//
// Configuração (variáveis de ambiente do serviço):
//   ROTAS  = "sodiminas=https://erp-infinity-00002-....run.app,bh3supplys=https://erp-infinity-00000-....run.app"
//   PADRAO = https://erp-infinity-00000-....run.app   (opcional: destino do que não tem prefixo)
//
// Para cada requisição:
//   1. /<empresa> ou /<empresa>/... → serviço da empresa, com o caminho intacto
//      (o serviço tira o prefixo sozinho com APP_BASE_PATH=/<empresa>).
//   2. Caminho sem prefixo vindo de uma página /<empresa> (Referer) → mesma empresa.
//      As telas usam caminhos absolutos (fetch('/api/...'), '/public/...').
//   3. O resto → PADRAO (app desktop, PDV, links antigos, /prodnex, /consart...).
//      Sem PADRAO → 404.
//
// Sem dependências: só node:http / node:https.

import http from "node:http";
import https from "node:https";

const PORT = Number(process.env.PORT || 8080);
const TIMEOUT_MS = Number(process.env.TIMEOUT_MS || 3600000);

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "host",
]);

function parseTarget(raw, label) {
  const s = String(raw || "").trim().replace(/\/+$/, "");
  if (!s) return null;
  const u = new URL(s);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error(`${label}: URL inválida (${s})`);
  return u;
}

export function parseRotas(raw) {
  const rotas = new Map();
  for (const item of String(raw || "").split(",").map(s => s.trim()).filter(Boolean)) {
    const i = item.indexOf("=");
    if (i < 1) throw new Error(`ROTAS: item sem "nome=url": ${item}`);
    const nome = item.slice(0, i).trim().replace(/^\/+|\/+$/g, "").toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(nome)) throw new Error(`ROTAS: nome inválido: ${nome}`);
    rotas.set(`/${nome}`, parseTarget(item.slice(i + 1), `ROTAS ${nome}`));
  }
  return rotas;
}

function hasPrefix(p, prefix) {
  const lower = p.toLowerCase();
  return lower === prefix || lower.startsWith(`${prefix}/`) || lower.startsWith(`${prefix}?`);
}

function prefixOf(pathname, rotas) {
  for (const prefix of rotas.keys()) if (hasPrefix(pathname, prefix)) return prefix;
  return null;
}

// Decide o destino de uma requisição. Exportado para os testes.
export function escolherDestino({ url, host, referer }, rotas, padrao) {
  const direto = prefixOf(url, rotas);
  if (direto) return { prefix: direto, target: rotas.get(direto) };

  if (referer) {
    try {
      const r = new URL(referer);
      if (!host || r.host === host) {
        const viaRef = prefixOf(r.pathname, rotas);
        if (viaRef) return { prefix: viaRef, target: rotas.get(viaRef) };
      }
    } catch { /* Referer inválido: ignora */ }
  }

  return padrao ? { prefix: null, target: padrao } : null;
}

export function criarGateway({ rotas, padrao, log = console }) {
  return (req, res) => {
    const url = req.url || "/";

    if (url === "/_gateway/health") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: true, rotas: [...rotas.keys()], padrao: Boolean(padrao) }));
    }

    const host = req.headers.host || "";
    const destino = escolherDestino({ url, host, referer: req.headers.referer }, rotas, padrao);
    if (!destino) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      return res.end("Endereço não encontrado.");
    }

    const { target } = destino;
    const client = target.protocol === "https:" ? https : http;

    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (!HOP_BY_HOP.has(k.toLowerCase())) headers[k] = v;
    }
    headers.host = target.host;
    headers["x-forwarded-host"] = host;
    headers["x-forwarded-proto"] = req.headers["x-forwarded-proto"] || "https";

    // Os apps comparam o host do Referer com o próprio host (encaminhamento por Referer).
    // Atrás do gateway o host deles é o .run.app: troca o host público pelo do destino.
    if (headers.referer) {
      try {
        const r = new URL(headers.referer);
        if (r.host === host) {
          r.protocol = target.protocol;
          r.host = target.host;
          headers.referer = r.toString();
        }
      } catch { /* deixa como veio */ }
    }

    const upstream = client.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        method: req.method,
        path: url,
        headers,
      },
      (up) => {
        const out = {};
        for (const [k, v] of Object.entries(up.headers)) {
          if (!HOP_BY_HOP.has(k.toLowerCase())) out[k] = v;
        }
        // Redirect absoluto para o .run.app volta para o domínio público
        if (out.location && String(out.location).startsWith(target.origin)) {
          out.location = String(out.location).slice(target.origin.length) || "/";
        }
        res.writeHead(up.statusCode || 502, out);
        up.pipe(res);
      }
    );

    upstream.setTimeout(TIMEOUT_MS, () => upstream.destroy(new Error("timeout")));
    upstream.on("error", (err) => {
      log.error(`[gateway] ${req.method} ${url} → ${target.origin}: ${err.message}`);
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
        res.end("Sistema indisponível no momento.");
      } else {
        res.destroy();
      }
    });
    req.on("aborted", () => upstream.destroy());

    req.pipe(upstream);
  };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const rotas = parseRotas(process.env.ROTAS);
  const padrao = parseTarget(process.env.PADRAO, "PADRAO");
  for (const [p, t] of rotas) console.log(`[gateway] ${p} → ${t.origin}`);
  console.log(`[gateway] sem prefixo → ${padrao ? padrao.origin : "404"}`);

  const server = http.createServer(criarGateway({ rotas, padrao }));
  server.requestTimeout = 0;
  server.listen(PORT, () => console.log(`[gateway] ouvindo na porta ${PORT}`));
}
