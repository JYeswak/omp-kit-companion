### Added

- Added `src/blind-request.ts`: a strict broker request schema whose only allowlisted alias is `service_health`. Requests carrying an arbitrary URL, header, argv template, environment, shell flag, unknown alias or unknown key are refused, while broker adapters keep ownership of target, method and headers. (`ompkit-wbeoi.11`)
