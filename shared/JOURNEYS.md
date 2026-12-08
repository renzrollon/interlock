# Journeys

A reference for writing and editing a journey. A journey is a requirement in a `journeys` capability whose scenario steps cite the living requirements that govern them. `interlock validate` and `interlock drift` check every cite.

## 1. What a journey is

A journey is the path one actor walks to one goal, across capabilities. It is not a second copy of one capability's requirements, not a test plan, and not a design.

## 2. The format

A journey lives in `openspec/specs/journeys/spec.md`, or in `openspec/specs/journeys/<area>/spec.md` when one file would mix unrelated actors. Each scenario is one path: the main flow, then an alternate flow where one exists. Steps are a numbered list under the `**WHEN**` line. A cite is a list item `**Cites:** <capability> › <requirement heading>` under the step it governs; ` > ` is the same separator for an author without the character. Lines inside a fenced block are not read.

```markdown
### Requirement: Journey — a customer orders, pays and earns a stamp
A customer SHALL be able to go from placing an order to earning a stamp, each step governed by the requirement it cites.

#### Scenario: Main flow
- **GIVEN** a customer at the counter who holds a loyalty card
- **WHEN** the customer takes these steps in order
  1. Places an order with one item or more.
     - **Cites:** orders › An order SHALL be placed with one item or more
  2. Pays, and the card receives the stamp the paid order earns.
     - **Cites:** loyalty › A paid order SHALL earn one stamp
  3. Leaves with the drink.
- **THEN** the customer holds the drink and one more stamp than before
```

## 3. How to write one that captures the flow

- The title names the actor and the goal; the `Journey — ` opening is a convention, not tested.
- One SHALL sentence above the first scenario.
- `**GIVEN**` is where the actor starts; `**THEN**` is what they hold at the end.
- One action per step, in the actor's words.
- The cite is the heading exactly as the spec writes it, with no backticks around it.
- A step no requirement governs stays uncited. Never give it an invented cite.

## 4. When one is worth writing

Write one when a change adds or completes a flow that crosses two or more capabilities, and a reviewer would otherwise read its rules one capability at a time. Do not write one when the change stays inside one capability, or when no actor walks the path.

## 5. When a change edits one

- The change removes or renames a cited requirement: the journey's `## MODIFIED` block rides the same change, with every scenario title kept.
- The change alters what a cited requirement means: read the step again, and edit it only if its meaning changed.

## 6. A journey names no file path

A journey never names a file path. A path a spec mentions becomes a spec-to-file link in the graph, and that link would select the journeys capability into a domain review of any diff touching the file.

## 7. What checks it

`interlock validate` reads the change's delta and the living specs, and `interlock drift` reads the living specs alone. Each cite reads `ok`, `pending` (it names a requirement an unarchived change this one builds on adds), `modified`, or a broken status. `pending` is not a problem. A journey that exists only in another unarchived change's delta is not checked; the drift line reports it once both are archived. When that other change is archived first, its journey is a living one: a change that removes or renames a requirement it cites is then not ready until it edits that journey, although it wrote none of it.

## 8. Reserved names

`journeys` and `journeys/<area>` are reserved capability names. Every requirement under them is read as a journey.

## 9. Answering a journey path on the conformance checklist

A journey path is answered by the validate block: every cite of that journey reads `ok` (`rows` empty for it) and the journey appears in `touched`.
