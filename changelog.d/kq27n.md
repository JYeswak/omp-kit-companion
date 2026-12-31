### Fixed

- `kit-inbox-wake` now drops re-emitted `message.posted` Board events whose numeric message id is at or below the stored feed cursor, so an old mention or old thread reply cannot wake a seat when the Board assigns the re-emission a new event cursor. New mentions and new replies above the cursor still wake once and are recorded in `delivered`; task transitions and edits are unchanged. (`ompkit-kq27n`)
