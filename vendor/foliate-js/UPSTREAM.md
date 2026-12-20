# foliate-js

The EPUB renderer, pagination, CFI, progress, and search modules come from [foliate-js at 78914aef4466eb960965702401634c2cb348e9b1](https://github.com/johnfactotum/foliate-js/tree/78914aef4466eb960965702401634c2cb348e9b1). The commit archive has SHA-256 `4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38`. See [LICENSE](LICENSE).

Folio constructs EPUB objects with a Rust ZIP entry loader. Its local changes remove the other-format dispatch, filter active markup and external references, add CSP to rendered chapters, replace metadata grouping APIs introduced after Safari 16, correct multi-node search excerpts, and guard paginator teardown during pending layout work.

Folio also supports a separate overlay ID for each annotation so a highlight and a note can share the same CFI.

Folio exposes the existing sentence segmenter as plain text and DOM ranges for native speech. It forwards the paginator's relocation reason so speech can distinguish manual navigation from following the current sentence.

The paginator snaps only after a touch scroll so a tap at the page edge can turn the page without a competing snap.

In scroll mode Folio remeasures the iframe and images at the viewport size, tracks anchored offsets separately from manual scrolling, and supports wheel or swipe navigation across section boundaries.
