- `commit-preflight` quotes the tree git is about to archive instead of `HEAD`: the judged
  index is written with `git write-tree`, sized from that exact tree, and the export tarball is
  streamed straight into the extractor with both child statuses checked. A staged addition that
  `HEAD` never saw can no longer pass the budget check and then be written, and the tar and the
  extracted copy no longer sit on disk together.