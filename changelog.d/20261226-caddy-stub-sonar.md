### Fixed — SonarCloud no longer flags the proxy check's stand-in server

The stub used by the Caddy proxy check serves plain HTTP on loopback only, so its one "insecure protocol" finding is a
false alarm; the line is now marked safe.
