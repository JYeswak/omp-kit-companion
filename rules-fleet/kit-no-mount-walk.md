---
condition:
  # Command-word anchor: wire start, the JSON command opener, a shell separator,
  # or sudo, with leading VAR= assignments consumed at both wire positions. A
  # search rooted at the ovnfs checkouts mount or home walks every checkout and
  # can hang the shared mount; any narrower path stays quiet.
  - 'fd(?<=(?:^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|"command"\s*:\s*"\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|[;&|()]\s*|\bsudo\s+|\\n(?:\\{1,3}t|\s)*|\\t)fd)(?![\w-])[^|;&"\\]*(?:/Users/[A-Za-z0-9._-]+/checkouts/?|~/?|\$(?:HOME|\{HOME\})/?)(?=[\s"&|)\]}])'
  - 'find(?<=(?:^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|"command"\s*:\s*"\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|[;&|()]\s*|\bsudo\s+|\\n(?:\\{1,3}t|\s)*|\\t)find)(?![\w-])[^|;&"\\]*(?:/Users/[A-Za-z0-9._-]+/checkouts/?|~/?|\$(?:HOME|\{HOME\})/?)(?=[\s"&|)\]}])'
  - 'rg(?<=(?:^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|"command"\s*:\s*"\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|[;&|()]\s*|\bsudo\s+|\\n(?:\\{1,3}t|\s)*|\\t)rg)(?![\w-])[^|;&"\\]*(?:/Users/[A-Za-z0-9._-]+/checkouts/?|~/?|\$(?:HOME|\{HOME\})/?)(?=[\s"&|)\]}])'
  - 'grep(?<=(?:^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|"command"\s*:\s*"\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|[;&|()]\s*|\bsudo\s+|\\n(?:\\{1,3}t|\s)*|\\t)grep)(?![\w-])(?=[^|;&"\\]*(?:-[A-Za-z]*[rR]|--recursive))[^|;&"\\]*(?:/Users/[A-Za-z0-9._-]+/checkouts/?|~/?|\$(?:HOME|\{HOME\})/?)(?=[\s"&|)\]}])'
  - 'du(?<=(?:^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|"command"\s*:\s*"\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|[;&|()]\s*|\bsudo\s+|\\n(?:\\{1,3}t|\s)*|\\t)du)(?![\w-])[^|;&"\\]*(?:/Users/[A-Za-z0-9._-]+/checkouts/?|~/?|\$(?:HOME|\{HOME\})/?)(?=[\s"&|)\]}])'
  - 'ls(?<=(?:^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|"command"\s*:\s*"\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|[;&|()]\s*|\bsudo\s+|\\n(?:\\{1,3}t|\s)*|\\t)ls)(?![\w-])(?=[^|;&"\\]*(?:-[A-Za-z]*R|--recursive))[^|;&"\\]*(?:/Users/[A-Za-z0-9._-]+/checkouts/?|~/?|\$(?:HOME|\{HOME\})/?)(?=[\s"&|)\]}])'
scope: tool:bash
interruptMode: tool-only
---
This recursive search is rooted at the ovnfs checkouts mount or your home directory, so it walks every checkout on the mount (hundreds of repositories on one network filesystem) and can hang every seat that uses the mount. It was blocked before it ran. Search a narrower path instead: one checkout (`<checkouts>/<one-checkout>`), the source directory you actually need, or use `ovnfs grep` / `ovnfs glob`, which search in the daemon and bypass the mount entirely. Never start fd, find, rg, recursive grep, du or `ls -R` at the checkouts mount root or `~`/`$HOME`.
