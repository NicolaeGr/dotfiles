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
    # The xHCI controller loses power in S3, so the dongle reboots into
    # mass-storage mode and re-enumerates. The module instance that was loaded
    # before suspend cannot re-upload the firmware on the new device (the
    # first patch-table open fails), so reload the modules once the device has
    # switched back to its WLAN ID.
    sleep 5
    ${pkgs.kmod}/bin/modprobe -r aic8800_fdrv aic_load_fw 2>/dev/null || true
    ${pkgs.kmod}/bin/modprobe aic_load_fw
    ${pkgs.kmod}/bin/modprobe aic8800_fdrv
  '';
in
{
  options.local.hw.aic8800.enable = lib.mkEnableOption ''
    AIC8800D80 USB WiFi + Bluetooth support via the aic_load_fw and
    aic8800_fdrv modules. Bluetooth uses the in-kernel btusb driver.
  '';

  config = lib.mkIf cfg.enable {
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
    '';

    # After resume the firmware must be uploaded again from scratch. The
    # driver has no resume handler (its USB suspend/resume hooks are compiled
    # out), and the requeued probe on the existing module instance fails, so
    # the Wi-Fi interface never appears and btusb gets no controller. Reload
    # the modules after the sleep transaction finishes.
    systemd.services.aic8800-resume = {
      description = "Reload the AIC8800 driver after resuming from sleep";
      wantedBy = [
        "suspend.target"
        "hibernate.target"
        "hybrid-sleep.target"
        "suspend-then-hibernate.target"
      ];
      after = [
        "suspend.target"
        "hibernate.target"
        "hybrid-sleep.target"
        "suspend-then-hibernate.target"
      ];
      serviceConfig = {
        Type = "oneshot";
        ExecStart = reload;
        TimeoutStartSec = 60;
      };
    };
  };
}
