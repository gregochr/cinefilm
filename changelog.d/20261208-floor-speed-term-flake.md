### Fixed — The floor-speed kit's signal test no longer fails on a second rm -rf

A signal sent to the run script while bash is forking one of the loop's subshells can run the handler in that child as well as
in the shell, so the folder is removed twice (shown on bash 3.2: 4 of 300 single TERMs to a forking loop). The stop is
idempotent, so the script is unchanged; the test now accepts a repeated rm -rf and still requires the kill, the folder gone,
exit 1 and no later run. Only a comment was added to the script.
