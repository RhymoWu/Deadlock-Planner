#requires -Version 5.1
param([switch]$StartClient)
$ErrorActionPreference='Stop'
# The legacy capture entry point now only displays the API collector status.
& node.exe (Join-Path $PSScriptRoot 'status.mjs')
exit $LASTEXITCODE
