{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.local.hw.aic8800;

  driver = config.boot.kernelPackages.callPackage ../../../nix/pkgs/aic8800 { };

  reload = pkgs.writeShellScript "aic8800-reload" ''
    # The driver can't open its firmware when probed from a kworker (hotplug), only from modprobe.
    has_iface() {
      for d in /sys/class/net/*/device; do
        [ "$(cat "$d/../idVendor" 2>/dev/null)" = a69c ] && return 0
      done
      return 1
    }

    if [ "''${1:-}" != --force ]; then
      sleep 5
      if has_iface; then
        echo "AIC8800 interface already present, nothing to do"
        exit 0
      fi
    fi

    echo "Reloading the AIC8800 driver"
    ${pkgs.kmod}/bin/modprobe -r aic8800_fdrv aic_load_fw 2>/dev/null || true
    ${pkgs.kmod}/bin/modprobe aic_load_fw
    ${pkgs.kmod}/bin/modprobe aic8800_fdrv
  '';

  wifiReset = pkgs.writeShellScriptBin "wifi-reset" ''
    exec ${pkgs.systemd}/bin/systemctl start aic8800-force-reload.service
  '';
in
{
  options.local.hw.aic8800.enable = lib.mkEnableOption ''
    AIC8800D80 USB WiFi + Bluetooth support via the aic_load_fw and
    aic8800_fdrv modules. Bluetooth uses the in-kernel btusb driver.
  '';

  config = lib.mkIf cfg.enable {
    environment.systemPackages = [ wifiReset ];

    boot.extraModulePackages = [ driver ];
    hardware.firmware = [ driver ];

    boot.kernelModules = [
      "aic_load_fw"
      "aic8800_fdrv"
    ];

    # filp_open() cannot read the zstd-compressed firmware under
    # /run/current-system/firmware, so point at the package's raw tree.
    # aic8800_fdrv reads the same value through get_fw_path().
    boot.extraModprobeConfig = ''
      options aic_load_fw aic_fw_path=${driver}/lib/firmware
    '';

    # The dongle starts as a read-only mass-storage device and exposes its
    # radio interfaces only after that disk is ejected.
    services.udev.extraRules = ''
      ACTION=="add", SUBSYSTEM=="block", ENV{DEVTYPE}=="disk", KERNEL=="sd*", ATTRS{idVendor}=="a69c", ATTRS{idProduct}=="5721", RUN+="${pkgs.util-linux}/bin/eject /dev/%k"

      ACTION=="add", SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="a69c", ATTR{idProduct}=="8d80", TAG+="systemd", ENV{SYSTEMD_WANTS}+="aic8800-reload.service"
    '';

    systemd.services.aic8800-reload = {
      description = "Make sure the AIC8800 driver bound the WLAN device";
      serviceConfig = {
        Type = "oneshot";
        ExecStart = reload;
        TimeoutStartSec = 60;
      };
    };

    systemd.services.aic8800-force-reload = {
      description = "Reload the AIC8800 driver";
      serviceConfig = {
        Type = "oneshot";
        ExecStart = "${reload} --force";
        TimeoutStartSec = 60;
      };
    };

    security.polkit.extraConfig = ''
      polkit.addRule(function(action, subject) {
        if (action.id == "org.freedesktop.systemd1.manage-units" &&
            action.lookup("unit") == "aic8800-force-reload.service" &&
            action.lookup("verb") == "start" &&
            subject.isInGroup("wheel")) {
          return polkit.Result.YES;
        }
      });
    '';
  };
}
