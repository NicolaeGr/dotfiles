{
  config,
  lib,
  pkgs,
  hostName,
  ...
}:
let
  cfg = config.services.autoupdate;
  wh = cfg.webhook;
  userHome = config.users.users.${cfg.user}.home;

  script = pkgs.writeShellApplication {
    name = "autoupdate";
    runtimeInputs = with pkgs; [
      git
      openssh
      util-linux
      coreutils
      config.nix.package
      nixos-rebuild
    ];
    text = ''
      repo=${lib.escapeShellArg cfg.repoPath}
      state="$STATE_DIRECTORY"
      flake_root="$repo/.flake-root.nix"

      as_user() {
        runuser -u ${cfg.user} -- env HOME=${userHome} "$@"
      }
      git_() {
        as_user env \
          GIT_SSH_COMMAND="ssh -i ${cfg.deployKeyFile} -o IdentitiesOnly=yes -o BatchMode=yes" \
          git -C "$repo" "$@"
      }

      if [ "$(git_ rev-parse --abbrev-ref HEAD)" != "${cfg.branch}" ]; then
        echo "not on ${cfg.branch}; skipping"
        exit 0
      fi

      if [ -n "$(git_ status --porcelain --untracked-files=no)" ]; then
        echo "working tree dirty; skipping"
        exit 0
      fi

      git_ fetch origin
      local_rev=$(git_ rev-parse HEAD)
      remote_rev=$(git_ rev-parse "origin/${cfg.branch}")

      if [ "$local_rev" != "$remote_rev" ]; then
        if ! git_ merge-base --is-ancestor "$local_rev" "$remote_rev"; then
          echo "local has unpushed or diverged commits; skipping"
          exit 0
        fi
        git_ merge --ff-only "origin/${cfg.branch}"
      fi

      head=$(git_ rev-parse HEAD)
      deployed=""
      if [ -f "$state/deployed" ]; then deployed=$(cat "$state/deployed"); fi
      failed=""
      if [ -f "$state/failed" ]; then failed=$(cat "$state/failed"); fi

      if [ "$head" = "$deployed" ]; then
        echo "up to date at $head"
        exit 0
      fi
      if [ "$head" = "$failed" ]; then
        echo "$head already failed to build; waiting for a new commit"
        exit 0
      fi

      printf '"%s"\n' "$repo" | as_user tee "$flake_root" > /dev/null
      trap 'as_user rm -f "$flake_root"' EXIT

      echo "building $head"
      if nixos-rebuild ${cfg.action} --flake "path:$repo#${hostName}"; then
        echo "$head" > "$state/deployed"
        rm -f "$state/failed"
        echo "done: $head"
      else
        echo "$head" > "$state/failed"
        echo "build failed for $head" >&2
        exit 1
      fi
    '';
  };

  hooksFile = pkgs.writeText "autoupdate-hooks.json" ''
    [
      {
        "id": "system",
        "execute-command": "${pkgs.systemd}/bin/systemctl",
        "pass-arguments-to-command": [
          { "source": "string", "name": "start" },
          { "source": "string", "name": "--no-block" },
          { "source": "string", "name": "autoupdate.service" }
        ],
        "trigger-rule": {
          "and": [
            {
              "match": {
                "type": "payload-hmac-sha256",
                "secret": "{{ getenv "HOOK_SECRET" | js }}",
                "parameter": { "source": "header", "name": "X-Hub-Signature-256" }
              }
            },
            {
              "match": {
                "type": "value",
                "value": "refs/heads/${cfg.branch}",
                "parameter": { "source": "payload", "name": "ref" }
              }
            }
          ]
        }
      }
    ]
  '';
in
{
  options.services.autoupdate = {
    enable = lib.mkEnableOption "fast-forward this host's flake repo and rebuild";

    repoPath = lib.mkOption {
      type = lib.types.str;
      description = "Checkout of the flake repo on this host.";
    };
    user = lib.mkOption {
      type = lib.types.str;
      description = "Owner of the checkout. Git runs as this user, the rebuild runs as root.";
    };
    deployKeyFile = lib.mkOption {
      type = lib.types.str;
      description = "Read-only deploy key, readable by `user`.";
    };
    branch = lib.mkOption {
      type = lib.types.str;
      default = "main";
    };
    action = lib.mkOption {
      type = lib.types.enum [
        "switch"
        "boot"
        "test"
      ];
      default = "switch";
    };
    interval = lib.mkOption {
      type = lib.types.str;
      default = "5min";
      description = "Poll interval, counted from the end of the previous run.";
    };

    webhook = {
      enable = lib.mkEnableOption "GitHub push webhook that triggers a run immediately";
      domain = lib.mkOption {
        type = lib.types.str;
        description = "Must be covered by the wildcard cert of local.platform.acmeHost.";
      };
      secretFile = lib.mkOption {
        type = lib.types.str;
        description = "Environment file containing HOOK_SECRET=<secret>.";
      };
      port = lib.mkOption {
        type = lib.types.port;
        default = 9000;
      };
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      {
        programs.ssh.knownHosts."github.com".publicKey =
          "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";

        systemd.services.autoupdate = {
          description = "Fast-forward the flake repo and rebuild";
          after = [ "network-online.target" ];
          wants = [ "network-online.target" ];
          # A switch must not restart the run that is performing it.
          restartIfChanged = false;
          stopIfChanged = false;
          serviceConfig = {
            Type = "oneshot";
            ExecStart = lib.getExe script;
            StateDirectory = "autoupdate";
          };
        };

        systemd.timers.autoupdate = {
          wantedBy = [ "timers.target" ];
          timerConfig = {
            OnBootSec = "2min";
            OnUnitInactiveSec = cfg.interval;
          };
        };
      }

      (lib.mkIf wh.enable {
        users.users.webhook = {
          isSystemUser = true;
          group = "webhook";
        };
        users.groups.webhook = { };

        systemd.services.webhook = {
          description = "GitHub webhook receiver";
          wantedBy = [ "multi-user.target" ];
          serviceConfig = {
            User = "webhook";
            EnvironmentFile = wh.secretFile;
            ExecStart = lib.concatStringsSep " " [
              "${pkgs.webhook}/bin/webhook"
              "-hooks ${hooksFile}"
              "-template"
              "-verbose"
              "-ip 127.0.0.1"
              "-port ${toString wh.port}"
            ];
            Restart = "on-failure";
            NoNewPrivileges = true;
            ProtectSystem = "strict";
            ProtectHome = true;
            PrivateTmp = true;
          };
        };

        security.polkit.enable = true;
        security.polkit.extraConfig = ''
          polkit.addRule(function(action, subject) {
            if (action.id == "org.freedesktop.systemd1.manage-units" &&
                subject.user == "webhook" &&
                action.lookup("unit") == "autoupdate.service") {
              return polkit.Result.YES;
            }
          });
        '';

        local.platform.services.autoupdate = {
          host = hostName;
          ports.http = wh.port;
          ingress.http.${wh.domain} = {
            port = "http";
            access = "public";
          };
        };
      })
    ]
  );
}
