# Publica la copia exacta de v0.1.0, sin incluir archivos del equipo local.
param([switch]$Public)
$ErrorActionPreference = 'Stop'
function Assert-ExitCode {
    if ($LASTEXITCODE -ne 0) { throw "Comando fallido ($LASTEXITCODE). Se detuvo la publicacion." }
}
Get-Command git, gh -ErrorAction Stop | Out-Null
gh auth status --hostname github.com
if ($LASTEXITCODE -ne 0) {
    gh auth login --hostname github.com --web --git-protocol https --scopes workflow
    Assert-ExitCode
}
$owner = gh api user --jq .login
Assert-ExitCode
$repo = "$owner/localforge-ai"
$visibility = if ($Public) { '--public' } else { '--private' }
$source = Resolve-Path "$PSScriptRoot\.."
$bundle = Join-Path $source 'LocalForge.bundle'
if (Test-Path $bundle) {
    $checkout = Join-Path ([System.IO.Path]::GetTempPath()) ("localforge-" + [guid]::NewGuid().ToString('N'))
    git clone --branch main $bundle $checkout
    Assert-ExitCode
    $source = $checkout
}
Push-Location $source
try {
    $sha = git rev-parse --verify 'v0.1.0^{commit}'
    Assert-ExitCode
    if ($sha -ne (git rev-parse main)) { throw 'La etiqueta y main no coinciden.' }
    gh repo create $repo $visibility --description 'Local GGUF chat and adapter training for Windows and iOS'
    Assert-ExitCode
    $url = "https://github.com/$repo"
    git -c 'credential.https://github.com.helper=' -c 'credential.https://github.com.helper=!gh auth git-credential' push --atomic "$url.git" refs/heads/main refs/tags/v0.1.0
    Assert-ExitCode
    Write-Host "$url/actions"
    $run = $null
    for ($attempt = 0; $attempt -lt 30 -and !$run; $attempt++) {
        Start-Sleep -Seconds 5
        $run = gh run list --repo $repo --workflow build.yml --commit $sha --json databaseId,headBranch --jq '.[] | select(.headBranch == "v0.1.0") | .databaseId'
    }
    if (!$run) { throw "No se pudo verificar el inicio. Revisa $url/actions" }
    gh run watch $run --repo $repo --exit-status
    Assert-ExitCode
    gh release view v0.1.0 --repo $repo --json url,assets
    Assert-ExitCode
} finally { Pop-Location }
