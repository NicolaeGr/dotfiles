{ pkgs, config, ... }:
let
  stateDir = "/var/lib/btrfs-recompress";
  subvols = [
    "@"
    "@nix"
    "@log"
    "@home"
    "@games"
  ];
in
{
  systemd.services.btrfs-recompress = {
    description = "Compress existing data on the btrfs subvolumes";
    unitConfig.ConditionPathExists = "!${stateDir}/done";
    path = [
      pkgs.btrfs-progs
      pkgs.util-linux
    ];
    serviceConfig = {
      Type = "oneshot";
      StateDirectory = "btrfs-recompress";
      PrivateMounts = true;
      Nice = 19;
      CPUSchedulingPolicy = "idle";
      IOSchedulingClass = "idle";
    };
    # /nix/store is mounted read-only, so work on the top level of the filesystem instead.
    script = ''
      top=$(mktemp -d)
      mount -o subvolid=5 ${config.fileSystems."/".device} "$top"
      for sv in ${toString subvols}; do
        [ -e "${stateDir}/$sv" ] && continue
        echo "compressing $sv"
        btrfs filesystem defragment -r -czstd "$top/$sv" || echo "some files in $sv were skipped"
        touch "${stateDir}/$sv"
      done
      touch ${stateDir}/done
    '';
  };

  systemd.timers.btrfs-recompress = {
    wantedBy = [ "timers.target" ];
    timerConfig.OnBootSec = "5min";
  };

  # Rewriting data a snapshot still references would store it twice.
  systemd.services.snapper-timeline.unitConfig.ConditionPathExists = "${stateDir}/done";
}
