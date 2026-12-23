param([switch]$Cpu)
$ErrorActionPreference = 'Stop'
function Check-Result { if ($LASTEXITCODE -ne 0) { throw "Falló la instalación ($LASTEXITCODE)" } }
$root = Join-Path $env:LOCALAPPDATA 'LocalForge'
$envPath = Join-Path $root 'Runtime'
py -3.12 -m venv $envPath
Check-Result
$python = Join-Path $envPath 'Scripts\python.exe'
$channel = if ($Cpu) { 'cpu' } else { 'cu128' }
& $python -m pip install torch==2.8.0 --index-url "https://download.pytorch.org/whl/$channel"
Check-Result
& $python -m pip install -r "$PSScriptRoot\requirements.txt"
Check-Result
& $python "$PSScriptRoot\..\scripts\deps.py"
Check-Result
$convert = Join-Path $root 'converter'
New-Item -ItemType Directory -Force $convert | Out-Null
Copy-Item "$PSScriptRoot\..\deps\llama\convert_hf_to_gguf.py" $convert -Force
Copy-Item "$PSScriptRoot\..\deps\llama\gguf-py" $convert -Recurse -Force
& $python -c 'import torch, peft, transformers; print(torch.__version__, torch.cuda.is_available())'
Check-Result
