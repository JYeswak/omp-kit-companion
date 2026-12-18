### Fixed

- `site check` R09 (`R09_REMOTE_ASSET`) now tests what a page loads — `src` attributes, `<link>` `href` values and CSS `url()` origins — instead of every `href`. The rule's condition is "any remote font, image, script or stylesheet origin"; the old scan also refused plain `<a href>` citation links, so a page that cited its sources (GitHub release notes, commits, pull requests) could never pass. The planted negatives now cover a remote stylesheet link and a remote image `src`; a citation link passes.
