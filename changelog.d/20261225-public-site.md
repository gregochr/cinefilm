### A way in for a viewer from the internet (not yet switched on)

The proxy now has a second, loopback-only site for Tailscale Funnel to publish. It treats every request as coming from a
stranger, is not listed by search engines, and refuses everything until the server is given its public name. Nothing is
published until the owner runs the Funnel command.

A sign-in request far larger than any real one is turned away before it is read into memory.
