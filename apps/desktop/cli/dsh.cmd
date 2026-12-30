@echo off
setlocal DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE="
set "DSH_RESOURCES=%~dp0..\..\.."
"%DSH_RESOURCES%\runtime\primary-runtime\dependencies\node\bin\node.exe" --expose-internals "%DSH_RESOURCES%\app.asar.unpacked\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js" %*
exit /b %errorlevel%
