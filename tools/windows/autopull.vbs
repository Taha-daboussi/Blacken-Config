Set sh = CreateObject("WScript.Shell")
bash = """" & sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Git\bin\bash.exe"""
cmd = "mkdir -p ~/.local/state/dispatch && ~/Blacken-Config/tools/autopull.sh >> ~/.local/state/dispatch/autopull.log 2>&1"
sh.Run bash & " -l -c """ & cmd & """", 0, True
