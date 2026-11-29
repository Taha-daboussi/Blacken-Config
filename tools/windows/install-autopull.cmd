@echo off
schtasks /Create /TN blacken-config-autopull /TR "wscript.exe //B \"%~dp0autopull.vbs\"" /SC MINUTE /MO 15 /F
schtasks /Run /TN blacken-config-autopull
