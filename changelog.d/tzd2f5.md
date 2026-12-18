### Fixed
- **Planning convert accepts a present but empty `depends-on:` field as zero dependencies.**
  A plan author who wrote the natural valueless spelling for no dependencies was refused with
  `required field depends-on: is missing or empty`, costing a rebuild on one line. The required-field
  check now passes when the field is present even if empty (`parseDelimited` already yields `[]` for it),
  while an absent `depends-on:` field keeps the existing refusal. `relates:`, `remove-depends-on:` and all
  other field validation are unchanged.

Bead: ompkit-tzd2f5
