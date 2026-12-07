{ config, flakeRoot, ... }:
{
  sops.secrets = {
    "autoupdate/deploy-key" = {
      key = "autoupdate/deploy-key";
      owner = "nicolae";
      mode = "0400";
    };
    "autoupdate/webhook-env" = { };
  };

  services.autoupdate = {
    enable = true;
    user = "nicolae";
    repoPath = builtins.toString flakeRoot;
    deployKeyFile = config.sops.secrets."autoupdate/deploy-key".path;

    interval = "30min";
    webhook = {
      enable = true;
      domain = "hooks.electrolit.biz";
      secretFile = config.sops.secrets."autoupdate/webhook-env".path;
    };
  };
}
