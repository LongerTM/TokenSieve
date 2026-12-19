$pluginDir = Join-Path $env:USERPROFILE ".config\opencode\plugins"
New-Item -ItemType Directory -Path $pluginDir -Force | Out-Null
$target = Join-Path $pluginDir "local-saver.js"
$url = "https://raw.githubusercontent.com/LongerTM/TokenSieve/main/local-saver.js"
Invoke-WebRequest -Uri $url -OutFile $target -UseBasicParsing
Write-Output "Installed to $target"
Write-Output "Restart OpenCode to load TokenSieve."
