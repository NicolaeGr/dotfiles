{
  lib,
  pkgs,
  config,
  ...
}:
let
  fx-autoconfig = pkgs.fetchFromGitHub {
    owner = "MrOtherGuy";
    repo = "fx-autoconfig";
    rev = "master";
    hash = "sha256-bpOt/fD8zZiKbb2sRQHl7eobuGklY9c2QI/jmYi9WE4=";
  };

  floating-urlbar = pkgs.fetchFromGitHub {
    owner = "constantinemagnus";
    repo = "firefox-floating-urlbar";
    rev = "main";
    hash = "sha256-gDNPHQHe5wXyqAHQJwhy5XMUaGm3xX5/N0bCaRqJF0s=";
  };

  librewolf' =
    (pkgs.librewolf.override (old: {
      extraPrefsFiles = (old.extraPrefsFiles or [ ]) ++ [
        "${fx-autoconfig}/program/config.js"
      ];

      extraPrefs = (old.extraPrefs or "") + ''
        lockPref("browser.profiles.enabled", false);
      '';

      extraPolicies = (old.extraPolicies or { }) // {
        BlockAboutProfiles = true;
      };
    })).overrideAttrs
      (old: {
        buildCommand = (old.buildCommand or "") + ''
          lib="$out/lib/librewolf"

          # LibreWolf's cfg re-enables the autoconfig sandbox; remove that line
          sed -i '/general\.config\.sandbox_enabled/d' "$lib/mozilla.cfg"
          if grep -q 'general.config.sandbox_enabled' "$lib/mozilla.cfg"; then
            echo "sandbox_enabled still present in mozilla.cfg" >&2
            exit 1
          fi

          # default pref that lets fx-autoconfig's config.js run unsandboxed
          printf '%s\n' 'pref("general.config.sandbox_enabled", false);' \
            > "$lib/defaults/pref/fx-autoconfig-sandbox.js"
        '';
      });

  chromeDir = pkgs.runCommand "librewolf-chrome" { } ''
    mkdir -p $out
    cp -r --no-preserve=mode ${fx-autoconfig}/profile/chrome/. $out/
    mkdir -p $out/JS $out/CSS
    cp ${floating-urlbar}/JS/replace-new-tab.uc.js $out/JS/
    cp ${floating-urlbar}/CSS/firefox-floating-urlbar.uc.css $out/CSS/
    cp ${./librewolf/workspaces.uc.js} $out/JS/workspaces.uc.js
    cp ${./librewolf/floating-urlbar-extras.uc.js} $out/JS/floating-urlbar-extras.uc.js
    cp ${./librewolf/workspaces.uc.css} $out/CSS/workspaces.uc.css
    cp ${./librewolf/zen.uc.css} $out/CSS/zen.uc.css
  '';

  profileRoot = ".config/librewolf/librewolf";
  profile = "default";
in
lib.mkIf config.local.gui.enable {
  packages = [ librewolf' ];

  files = {
    "${profileRoot}/profiles.ini".text = ''
      [General]
      StartWithLastProfile=1
      Version=2

      [Profile0]
      Name=${profile}
      IsRelative=1
      Path=${profile}
      Default=1
    '';

    "${profileRoot}/${profile}/chrome".source = chromeDir;

    "${profileRoot}/${profile}/user.js".text = ''
      user_pref("sidebar.revamp", true);
      user_pref("sidebar.verticalTabs", true);
      user_pref("privacy.userContext.enabled", true);
      user_pref("privacy.userContext.ui.enabled", true);

      // Closing a workspace's last tab opens a new tab there instead of closing
      // the window with the other workspaces' tabs in it.
      user_pref("browser.tabs.closeWindowWithLastTab", false);
    '';
  };
}
