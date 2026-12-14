set quiet

FLAKE_ROOT := justfile_directory()
FLAKE_ROOT_FILE := ".flake-root.nix"

REPO_STATUS := `git status --porcelain | grep -v '\.flake-root\.nix' || true`
BUILD_TAG_PREFIX := "build-"
LOCK_FILE := FLAKE_ROOT + "/.git/build.lock"

default:
    just --list

build:
    flock "{{ LOCK_FILE }}" just _build switch

build-boot:
    flock "{{ LOCK_FILE }}" just _build boot
    just _ask-reboot

build-vm:
    flock "{{ LOCK_FILE }}" just _build-vm

_build ACTION: _pre_build
    echo "[+] Building system ({{ ACTION }}) from {{ FLAKE_ROOT }} via nh..."
    trap 'just _post_build $? true' EXIT; \
    nh os {{ ACTION }} {{ FLAKE_ROOT }}

_build-vm: _pre_build
    echo "[+] Building system in VM mode from {{ FLAKE_ROOT }} via nh..."
    trap 'just _post_build $? true' EXIT; \
    nixos-rebuild build-vm --flake {{ FLAKE_ROOT }}

check HOST=`hostname`: _pre_build
    echo "[+] Checking system for host {{ HOST }} from {{ FLAKE_ROOT }} via nh..."
    trap 'just _post_build $? false' EXIT; \
    nh os build {{ FLAKE_ROOT }} -H {{ HOST }}

check-all: _pre_build
    echo "[+] Building all hosts from {{ FLAKE_ROOT }}..."
    trap 'just _post_build $? false' EXIT; \
    nix build --no-link \
        {{ FLAKE_ROOT }}#checks.x86_64-linux.zoln \
        {{ FLAKE_ROOT }}#checks.x86_64-linux.odin \
        {{ FLAKE_ROOT }}#checks.x86_64-linux.lumix

update:
    echo "[+] Updating flake inputs for {{ FLAKE_ROOT }}..."
    nix flake update

fmt:
    echo "[+] Formatting the flake..."
    nixfmt -

clean:
    echo "[+] Cleaning build artifacts..."
    nh clean all

sops-edit FILE="secrets/secrets.yaml":
    tmp=$(mktemp); \
    just _get-age-key > "$tmp"; \
    SOPS_AGE_KEY_FILE="$tmp" sops {{ FILE }}; \
    rm "$tmp"

sops-encrypt FILE:
    tmp=$(mktemp); \
    just _get-age-key > "$tmp"; \
    SOPS_AGE_KEY_FILE="$tmp" sops -e -i {{ FILE }}; \
    rm "$tmp"

sops-decrypt FILE="secrets/secrets.yaml":
    tmp=$(mktemp); \
    just _get-age-key > "$tmp"; \
    SOPS_AGE_KEY_FILE="$tmp" sops -d {{ FILE }}; \
    rm "$tmp"

sops-update-keys FILE="secrets/secrets.yaml":
    tmp=$(mktemp); \
    just _get-age-key > "$tmp"; \
    SOPS_AGE_KEY_FILE="$tmp" sops updatekeys {{ FILE }}; \
    rm "$tmp"

_pre_build:
    #!/usr/bin/env bash
    printf '%s\n' '"{{ FLAKE_ROOT }}"' > "{{ FLAKE_ROOT_FILE }}"
    git add "{{ FLAKE_ROOT_FILE }}"
    echo "[+] Staged {{ FLAKE_ROOT_FILE }}"

_post_build EXIT_STATUS TAG:
    #!/usr/bin/env bash
    if [ -f "{{ FLAKE_ROOT_FILE }}" ]; then
        rm "{{ FLAKE_ROOT_FILE }}"
        git restore --staged "{{ FLAKE_ROOT_FILE }}" 2>/dev/null || true
        echo "[+] Removed {{ FLAKE_ROOT_FILE }}"
    fi

    if [ "{{ EXIT_STATUS }}" -ne 0 ]; then
        echo "[!] Command failed; skipping build tag"
        exit 0
    fi

    if [ "{{ TAG }}" != "true" ]; then
        echo "[*] Tagging disabled for this recipe"
        exit 0
    fi

    if [ -n '{{ REPO_STATUS }}' ]; then
        echo "[*] Repo was dirty before build; skipping build tag"
        exit 0
    fi

    if git tag --points-at HEAD | grep -q '^{{ BUILD_TAG_PREFIX }}'; then
        echo "[*] HEAD already has a build tag"
        exit 0
    fi

    TAG_NAME="{{ BUILD_TAG_PREFIX }}$(date +%Y-%m-%d-%H%M%S)"
    git tag "$TAG_NAME"
    echo "[+] Tagged build: $TAG_NAME"

_ask-reboot:
    echo "[*] Reboot now? (y/N)"
    read -r answer && { [ "$answer" = "y" ] || [ "$answer" = "Y" ]; } && sudo systemctl reboot || echo "[*] Reboot skipped"

_get-age-key:
    sudo ssh-to-age -private-key -i /etc/ssh/ssh_host_ed25519_key
