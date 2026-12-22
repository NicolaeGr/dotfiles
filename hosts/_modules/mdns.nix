{ lib, config, ... }:
let
  cfg = config.local.mdns;
in
{
  options.local.mdns = {
    enable = lib.mkEnableOption "avahi mDNS (.local resolution and publishing)";

    denyInterfaces = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [
        "docker0"
        "wg0"
      ];
      description = "Interfaces avahi must not announce on, so .local never resolves to a bridge or tunnel address.";
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = !config.services.resolved.enable;
        message = "local.mdns: systemd-resolved would run a second mDNS stack next to avahi on UDP 5353.";
      }
    ];

    services.avahi = {
      enable = true;
      nssmdns4 = true;
      openFirewall = true;

      settings = {
        server = {
          deny-interfaces = cfg.denyInterfaces;
        };
        publish = {
          "disable-publishing" = false;
          "disable-user-service-publishing" = false;
          "publish-addresses" = true;
        };
      };
    };
  };
}
