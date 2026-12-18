{ lib, config, ... }:
{
  options.local.kdeconnect.enable = lib.mkEnableOption "KDE Connect";

  config = lib.mkIf config.local.kdeconnect.enable {
    local.mdns.enable = true;

    programs.kdeconnect.enable = true;
  };
}
