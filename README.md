# ERP CONSART GATEWAY

Serviço pequeno que atende **erp.consart.com.br** e distribui por caminho:

| Endereço | Serviço Cloud Run |
|---|---|
| erp.consart.com.br/sodiminas | erp-infinity-00002 |
| erp.consart.com.br/bh3supplys | erp-infinity-00000 |
| erp.consart.com.br/wrdistribuidora | erp-infinity-00003 |
| erp.consart.com.br/demo-infinity | erp-demo (ERP Infinity Demo) |
| erp.consart.com.br/llvsolucoescomerciais | erp-infinity-00001 (LLV) |
| erp.consart.com.br/limpmax | erp-infinity-00004 (LIMPMAX) |
| erp.consart.com.br/duratta | erp-infinity-00005 (DURATTA) |
| qualquer outro caminho (app desktop, PDV, links antigos, /prodnex, /consart, /logistica-demo) | erp-infinity-00000 |

Assim nenhum cliente depende do ERP de outro, e um cliente novo não precisa de DNS: é só uma linha em `rotas.txt`.

## Caminhos pelo painel da API da Consart

Os caminhos também podem ser editados no painel da API da Consart (**🌐 Gateway**). A cada minuto o
gateway lê `GET /v1/gateway/config` com o token do gateway (gerado no mesmo painel, secret
`GATEWAY_TOKEN` deste repositório). Se a API não responder, ou a lista do painel estiver vazia, o
gateway segue com a última lista que funcionou; ao subir, começa pelo `rotas.txt`. O caminho novo vale
em até 1 minuto, sem deploy. O serviço do cliente continua precisando de `APP_BASE_PATH=/<caminho>`.
`GET /_gateway/health` mostra de onde vieram os caminhos (`origem`: `env` ou `api`).

## Como funciona

- `/<empresa>/...` vai para o serviço da empresa **com o caminho intacto**. O serviço tira o prefixo sozinho com a variável `APP_BASE_PATH=/<empresa>` (middleware `basePath.js`), que também separa o login de cada empresa no navegador.
- Caminho sem prefixo que vem de uma página `/<empresa>` (Referer) vai para a mesma empresa, porque as telas usam caminhos absolutos (`fetch('/api/...')`).
- O resto vai para a linha `*` de `rotas.txt`.
- Sem dependências: só `node:http`/`node:https`.

## Novo cliente

1. No serviço do cliente: `APP_BASE_PATH=/<empresa>` (e o `basePath.js` no código).
2. Acrescente `empresa = nome-do-servico` em `rotas.txt`.
3. `.\deploy.ps1`

## Deploy

**Pelo GitHub (sem PC):** todo merge na `main` que mexe em `rotas.txt`, `server.js`, `Dockerfile` ou
`package.json` publica sozinho (*Actions → Deploy gateway*; também dá para rodar à mão em *Run workflow*).
Usa o mesmo login do Google Cloud dos outros repositórios: variável `GCP_WIF_PROVIDER` (e, se quiser,
`GCP_SA_EMAIL`) ou o secret `GCP_SA_KEY`, em *Settings → Secrets and variables → Actions* deste repositório.

**Pelo PC:**

```powershell
$env:CLOUDSDK_CONFIG = "$env:USERPROFILE\gcloud-00002"   # se a config padrão estiver travada
.\deploy.ps1
```

O script descobre a URL `.run.app` de cada serviço, mostra as rotas e pede confirmação.
Teste depois: `https://<url do gateway>/_gateway/health`.

## Apontar erp.consart.com.br para o gateway

Cloud Run → Mapeamentos de domínio: apagar o mapeamento `erp.consart.com.br → erp-infinity-00000` e criar `erp.consart.com.br → erp-consart-gateway`. O DNS não muda. O certificado novo leva de 15 a 60 minutos, e o site fica fora nesse intervalo: faça fora do horário.

## Testes

```
npm test
```
