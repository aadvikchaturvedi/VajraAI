# Vajra console: design notes

**Subject.** A fraud decisioning console for an Indian bank's fraud-risk team. Primary jobs: see what the engine decided and why, triage Review/Block alerts into cases with maker-checker, and govern the model with honest holdout numbers.

**Direction: security printing.** Cheque paper, guilloché line-work, intaglio ink, rubber stamps. Chosen over the default "dark ops console with an acid accent".

## Tokens (`src/index.css`)

| Token | Light | Role |
|---|---|---|
| paper | `#EEF2EF` | page, cheque-paper green-grey |
| surface | `#F8FAF8` | panels |
| ink | `#18213D` | intaglio indigo, text and primary buttons |
| guilloche | `#A9BDB6` | line-work and decorative strokes |
| allow | `#2D6A4F` | green stamp ink |
| step | `#8A5A00` | ochre (darkened for AA on paper) |
| review | `#1F5FA8` | blue stamp ink; also the focus ring (violet was dropped at the owner's request) |
| block | `#B42318` | red stamp |

Dark theme: near-black `#0A0B0B` with neutral greys (the first indigo base read as purple and was dropped), inks lightened. It follows the system setting, with a toggle in the sidebar.

**Type.** Bricolage Grotesque at `wdth 75–78` for display: page titles and hero figures only. Schibsted Grotesk with tabular lining numerals for UI and data. The scale is 1.25 from a 15 px base. No all-caps labels and no monospace data labels.

## Layout and principles

- The one bold element is the **decision tape** on Overview. Each transaction is a stroke, coloured by decision with height √score, and dashed lines mark the cut-offs. It draws in once on load and supports hover, arrow-key navigation and Enter to open. This is the only non-user-triggered animation besides the live dot.
- Everything else stays quiet: hairline-bordered panels of varied size, no shadows, and a 6 px radius on controls only.
- Decisions render as stamps: an inked border on a washed fill.
- Every chart has a table toggle. Card and identity tokens are always masked. IEEE time is labelled relative ("Day N").
- Numbered markers appear only where the content is a real sequence: the case stepper.

## Tried and changed

- The first login hero claimed "under 50 ms". The load test measured server p95 at 50.4 ms, so it now reads "decision and a reason".
- The first rosette was an open spirograph and looked lopsided. It is now a closed hypotrochoid (R=8, r=5, d=5).
