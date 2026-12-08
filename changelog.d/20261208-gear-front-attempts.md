### Added — the bank front reports each network attempt

The bank's front now reports one record per fetch attempt (completed, timeout, failure, cancelled, Retry-After or plain-503 pause, out-of-order fetches and boundary copies included) and an in-flight reading, in the shape hls.js's own loader gives, and feeds the link supply estimate with them. Nothing reads the estimate yet and the link window is unchanged.
