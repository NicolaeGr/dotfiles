{
  lib,
  pkgs,
  config,
  configVars,
  ...
}:
{
  options.local.flakeFetch.enable = lib.mkEnableOption "periodic fetch of origin/main for the flake checkout";

  config = lib.mkIf (config.local.flakeFetch.enable && configVars.flakeRoot != null) {
    systemd.services.flake-fetch = {
      description = "Fetch origin/main for the flake checkout";
      serviceConfig = {
        Type = "oneshot";
        User = "nicolae";
        ExecStart = "${lib.getExe pkgs.git} -C ${configVars.flakeRoot} fetch --quiet --no-tags https://github.com/NicolaeGr/dotfiles.git +refs/heads/main:refs/remotes/origin/main";
        # git exits with 128 when offline.
        SuccessExitStatus = 128;
        TimeoutStartSec = "1min";
      };
    };

    systemd.timers.flake-fetch = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnBootSec = "1min";
        OnUnitInactiveSec = "15min";
      };
    };
  };
}
