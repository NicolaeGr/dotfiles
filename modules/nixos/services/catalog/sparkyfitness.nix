{
  inputs,
  lib,
  pkgs,
  ...
}:
let
  domain = "fit.electrolit.biz";
  frontend = inputs.sparkyfitness.packages.${pkgs.stdenv.hostPlatform.system}.sparkyfitness-frontend;
in
{
  local.platform.services.sparkyfitness = {
    host = "lumix";
    address = "10.200.0.27";
    ports.api = 3010;

    ingress.http.${domain} = {
      port = "api";
      access = "private";
      extraConfig = ''
        client_max_body_size 10m;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
      '';

      paths = {
        "^~ /api/" = { };
        "^~ /uploads/" = { };
        "/health-data".extraConfig = "rewrite ^/health-data(.*)$ /api/health-data$1 break;";
        "^~ /mcp".extraConfig = ''
          proxy_http_version 1.1;
          proxy_set_header Connection "";
          proxy_buffering off;
        '';
      };

      vhost = {
        root = frontend;
        locations."/" = lib.mkForce {
          tryFiles = "$uri $uri/ /index.html";
          extraConfig = ''
            expires -1;
            add_header Cache-Control "no-cache, no-store, must-revalidate";
          '';
        };
        locations."/assets/".extraConfig = ''
          expires 1y;
          add_header Cache-Control "public, no-transform, immutable";
          try_files $uri =404;
        '';
      };
    };

    container = {
      mounts."/var/lib/sparkyfitness" = {
        hostPath = "/storage/appdata/sparkyfitness";
        isReadOnly = false;
      };

      module =
        { svc, endpoints, ... }:
        {
          imports = [ inputs.sparkyfitness.nixosModules.sparkyfitness ];

          services.sparkyfitness = {
            enable = true;
            frontendUrl = "https://${domain}";
            environmentFile = "/var/lib/sparkyfitness/sparkyfitness.env";
            port = svc.ports.api;

            user = "deploy";
            group = "users";

            database = {
              createLocally = false;
              host = endpoints.pg.host;
              port = endpoints.pg.port;
              name = "sparkyfitness";
              user = "sparkyfitness";
              appUser = "sparkyfitness_app";
            };

            nginx.enable = false;

            extraEnvironment.TZ = "Europe/Chisinau";
          };

          networking.firewall.allowedTCPPorts = [ svc.ports.api ];
        };
    };
  };
}
