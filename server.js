// ╔══════════════════════════════════════════════════════════════════════╗
// ║ ERP CONSART GATEWAY                                                 ║
// ║ erp.consart.com.br/<empresa> → serviço Cloud Run de cada cliente     ║
// ╚══════════════════════════════════════════════════════════════════════╝
//
// Configuração (variáveis de ambiente do serviço):
//   ROTAS  = "sodiminas=https://erp-infinity-00002-....run.app,bh3supplys=https://erp-infinity-00000-....run.app"
//   PADRAO = https://erp-infinity-00000-....run.app   (opcional: destino do que não tem prefixo)
//   CONSART_API_URL + GATEWAY_TOKEN (opcionais): a cada minuto o gateway lê os caminhos editados no
//   painel da API da Consart (aba Gateway, GET /v1/gateway/config). Se a API não responder, ou
//   devolver a lista vazia, ele segue com a última lista que funcionou (no começo, ROTAS/PADRAO).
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

/**
 * Lê os caminhos na API da Consart. Devolve null se a lista vier vazia (o gateway mantém a atual).
 * Lança erro se a API não responder ou responder com erro.
 */
export async function buscarRotas({ apiUrl, token, fetchImpl = fetch, timeoutMs = 10000 }) {
  const base = String(apiUrl).replace(/\/+$/, "");
  const res = await fetchImpl(`${base}/v1/gateway/config`, {
    headers: { "x-gateway-token": token, accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`API da Consart respondeu ${res.status}`);
  const data = await res.json();
  const lista = Array.isArray(data?.routes) ? data.routes : [];
  if (!lista.length) return null;
  const rotas = parseRotas(lista.map((r) => `${r.name}=${r.target}`).join(","));
  const padrao = parseTarget(data.defaultTarget, "defaultTarget");
  return { rotas, padrao };
}

/**
 * Atualiza `estado` com os caminhos da API a cada `intervalMs`. Falha ou lista vazia: mantém o estado.
 * O destino padrão da API só vale se estiver preenchido; senão fica o PADRAO do serviço.
 */
export function iniciarAtualizacao({ estado, apiUrl, token, intervalMs = 60000, log = console, fetchImpl }) {
  const atualizar = async () => {
    try {
      const novo = await buscarRotas({ apiUrl, token, fetchImpl });
      if (!novo) return;
      const mudou = JSON.stringify([...novo.rotas].map(([k, v]) => [k, v.origin])) !== JSON.stringify([...estado.rotas].map(([k, v]) => [k, v.origin]));
      estado.rotas = novo.rotas;
      if (novo.padrao) estado.padrao = novo.padrao;
      estado.origem = "api";
      estado.atualizadoEm = new Date().toISOString();
      if (mudou) for (const [p, t] of estado.rotas) log.info?.(`[gateway] (API) ${p} → ${t.origin}`);
    } catch (err) {
      estado.erro = err.message;
      log.error(`[gateway] não consegui ler os caminhos na API da Consart: ${err.message} (sigo com a última lista)`);
    }
  };
  const timer = setInterval(atualizar, intervalMs);
  timer.unref?.();
  return { atualizar, parar: () => clearInterval(timer) };
}

export function criarGateway({ rotas, padrao, estado = { rotas, padrao, origem: "env" }, log = console }) {
  return (req, res) => {
    const url = req.url || "/";
    const { rotas, padrao } = estado;

    if (url === "/_gateway/health") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: true, rotas: [...rotas.keys()], padrao: Boolean(padrao), origem: estado.origem ?? "env", atualizadoEm: estado.atualizadoEm ?? null }));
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

  const estado = { rotas, padrao, origem: "env" };
  const apiUrl = process.env.CONSART_API_URL;
  const token = process.env.GATEWAY_TOKEN;
  if (apiUrl && token) {
    const atualizacao = iniciarAtualizacao({ estado, apiUrl, token, intervalMs: Number(process.env.ATUALIZAR_MS || 60000) });
    atualizacao.atualizar();
    console.log(`[gateway] caminhos também vêm da API da Consart (${apiUrl}), a cada minuto`);
  }

  const server = http.createServer(criarGateway({ estado }));
  server.requestTimeout = 0;
  server.listen(PORT, () => console.log(`[gateway] ouvindo na porta ${PORT}`));
}
