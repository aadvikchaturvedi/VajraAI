# Console guide

The Vajra console is where people watch decisions, investigate alerts and run the system. Payment systems never use it; they call the decision API with a key ([INTEGRATION.md](INTEGRATION.md)). Both sides share one database, so anything a payment system triggers shows up here, and list or key changes made here reach live decisions within 30 seconds.

Open it at **http://localhost:8080** (or your deployment's address) and sign in with the account an administrator created for you.

## Contents

- [Roles](#roles)
- [Signing in and sessions](#signing-in-and-sessions)
- [Live decisions or a scored dataset](#live-decisions-or-a-scored-dataset)
- [Pages](#pages)
- [Workflow: from alert to confirmed fraud](#workflow-from-alert-to-confirmed-fraud)
- [Workflow: connecting a new payment system](#workflow-connecting-a-new-payment-system)
- [Workflow: analysing historical data](#workflow-analysing-historical-data)
- [Accessibility](#accessibility)

## Roles

| Page | Viewer | Analyst | Admin |
|---|---|---|---|
| Overview, Analytics, Model | ✓ | ✓ | ✓ |
| Decisions, Alert queue, Cases, Allow and block lists, Datasets and jobs | | ✓ | ✓ |
| Start or cancel import and scoring jobs | | | ✓ |
| Users and API keys, Audit trail | | | ✓ |

The server checks every request; the navigation only hides what your role cannot use. A role change applies on your next request.

## Signing in and sessions

- Five failed attempts in a minute pause sign-in for that email.
- Sessions end after 30 minutes without activity.
- Your session is held in memory only, so **reloading the page or opening a new tab signs you out**. Navigate inside the console instead.

## Live decisions or a scored dataset

Overview and Analytics have a switch at the top:

- **Live decisions:** what the decision API has decided for payment systems. Refreshes every 15 seconds.
- **Scored dataset:** a historical file imported and scored in batch. Pick the dataset beside the switch. Labelled datasets also show the real fraud rate and mark known fraud on the charts.

## Pages

### Monitor

**Overview.** The decision tape shows the 200 most recent decisions as strokes: colour is the decision, height the fraud score, dashed lines the cut-offs. Hover or use the arrow keys to inspect one; press Enter to open it. Below it: transactions screened, share flagged, degraded decisions, open alerts and cases, decisions over time (hour, day or week) and the decision mix.

**Decisions.** Every decision, filterable by decision and risk level; for a dataset, sorted by highest score or event order, with the fraud label. Open one to see:
- the score against the cut-offs;
- the reason codes, and the text the customer was given;
- **What pushed the score**: TreeSHAP contributions, red toward fraud and green toward legitimate;
- rules that fired or could not be evaluated, and any list match;
- the transaction fields, the model, ruleset and policy versions, and the linked alert.

**Analytics.** Score histogram with cut-offs, segments (by product, device type, email domain, and channel for live traffic) with flag rates, repeat offenders (cards, identities, email domains or devices flagged most often, tokens masked), and rule hit rates including shadow rules.

### Investigate

**Alert queue.** Every Review or Block decision. Sort by priority (blocks first, then highest score) or newest. Tick related alerts and choose **Open a case**, or **Dismiss** one with a reason.

**Cases.** Each case moves through **Open → Investigating → Awaiting checker → Confirmed fraud**, or closes as **False positive** or **No action**. Every move asks for a reason. Notes and moves are append-only; they cannot be edited or deleted.

- **Maker-checker:** the analyst who proposes "confirmed fraud" cannot approve it. A different analyst must, or send it back to investigation. The server enforces this.

**Allow and block lists.** Add a card token, identity, email domain or device to the block list (declined before the model runs) or allow list (approved). Each entry needs a reason and can expire. Changes reach live decisions within 30 seconds; removing an entry keeps it in history.

### Govern

**Model.** The champion's honest numbers from an untouched holdout: ROC-AUC, PR-AUC, calibration error, the three operating points with their precision, recall and alert rates, a confusion matrix per cut-off, ROC and precision-recall curves, calibration, and feature importance. Switch to other registered models to compare.

**Datasets and jobs.** Imported datasets (rows, rejected rows, labelled or not, scored or not) and jobs with live progress. Admins import files and start scoring here.

**Audit trail.** Every security-relevant action: sign-ins, role changes, key creation and rotation, list changes, case moves, jobs. **Verify** recomputes the hash chain and reports the first broken entry if the log was altered.

**Users and API keys.** Add users and change roles. Add API clients for payment systems; a new key is shown once. **Rotate key** issues a new key while the old one keeps working; **Revoke** shuts a client out within 30 seconds.

Every chart has a **Table** button that shows the same numbers as an accessible table.

## Workflow: from alert to confirmed fraud

1. A Review or Block decision appears in the **Alert queue** within one refresh.
2. Open the decision. Read the reasons and **What pushed the score**; check other alerts on the same card in **Analytics → Repeat offenders**.
3. Tick the related alerts and **Open a case** with a title that says what you suspect.
4. **Start investigating**, add notes as you check things.
5. Choose **Propose confirmed fraud**, **Close as false positive** or **Close with no action**.
6. For confirmed fraud, a second analyst opens the case, reads the timeline and approves it or sends it back.
7. If the card or device should be stopped, add it to the **block list**. The next payment from it is declined.

The case outcome is the label for future model training.

## Workflow: connecting a new payment system

1. Admin: **Users and API keys → Add a client**. Copy the key into the payment system's secret store.
2. The payment system starts calling the decision API.
3. Watch **Overview → Live decisions** fill up, and check the decision mix and degraded rate look sensible.

## Workflow: analysing historical data

1. Put the file under the batch worker's data folder (`./data` in the compose setup). It must be IEEE-CIS format: at least `TransactionID`, `TransactionDT` and `TransactionAmt`, optionally `isFraud` and the identity file.
2. Admin: **Datasets and jobs → Import a dataset**, with the path relative to that folder. Rows that fail validation are listed; the import fails if more than 5% are bad.
3. **Score** the dataset. Expect about 130 rows per second; jobs can be cancelled.
4. Switch Overview or Analytics to **Scored dataset** and pick it.

## Accessibility

- Every page works by keyboard: a **Skip to content** link, visible focus, and arrow keys on the decision tape.
- Charts have table equivalents.
- Decision colours always come with a text label.
- Light and dark themes follow your system setting; the button at the bottom of the sidebar switches them.
- Motion is reduced when your system asks for it.
