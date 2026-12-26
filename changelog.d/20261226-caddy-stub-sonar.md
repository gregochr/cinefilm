### Fixed — SonarCloud no longer flags the proxy check's stand-in server

The stub used by the Caddy proxy check serves plain HTTP on loopback only, so its one "insecure protocol" finding is a
false alarm; it is recorded as accepted in `sonar-project.properties`.
