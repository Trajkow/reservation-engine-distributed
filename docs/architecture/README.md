# Architecture documentation

| File | What |
|---|---|
| `arhitektura.md` | The course phase 2 document (Macedonian). **Source of truth.** |
| `prilog-proto.md` | Appendix: the full `.proto` files (copied from `packages/proto/proto/`). |
| `event-catalog.md` | Event envelope and examples; every example is parsed by `packages/contracts/src/contracts.spec.ts`. |
| `diagrams/*.mmd` | One file per Mermaid diagram of `arhitektura.md` (the block's text without the `%% name:` line). |
| `diagrams/*.png` | Screenshots the author takes by hand (see section 12.3 of `arhitektura.md`). |

## Rendering to PDF

No tool is installed by this repo. Any of these works:

1. **VS Code**: open `arhitektura.md`, install the extensions "Markdown Preview Mermaid Support" and "Markdown PDF"
   (or "Markdown Preview Enhanced"), then run "Markdown PDF: Export (pdf)". Check that every Mermaid diagram
   rendered and the screenshots show.
2. **GitHub print**: push the branch, open `docs/architecture/arhitektura.md` on GitHub (Mermaid renders there), and
   print the page to PDF from the browser (Ctrl+P, "Save as PDF", margins "Default", background graphics on).
3. **Pandoc** (if you already have it): `pandoc arhitektura.md -o arhitektura.pdf --pdf-engine=xelatex -V mainfont="DejaVu Sans"`
   (needs a font with Cyrillic; Mermaid blocks stay as code unless a filter is used, so prefer 1 or 2).

## Editing diagrams

Edit the Mermaid block in `arhitektura.md`, then refresh the matching `diagrams/<name>.mmd` (copy the block text
without the first `%% name:` line). A new diagram needs a `%% name: <id>` first line and a row in the diagram list
at the top of `arhitektura.md`.
