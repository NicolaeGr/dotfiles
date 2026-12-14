{
  lib,
  config,
  platformOwns,
  ...
}:
let
  baseDir = "/storage/jellyfin";
in
{
  config = lib.mkMerge [
    {
      local.platform.services.qbit = {
        host = "lumix";
        ports.http = 8020;

        ingress.http."bit.electrolit.biz" = {
          port = "http";
        };
      };
    }

    (lib.mkIf (platformOwns "qbit") {
      sops.secrets."qbittorrent/password_pbkdf2" = { };
      sops.templates."qBittorrent.conf" = {
        owner = "deploy";
        restartUnits = [ "qbittorrent.service" ];
        content = ''
          [LegalNotice]
          Accepted=true

          [Preferences]
          General\Locale=en
          WebUI\CSRFProtection=false
          WebUI\HostHeaderValidation=true
          WebUI\Password_PBKDF2=${config.sops.placeholder."qbittorrent/password_pbkdf2"}
          WebUI\Username=user
        '';
      };

      services.qbittorrent = {
        enable = true;

        user = "deploy";
        group = "users";

        profileDir = "${baseDir}/qbittorrent";
        webuiPort = 8020;
        openFirewall = true;
        configFile = config.sops.templates."qBittorrent.conf".path;
      };
    })
  ];
}
