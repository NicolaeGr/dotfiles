{
  lib,
  pkgs,
  config,
  configLib,
  ...
}:
{
  imports = (configLib.scanPaths ./.);

  options.local.dev.enable = lib.mkEnableOption "the development environment";

  config = lib.mkIf config.local.dev.enable (
    lib.mkMerge [
      {
        rum.programs.direnv = {
          enable = true;
          integrations.zsh.enable = true;
          integrations.nix-direnv.enable = true;
        };

        rum.programs.helix = {
          enable = true;
        };

        environment.sessionVariables.EDITOR = lib.mkForce "hx";
        environment.sessionVariables.VISUAL = lib.mkForce "hx";

        packages = with pkgs; [
          # Terminals
          tmux

          # Tools
          uget
          glow
          tldr
          tokei
          ngrok
          gnumake
          prettier

          # Languages
          gcc
          rustup
          python3
          go

          # Networking
          nmap
        ];
      }
      {
        packages = with pkgs; [
          nodejs
          pnpm
        ];

        environment.sessionVariables = {
          GRADLE_USER_HOME = "$HOME/.cache/gradle";
          RUSTUP_HOME = "$HOME/.cache/rustup";
        };

        files = {
          ".config/pnpm/config.yaml".text = ''
            storeDir: ${config.directory}/.cache/pnpm/store
          '';

          ".config/environment.d/10-pnpm.conf".text = ''
            PNPM_HOME=''${HOME}/.local/share/pnpm
            NPM_CONFIG_USERCONFIG=''${HOME}/.config/npm/npmrc
            NPM_CONFIG_CACHE=''${HOME}/.cache/npm
            NPM_CONFIG_DEVDIR=''${HOME}/.cache/node-gyp
            COREPACK_HOME=''${HOME}/.cache/corepack
            NODE_REPL_HISTORY=''${HOME}/.local/state/node_repl_history

            # Prepend PNPM_HOME to PATH
            PATH=''${PNPM_HOME}:''${PATH}
          '';

          ".config/npm/npmrc" = {
            text = ''
              prefix=''${HOME}/.local/share/pnpm
              cache=''${HOME}/.cache/npm
            '';
          };

          ".cargo/config.toml".text = ''
            [build]
            build-dir = "${config.directory}/.cache/cargo/build/{workspace-path-hash}"
          '';
        };
      }
      (lib.mkIf config.local.gui.enable {
        packages = with pkgs; [
          stable.bruno
          vscode

          zed-editor
          gram
        ];
      })
    ]
  );
}
