{
  lib,
  pkgs,
  config,
  configLib,
  platformOwns,
  ...
}:
let
  domain = "expense.electrolit.biz";
  db = "expsense";

  images = (configLib.pin "expense").images;

  platform = config.local.platform;
  ports = platform.services.expense.ports;
  pgHost = platform.services.postgresql.address;
  pgPort = toString platform.services.postgresql.ports.postgres;

  envFile = platform.services.expense.env.path;

  mkContainer = image: {
    image = "${image.name}@${image.digest}";
    login = {
      registry = "ghcr.io";
      username = "NicolaeGr";
      passwordFile = config.sops.secrets."ghcr/token".path;
    };
  };

  # Without the wider window a crash loop restarts forever and never fails.
  crashAlert = {
    onFailure = [ "notify-telegram@%n.service" ];
    startLimitIntervalSec = 600;
    startLimitBurst = 5;
    # Only alert when the restarts run out, not on each one.
    serviceConfig.RestartMode = "direct";
  };

  proxyExtraConfig = ''
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_buffering off;
  '';
in
{
  config = lib.mkMerge [
    {
      local.platform.services.expense = {
        host = "lumix";

        enable = lib.all (i: i.digest != null) (lib.attrValues images);
        ports = {
          http = 8110;
          api = 8111;
        };

        env = {
          owner = "adrian";
          required = [
            "DB_PASSWORD"
            "JWT_ACCESS_SECRET"
            "JWT_REFRESH_SECRET"
          ];
          optional = [
            "TELEGRAM_BOT_TOKEN"
            "TELEGRAM_CHAT_ID"
            "TELEGRAM_WEBHOOK_SECRET"
            "TELEGRAM_USER_BOT_TOKEN"
            "TELEGRAM_USER_WEBHOOK_SECRET"
            "GEMINI_API_KEY"
          ];
          units = [
            "expense-backup"
            "docker-expense-server"
          ];
        };

        ingress.http.${domain} = {
          port = "http";
          access = "public";
          extraConfig = ''
            client_max_body_size 20M;

            add_header X-Content-Type-Options "nosniff" always;
            add_header X-Frame-Options "SAMEORIGIN" always;
            add_header Referrer-Policy "strict-origin-when-cross-origin" always;
          '';
          inherit proxyExtraConfig;
          paths."/api" = {
            port = "api";
            extraConfig = proxyExtraConfig;
          };
        };
      };
    }

    (lib.mkIf (platformOwns "expense") {
      sops.secrets."ghcr/token" = { };

      virtualisation.oci-containers.containers = {
        expense-client = mkContainer images.client // {
          ports = [ "127.0.0.1:${toString ports.http}:3000" ];
        };

        expense-server = mkContainer images.server // {
          ports = [ "127.0.0.1:${toString ports.api}:3030" ];
          environmentFiles = [ envFile ];
          environment = {
            NODE_ENV = "production";
            PORT = "3030";
            TZ = "Europe/Chisinau";
            CLIENT_URL = "https://${domain}/";
            DB_HOST = pgHost;
            DB_PORT = pgPort;
            DB_USER = db;
            DB_NAME = db;
          };
        };
      };

      systemd.services.expense-backup = {
        description = "Dump the expense database before the server starts";
        onFailure = [ "notify-telegram@%n.service" ];
        startLimitIntervalSec = 0;
        after = [ "container@postgresql.service" ];
        wants = [ "container@postgresql.service" ];
        path = [ pkgs.postgresql_17 ];
        serviceConfig = {
          Type = "oneshot";
          EnvironmentFile = envFile;
          UMask = "0077";
        };
        script = ''
          dir=/storage/backups/expense
          mkdir -p "$dir"
          out="$dir/$(date +%Y%m%d-%H%M%S).dump"
          PGPASSWORD="$DB_PASSWORD" pg_dump -Fc -h ${pgHost} -p ${pgPort} -U ${db} -d ${db} -f "$out.tmp"
          mv "$out.tmp" "$out"
          ls -1t "$dir"/*.dump | tail -n +4 | xargs -r rm --
        '';
      };

      systemd.services.docker-expense-server = crashAlert // {
        after = [ "expense-backup.service" ];
        requires = [ "expense-backup.service" ];
      };
      systemd.services.docker-expense-client = crashAlert;
    })
  ];
}
