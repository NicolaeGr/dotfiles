#!/usr/bin/env bash
# Usage: pins/update.sh <name> [<image>=ghcr.io/<owner>/<name>@sha256:<digest> ...]
set -euo pipefail

name=${1:?usage: pins/update.sh <name> [<image>=ghcr.io/<owner>/<name>@sha256:<digest> ...]}
shift
[[ $name =~ ^[a-z0-9-]+$ ]] || {
	echo "invalid pin name" >&2; exit 1
}

file="$(dirname "$0")/$name.json"
[ -f "$file" ] || {
	echo "no pin named $name" >&2; exit 1
}

get() { jq -er "$1" "$file"; }
set_pin() {
	local new
	new=$(jq "$@" "$file")
	printf '%s\n' "$new" >"$file"
}

case "$(get .type)" in
flake)
	repo="$(get .owner)/$(get .repo)"
	rev=$(git ls-remote --exit-code "https://github.com/$repo" "refs/heads/$(get .branch)" | cut -f1)
	hash=$(nix flake prefetch --json "github:$repo/$rev" | jq -er .hash)
	nix build --no-link "github:$repo/$rev"
	set_pin --arg rev "$rev" --arg hash "$hash" '.rev = $rev | .narHash = $hash'
	;;
image)
	[ $# -gt 0 ] || {
		echo "image pins need <image>=<reference>" >&2
		exit 1
	}
	for arg in "$@"; do
		image=${arg%%=*} ref=${arg#*=}
		[[ $ref =~ ^ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$ ]] || {
			echo "invalid reference for $image" >&2
			exit 1
		}
		jq -e --arg i "$image" '.images | has($i)' "$file" >/dev/null || {
			echo "$name has no image $image" >&2
			exit 1
		}
	done
	for arg in "$@"; do
		ref=${arg#*=}
		set_pin --arg i "${arg%%=*}" --arg n "${ref%@*}" --arg d "${ref#*@}" \
			'.images[$i] = {name: $n, digest: $d}'
	done
	;;
*)
	echo "unknown pin type" >&2
	exit 1
	;;
esac
