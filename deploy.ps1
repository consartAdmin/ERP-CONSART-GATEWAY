# ╔══════════════════════════════════════════════════════════════════════╗
# ║ deploy.ps1 — publica o ERP CONSART GATEWAY no Cloud Run              ║
# ╚══════════════════════════════════════════════════════════════════════╝
# Uso (PowerShell, na pasta do repositório):
#   $env:CLOUDSDK_CONFIG = "$env:USERPROFILE\gcloud-00002"   # se a config padrão estiver travada
#   .\deploy.ps1            # mostra as rotas e pede confirmação
#   .\deploy.ps1 -Sim       # sem confirmação
#
# Lê rotas.txt, descobre a URL .run.app de cada serviço e publica com ROTAS/PADRAO.

param(
  [string]$Project = "erp-infinity-0-to-9",
  [string]$Region  = "us-central1",
  [string]$Service = "erp-consart-gateway",
  [switch]$Sim
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$urls = @{}
function Get-ServiceUrl([string]$nome) {
  if (-not $urls.ContainsKey($nome)) {
    $u = (& gcloud run services describe $nome --project $Project --region $Region --format "value(status.url)").Trim()
    if ($LASTEXITCODE -ne 0 -or -not $u) { throw "❌ Serviço Cloud Run não encontrado: $nome" }
    $urls[$nome] = $u
  }
  return $urls[$nome]
}

$rotas = @()
$padrao = ""
foreach ($linha in Get-Content rotas.txt -Encoding UTF8) {
  $l = ($linha -replace "#.*$", "").Trim()
  if (-not $l) { continue }
  $partes = $l -split "=", 2
  if ($partes.Count -ne 2) { throw "❌ Linha inválida em rotas.txt: $linha" }
  $empresa = $partes[0].Trim().ToLower()
  $url = Get-ServiceUrl $partes[1].Trim()
  if ($empresa -eq "*") { $padrao = $url } else { $rotas += "$empresa=$url" }
}
if ($rotas.Count -eq 0) { throw "❌ rotas.txt sem nenhuma empresa." }

Write-Host ""
Write-Host "Serviço: $Service ($Project, $Region)"
foreach ($r in $rotas) { $p = $r -split "=", 2; Write-Host ("  erp.consart.com.br/{0,-12} → {1}" -f $p[0], $p[1]) }
Write-Host ("  {0,-30} → {1}" -f "sem prefixo", $(if ($padrao) { $padrao } else { "404" }))
Write-Host ""

if (-not $Sim) {
  $ok = Read-Host "Publicar? (s/N)"
  if ($ok -notmatch "^[sS]") { Write-Host "Cancelado."; exit 1 }
}

# "^@^" troca o separador do --set-env-vars (ROTAS tem vírgulas)
$envVars = "^@^ROTAS=$($rotas -join ',')@PADRAO=$padrao"
# Caminhos do painel da API da Consart (aba Gateway): $env:GATEWAY_TOKEN = "gw_..." antes de rodar
if ($env:GATEWAY_TOKEN) {
  $envVars += "@CONSART_API_URL=https://api.producao.consart.com.br@GATEWAY_TOKEN=$($env:GATEWAY_TOKEN)"
} else {
  Write-Host "Sem `$env:GATEWAY_TOKEN: o gateway usa só o rotas.txt (os caminhos do painel ficam de fora)." -ForegroundColor Yellow
}

& gcloud run deploy $Service `
  --project $Project --region $Region `
  --source . `
  --allow-unauthenticated `
  --memory 256Mi --cpu 1 `
  --min-instances 0 --max-instances 10 `
  --concurrency 250 `
  --timeout 3600 `
  --set-env-vars $envVars
if ($LASTEXITCODE -ne 0) { throw "❌ gcloud run deploy falhou." }

$gw = Get-ServiceUrl $Service
Write-Host ""
Write-Host "✅ Publicado: $gw"
Write-Host "   Teste: $gw/_gateway/health"
