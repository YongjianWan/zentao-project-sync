# Build dependencies only. Does not change the system, user profile, installed programs or PATH.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cache = Join-Path $root 'dist\windows-tools'
New-Item -ItemType Directory -Path $cache -Force | Out-Null

function Confirm-HexuBuildFile([string]$FilePath, [string]$Expected) {
    if ((Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash -ne $Expected) {
        throw "Unexpected build input: $FilePath"
    }
}

function Get-HexuBuildAsset([string]$Name, [string]$Source, [string]$Digest) {
    $file = Join-Path $cache $Name
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) {
        Invoke-WebRequest -UseBasicParsing -Uri $Source -OutFile $file
    }
    Confirm-HexuBuildFile $file $Digest
    return $file
}

$wv = Get-HexuBuildAsset 'webview2.zip' 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4402.50/microsoft.web.webview2.1.0.4402.50.nupkg' 'CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B'
$wx = Get-HexuBuildAsset 'wix314.zip' 'https://github.com/wixtoolset/wix3/releases/download/wix3141rtm/wix314-binaries.zip' '6AC824E1642D6F7277D0ED7EA09411A508F6116BA6FAE0AA5F2C7DAA2FF43D31'
Get-HexuBuildAsset 'Bun-LICENSE.md' 'https://raw.githubusercontent.com/oven-sh/bun/bun-v1.4.5/LICENSE.md' '362FE32C954EC829240BD7429C53D705EEF08C6BFA45FFC2D02005F857CBA4DD' | Out-Null
$webDir = Join-Path $cache 'webview2'
$wixDir = Join-Path $cache 'wix314'
if (!(Test-Path -LiteralPath $webDir)) { Expand-Archive -LiteralPath $wv -DestinationPath $webDir }
if (!(Test-Path -LiteralPath $wixDir)) { Expand-Archive -LiteralPath $wx -DestinationPath $wixDir }
foreach ($item in @((Join-Path $wixDir 'light.exe'), (Join-Path $wixDir 'candle.exe'), (Join-Path $wixDir 'WixUIExtension.dll'), (Join-Path $webDir 'lib\net462\Microsoft.Web.WebView2.Core.dll'), (Join-Path $webDir 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'), (Join-Path $webDir 'runtimes\win-x64\native\WebView2Loader.dll'))) {
    if (!(Test-Path -LiteralPath $item -PathType Leaf)) { throw "Missing file: $item" }
}
$bun = $env:BUN_EXE
if (!$bun) {
    $binDir = Join-Path $root 'dist\build-tools'
    $bun = Join-Path $binDir 'node_modules\@oven\bun-windows-x64\bin\bun.exe'
    if (!(Test-Path -LiteralPath $bun)) {
        npm.cmd install --prefix $binDir --ignore-scripts --no-fund --no-audit --no-save '@oven/bun-windows-x64@1.4.5'
        if ($LASTEXITCODE -ne 0) { throw 'Missing build runtime' }
    }
}
Confirm-HexuBuildFile $bun 'E06AD0864463C68892AE71A2A64AF7EAE1585CAC5DD9B80BC042F45605587CB1'
Write-Output 'Hexu Windows desktop build inputs ready.'
