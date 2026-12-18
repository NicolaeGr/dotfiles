{
  lib,
  config,
  ...
}:
let
  mkTarget = import ../../mkTarget.nix { inherit lib; };
  cfg = config.local.theming;
in
mkTarget {
  name = "hyprtoolkit";
  inherit config;

  condition = config.local.gui.hypr.enable;

  templates = {
    "hyprtoolkit.conf" = ./hyprtoolkit.conf.tpl;
  };

  switcherScript = ''
    dest="$HOME/.config/hypr/hyprtoolkit.conf"
    mkdir -p "$(dirname "$dest")"

    tmp="$dest.tmp.$$"
    {
      cat "$HT_THEME_DIR/hyprtoolkit.conf"
      printf 'font_family = %s\n' ${lib.escapeShellArg cfg.fonts.sansSerif}
      printf 'font_family_monospace = %s\n' ${lib.escapeShellArg cfg.fonts.monospace}
      printf 'font_size = %s\n' ${toString cfg.fonts.sansSize}
      printf 'icon_theme = %s\n' ${lib.escapeShellArg cfg.iconTheme.name}
    } >"$tmp"
    mv -f "$tmp" "$dest"
  '';
}
