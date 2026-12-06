# Сборка CV-ядра cvcore (Windows, MSVC).
# Использование:  powershell -ExecutionPolicy Bypass -File cvcore\build.ps1
$ErrorActionPreference = "Stop"

$dir = $PSScriptRoot
$opencv = $env:OpenCV_DIR
if (-not $opencv) { $opencv = "C:/opencv/build" }

Write-Host "OpenCV_DIR = $opencv"

cmake -S "$dir" -B "$dir\build" -G "Visual Studio 17 2022" -A x64 -DOpenCV_DIR="$opencv"
if ($LASTEXITCODE -ne 0) { throw "CMake configure failed" }

cmake --build "$dir\build" --config Release
if ($LASTEXITCODE -ne 0) { throw "Build failed" }

Write-Host "Done: $dir\bin\cvcore.exe"
