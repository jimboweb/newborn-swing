# Brief: Open-ended specs in Newborn Swing

## Goal

Add a way for students to write a function spec **without a teacher reference function**, have a partner ask questions and then implement it, and have the author check the result.

Today, a spec problem must start from a reference function. In the new flow, the only test of a spec is whether another student can build working code from it.

This is a step toward team projects, where a program is split into functions and each function is described by a spec that someone else implements. **Do not build team projects now**, but design the data model so specs can later belong to a project as well as to an assignment (see "Design for later" below).

## Before you change anything

1. Read the existing spec/implementation feature: how spec problems, reference functions, the example form (which already supports "returns a value" and "raises an error"), reciprocal pairing and test running work.
2. Write a short plan: what you'll reuse, what you'll add, the migration(s), and anything in this brief that conflicts with the current code.
3. Wait for my approval before implementing.

Existing reference-function spec problems must keep working unchanged.

## Stack reminders

Node.js/Express, EJS views, Monaco editor, Google OAuth, Heroku Postgres. Migrations run automatically on deploy via the Procfile release phase. Python runs directly on the server.

## The student flow

1. **Teacher creates an open-spec problem.** It has a title and a prompt in plain English. No reference function, no signature.
2. **Author writes the spec**:
   - function name
   - parameters, each with a name and a type hint (`int`, `float`, `str`, `bool`, `list[int]`, etc.)
   - return type
   - a one-line purpose
   - `Raises:` lines, each a plain-English condition (all raise plain `Exception`)
   - examples, entered through the existing example form: arguments plus either an expected return value or "raises an error"
3. **Release check.** Before the spec can go to a partner, the app checks that every example uses the declared function name and the declared number of arguments. This catches typos only. It does not check whether expected values are correct.
4. **Pairing.** Reuse the existing reciprocal pairing.
5. **Questions.** The implementer sees the spec (rendered as a Python `def` line with type hints plus a docstring) and can post questions. The author answers each question by **editing the spec**, then marks the question *spec updated* or *already in the spec*. There is no free-text reply thread: answers must live in the spec.
6. **Lock.** The spec locks when the implementer clicks "Start implementing." After that, no edits and no new questions. Record which version of the spec was locked.
7. **Implement.** The implementer writes code in Monaco against the locked spec.
8. **Run tests.** Generate tests from the structured examples:
   - return examples: call with the arguments, compare to the expected value
   - raises examples: pass if the call raises any `Exception`; **do not match the message**
   - no hidden tests
9. **Author check.** The author sees the implementation and the test results, and marks each failure or problem as **spec problem** (unclear, missing a case, or a wrong expected value) or **implementation problem**, with an optional note. The author cannot add examples at this stage.
10. **Teacher view.** On the teacher grid, show each pair's status (drafting, in questions, locked, implementing, submitted, checked), question count per spec, and the author's marks.

## Data model guidance

Model the spec as its own entity, not as fields on a problem or a submission. Roughly:

- **Spec**: author, function name, parameters (name + type), return type, purpose, raises conditions, examples, status, current version. Belongs to a *context*. For now the only context is an open-spec problem; later it will also be a team project. Use a design that can add the project context without restructuring (for example, a nullable `problem_id` now with room for a `project_id`, or a context type + id).
- **SpecVersion**: snapshots of the spec on each edit, so a lock and an implementation can point to the exact version they used.
- **Example**: structured data, not doctest text: arguments (as Python literal expressions), plus expected value (Python literal) or a raises flag. Reuse the existing example storage if it's already structured this way.
- **SpecQuestion**: spec, asker, body, resolution (*spec updated* / *already in the spec*), the spec version that answered it.
- **Implementation**: spec, implementer, the locked spec version, code, test results, submitted time.
- **CheckMark**: implementation, example (nullable for general problems), kind (*spec problem* / *implementation problem*), note.

Assign implementers through Implementation rows rather than storing a single partner on the spec, so one spec can later have one or more implementers chosen by something other than reciprocal pairing.

## Design for later (don't build, but don't block)

These are coming with the team-project feature. Don't implement them, but avoid choices that would make them hard:

- **Specs inside a project.** A teacher or student will write specs for the functions a program needs, and different students will implement them.
- **Stubs from examples.** A student whose function calls another student's not-yet-written function should be able to test against a stub generated from that function's spec examples. This is why examples must be structured data.
- **Tests must pass before committing.** In team projects, code can only be committed and pushed when it passes its spec's examples. The test runner should be callable on its own, given a spec version and some code, independent of the assignment flow.
- **Reviewer roles.** A reviewer (teacher first, later a student) approves work. The author check here is an early version of that, so keep it separable from the pairing logic.

## Out of scope

- Team projects, branches, commits, reviewers
- Specific exception types or message matching
- Hidden tests
- Students writing doctest syntax by hand

## Done when

- A teacher can create an open-spec problem with only a prompt.
- Two paired students can each go through steps 2–9 with no reference function anywhere.
- The teacher grid shows status, question counts and check marks.
- Existing reference-function spec problems still work.
