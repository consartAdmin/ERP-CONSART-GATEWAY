import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRotas, buscarRotas, iniciarAtualizacao, escolherDestino } from "../server.js";

const resposta = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const silencioso = { error() {}, info() {} };

test("lê os caminhos ativos e o destino padrão da API", async () => {
  const r = await buscarRotas({ apiUrl: "https://api.x/", token: "t", fetchImpl: resposta(200, {
    routes: [{ name: "demo-infinity", target: "https://erp-demo.run.app" }],
    defaultTarget: "https://erp-00000.run.app",
  }) });
  assert.deepEqual([...r.rotas.keys()], ["/demo-infinity"]);
  assert.equal(r.padrao.origin, "https://erp-00000.run.app");
});

test("lista vazia não troca nada", async () => {
  assert.equal(await buscarRotas({ apiUrl: "https://api.x", token: "t", fetchImpl: resposta(200, { routes: [] }) }), null);
});

test("a atualização troca as rotas e mantém a última lista quando a API falha", async () => {
  const estado = { rotas: parseRotas("bh3supplys=https://b.run.app"), padrao: new URL("https://b.run.app"), origem: "env" };
  let fetchImpl = resposta(200, { routes: [{ name: "demo-infinity", target: "https://d.run.app" }], defaultTarget: "" });
  const at = iniciarAtualizacao({ estado, apiUrl: "https://api.x", token: "t", intervalMs: 1e9, log: silencioso, fetchImpl: (...a) => fetchImpl(...a) });
  await at.atualizar();
  at.parar();
  assert.deepEqual([...estado.rotas.keys()], ["/demo-infinity"]);
  assert.equal(estado.origem, "api");
  assert.equal(estado.padrao.origin, "https://b.run.app"); // destino padrão vazio na API: fica o do serviço
  assert.equal(escolherDestino({ url: "/demo-infinity/api/login" }, estado.rotas, estado.padrao).target.origin, "https://d.run.app");

  fetchImpl = resposta(500, {});
  await at.atualizar();
  assert.deepEqual([...estado.rotas.keys()], ["/demo-infinity"]);
  fetchImpl = async () => { throw new Error("sem rede"); };
  await at.atualizar();
  assert.deepEqual([...estado.rotas.keys()], ["/demo-infinity"]);
  fetchImpl = resposta(200, { routes: [] });
  await at.atualizar();
  assert.deepEqual([...estado.rotas.keys()], ["/demo-infinity"]);
});
