{
  lib,
  ...
}:
{
  config = lib.mkMerge [
    {
      local.platform.services.vozduh = {
        host = "lumix";
        ports.http = 8100;

        ingress.http."vozduh.electrolit.biz" = {
          port = "http";
          access = "private";
        };
      };
    }
  ];
}
