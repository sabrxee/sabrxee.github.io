#!/bin/bash
# usage: run.sh <folder with .craft files> [fuzz sessions]
cd "$(dirname "$0")"; dotnet build . -c Release -v q 2>&1 | grep -E " error " | sort -u; dotnet bin/Release/net10.0/Tests.dll "$1" "${2:-300}"
