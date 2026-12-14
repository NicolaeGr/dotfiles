{
  lib,
  config,
  ...
}:
{
  config = lib.mkIf config.local.gui.enable {
    zramSwap.enable = true;

    systemd.oomd.enableUserSlices = true;
  };
}
