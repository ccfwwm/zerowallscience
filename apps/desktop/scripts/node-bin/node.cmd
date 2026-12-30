@echo off
set "ELECTRON_RUN_AS_NODE="
"%DSH_DESKTOP_NODE_EXECUTABLE%" --expose-internals %*
