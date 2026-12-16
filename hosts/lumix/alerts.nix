{
  lib,
  pkgs,
  config,
  ...
}:
let
  notify = pkgs.writeShellApplication {
    name = "notify-telegram";
    runtimeInputs = [
      pkgs.curl
      pkgs.gnugrep
      config.systemd.package
    ];
    text = ''
      unit=$1
      text="❌ ${config.networking.hostName}: $unit failed"

      # App logs can contain user data, so only autoupdate sends its log.
      if [ "$unit" = autoupdate.service ]; then
        log=$(journalctl -u "$unit" -I -o cat --no-pager)
        commit=$(grep -E '^building [0-9a-f]{7,} ' <<<"$log" | tail -n 1 || true)
        text+=$'\n'"''${commit#building }"$'\n\n'"$(tail -n 15 <<<"$log" | cut -c1-200)"
      fi

      curl --config - --silent --show-error --fail --output /dev/null \
        --retry 10 --retry-all-errors --max-time 20 \
        --data-urlencode "chat_id=$(<"$CREDENTIALS_DIRECTORY/group")" \
        --data-urlencode "text=$text" \
        <<<"url = https://api.telegram.org/bot$(<"$CREDENTIALS_DIRECTORY/key")/sendMessage"
    '';
  };
in
{
  sops.secrets."telegram/key" = { };
  sops.secrets."telegram/group" = { };

  systemd.services."notify-telegram@" = {
    description = "Report the failure of %i to Telegram";
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${lib.getExe notify} %i";
      DynamicUser = true;
      SupplementaryGroups = [ "systemd-journal" ];
      LoadCredential = [
        "key:${config.sops.secrets."telegram/key".path}"
        "group:${config.sops.secrets."telegram/group".path}"
      ];
    };
  };

  systemd.services.autoupdate.onFailure = [ "notify-telegram@%n.service" ];
}
