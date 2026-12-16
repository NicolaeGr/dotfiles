{
  lib,
  pkgs,
  config,
  configLib,
  platformOwns,
  ...
}:
let
  domain = "money.electrolit.biz";
  db = "money";

  images = (configLib.pin "money").images;

  platform = config.local.platform;
  ports = platform.services.money.ports;
  pgHost = platform.services.postgresql.address;
  pgPort = toString platform.services.postgresql.ports.postgres;

  envFile = platform.services.money.env.path;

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
    proxy_buffering off;
  '';
in
{
  config = lib.mkMerge [
    {
      local.platform.services.money = {
        host = "lumix";
        # Off until the first CI run fills in the digests.
        enable = lib.all (i: i.digest != null) (lib.attrValues images);
        ports = {
          http = 8110;
          api = 8111;
        };

        env = {
          owner = "nicolae";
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
            "money-backup"
            "docker-money-server"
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

    (lib.mkIf (platformOwns "money") {
      sops.secrets."ghcr/token" = { };

      virtualisation.oci-containers.containers = {
        money-client = mkContainer images.client // {
          ports = [ "127.0.0.1:${toString ports.http}:3000" ];
        };

        money-server = mkContainer images.server // {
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

      # The server alters its schema on startup, so dump the database first.
      systemd.services.money-backup = {
        description = "Dump the money database before the server starts";
        onFailure = [ "notify-telegram@%n.service" ];
        # The server's own limit ends a crash loop.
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
          dir=/storage/backups/money
          mkdir -p "$dir"
          out="$dir/$(date +%Y%m%d-%H%M%S).dump"
          PGPASSWORD="$DB_PASSWORD" pg_dump -Fc -h ${pgHost} -p ${pgPort} -U ${db} -d ${db} -f "$out.tmp"
          mv "$out.tmp" "$out"
          ls -1t "$dir"/*.dump | tail -n +4 | xargs -r rm --
        '';
      };

      systemd.services.docker-money-server = crashAlert // {
        after = [ "money-backup.service" ];
        requires = [ "money-backup.service" ];
      };
      systemd.services.docker-money-client = crashAlert;
    })
  ];
}
