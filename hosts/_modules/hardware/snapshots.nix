{
  lib,
  config,
  ...
}:
let
  cfg = config.local.hw.homeSnapshots;
in
{
  options.local.hw.homeSnapshots = {
    enable = lib.mkEnableOption "hourly snapper snapshots of a btrfs /home";

    users = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = lib.attrNames (lib.filterAttrs (_: u: u.enable) config.local.users);
      description = "Users allowed to list and restore from the snapshots without root.";
    };
  };

  config = lib.mkIf cfg.enable {
    systemd.tmpfiles.rules = [ "v /home/.snapshots 0750 root root -" ];

    services.snapper.configs.home = {
      SUBVOLUME = "/home";
      ALLOW_USERS = cfg.users;
      SYNC_ACL = true;

      TIMELINE_CREATE = true;
      TIMELINE_CLEANUP = true;
      TIMELINE_LIMIT_HOURLY = 24;
      TIMELINE_LIMIT_DAILY = 7;
      TIMELINE_LIMIT_WEEKLY = 0;
      TIMELINE_LIMIT_MONTHLY = 0;
      TIMELINE_LIMIT_YEARLY = 0;
    };
  };
}
