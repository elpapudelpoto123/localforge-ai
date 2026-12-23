param([switch]$Vulkan)
$ErrorActionPreference = "Stop"
function Confirm-Command { if ($LASTEXITCODE -ne 0) { throw "Comando fallido ($LASTEXITCODE)" } }
Push-Location "$PSScriptRoot\.."
try {
    python scripts/deps.py
    Confirm-Command
    $gpu = if ($Vulkan) { 'ON' } else { 'OFF' }
    cmake -S . -B build-win -G "Visual Studio 17 2022" -A x64 "-DGGML_VULKAN=$gpu"
    Confirm-Command
    cmake --build build-win --config Release --target LocalForge native_tests --parallel 3
    Confirm-Command
    ctest --test-dir build-win -C Release --output-on-failure
    Confirm-Command
    New-Item -ItemType Directory -Path dist -Force | Out-Null
    Copy-Item build-win\Release\LocalForge.exe dist\LocalForge.exe -Force
    Get-FileHash dist\LocalForge.exe -Algorithm SHA256
} finally { Pop-Location }
