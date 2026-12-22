# Prepara las variables del panel para Railway y las deja en el portapapeles.
#
# Lee las credenciales de %APPDATA%\resenas-doombo\ y te pide una contrasena para el panel.
# No muestra ningun secreto en pantalla, no los guarda en ningun archivo y no los envia a nadie:
# los pegas tu en Railway (servicio > Variables > Raw Editor).
#
# Uso:  powershell -ExecutionPolicy Bypass -File scripts\variables-nube.ps1

$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:APPDATA 'resenas-doombo'
$client = (Get-Content (Join-Path $dir 'client_secret.json') -Raw -Encoding UTF8 | ConvertFrom-Json).installed
$token  = Get-Content (Join-Path $dir 'token.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $client.client_secret -or -not $token.refresh_token) { throw "Faltan credenciales de Google en $dir." }

function Read-Secret($texto) {
    $s = Read-Host $texto -AsSecureString
    [Net.NetworkCredential]::new('', $s).Password
}

do {
    $p1 = Read-Secret 'Contrasena para entrar al panel (minimo 12 caracteres)'
    $p2 = Read-Secret 'Repitela'
    $ok = $false
    if ($p1 -cne $p2) { Write-Host 'No coinciden. Prueba otra vez.' }
    elseif ($p1.Length -lt 12) { Write-Host 'Demasiado corta: minimo 12 caracteres.' }
    elseif ($p1 -match '["\\$\s]') { Write-Host 'No uses espacios, comillas, $ ni barra invertida.' }
    else { $ok = $true }
} until ($ok)

$vars = @(
    'HOST=0.0.0.0'
    'DB_PATH=/data/resenas.db'
    'SYNC_EVERY_HOURS=24'
    "APP_PASSWORD=`"$p1`""
    "GOOGLE_CLIENT_ID=`"$($client.client_id)`""
    "GOOGLE_CLIENT_SECRET=`"$($client.client_secret)`""
    "GOOGLE_REFRESH_TOKEN=`"$($token.refresh_token)`""
)

# La clave de Anthropic es opcional: solo se incluye si ya esta puesta en el .env.
$envFile = Join-Path $dir '.env'
if (Test-Path $envFile) {
    $linea = Get-Content $envFile | Where-Object { $_ -match '^\s*ANTHROPIC_API_KEY\s*=\s*\S' } | Select-Object -First 1
    if ($linea) { $vars += $linea.Trim() }
}

Set-Clipboard -Value ($vars -join "`r`n")
Write-Host ''
Write-Host "Listo: $($vars.Count) variables copiadas al portapapeles."
Write-Host 'En Railway: servicio > Variables > Raw Editor > pega (Ctrl+V) > Update Variables > Deploy.'
Read-Host 'Cuando las hayas pegado, pulsa Intro para vaciar el portapapeles' | Out-Null
Set-Clipboard -Value ' '
Write-Host 'Portapapeles vaciado.'
