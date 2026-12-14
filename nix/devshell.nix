{ ... }:
{
  perSystem =
    { config, pkgs, ... }:
    {
      devShells.default = pkgs.mkShellNoCC {
        NIX_CONFIG = "extra-experimental-features = nix-command flakes pipe-operators";

        packages = config.checks.pre-commit-check.enabledPackages ++ [
          pkgs.nix
          pkgs.git
          pkgs.just
          pkgs.nixfmt
          pkgs.nil

          pkgs.age
          pkgs.ssh-to-age
          pkgs.sops
        ];

        shellHook = ''
          hooklog=$(mktemp)
          {
          ${config.checks.pre-commit-check.shellHook}
          } >"$hooklog" 2>&1
          grep -iE 'warning|error' "$hooklog" >&2 || true
          rm -f "$hooklog"

          git config --local push.followTags true
        '';
      };
    };
}
