{
  lib,
  pkgs,
  inputs,
  config,
  configLib,
  ...
}:
{
  imports = (configLib.scanPaths ./.);

  options.local.gui.enable = lib.mkEnableOption "Enable GUI";

  config = lib.mkIf config.local.gui.enable {
    packages = with pkgs; [
      firefox
      inputs.zen-browser.packages.${pkgs.stdenv.hostPlatform.system}.default

      gnome-calendar
      gnome-contacts
      gnome-calculator

      loupe
      cheese
      baobab
      nautilus

      vlc
      mpv
      libreoffice
      inputs.sonora.packages.${pkgs.stdenv.hostPlatform.system}.default

      gimp

      halloy
      discord
      fluffychat
      signal-desktop
      telegram-desktop

      obsidian
      obs-studio
      jellyfin-desktop

      kitty
    ];

    environment.sessionVariables = {
      TERMINAL = "kitty";
    };
  };
}
