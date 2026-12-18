using Workerd = import "/workerd/workerd.capnp";
# Offline only. No egress service. The loopback harness is NOT the deployment bundle.
const config :Workerd.Config = (
  services = [
    (name = "camera", worker = (
      modules = [(name = "camera.mjs", esModule = embed ".generated/fixture.mjs")],
      compatibilityDate = "2026-11-19",
      globalOutbound = "certs",
      durableObjectNamespaces = [(className = "Room", uniqueKey = "local-camera-tests")],
      durableObjectStorage = (inMemory = void),
      bindings = [
        (name = "ROOM", durableObjectNamespace = "Room"),
        (name = "APP_ORIGIN", text = "http://127.0.0.1:8080"),
        (name = "SIGNAL_ORIGIN", text = "http://127.0.0.1:8787"),
        (name = "ACCESS_TEAM_DOMAIN", text = "local-camera.cloudflareaccess.com"),
        (name = "ACCESS_AUD", text = "camera-local"),
        (name = "ALLOWED_EMAILS", text = "operator@example.test"),
      ],
    )),
    (name = "certs", worker = (
      modules = [(name = "certs.mjs", esModule = embed "certs.mjs")],
      compatibilityDate = "2026-11-19",
      globalOutbound = "certs",
    )),
  ],
  sockets = [(name = "http", address = "127.0.0.1:8787", service = "camera")],
);
