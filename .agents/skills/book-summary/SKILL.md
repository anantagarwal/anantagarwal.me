---
name: book-summary
description: >-
  Summarize a book in simple English with concrete action items and publish it
  to the books section. Use when the user names a book they read, asks for book
  notes or a book summary, or wants to add a tech or non-tech book with an
  Amazon affiliate link and cover art.
---

Create a book summary page in `src/data/books/` for `anantagarwal.me`.

## Step 1: Gather book details

Collect from the user's message (and ask concisely for anything missing that cannot be inferred):

1. **Title** and **Author** of the book.
2. **Category**: `tech` or `non-tech`.
3. **Amazon affiliate link** (`amazonLink`): exact URL provided by the user. Omit if the user has not provided one yet and wants to add it later.
4. **Book cover art** (`coverImage`):
   - Prefer a local image saved under `src/assets/books/<slug>.<ext>` referenced via relative path (e.g. `../../assets/books/<slug>.jpg`) so Astro optimizes it.
   - If the user provides an image file or URL, save or reference it; otherwise use a verified cover URL (such as Open Library Covers) or omit `coverImage` so the layout renders its clean fallback.

Completion criterion: title, author, category, and cover/affiliate status are resolved.

## Step 2: Write the Simple English summary

Write like a thoughtful person sharing honest reading notes with a friend, not like an AI summary:

- Use short, direct sentences and everyday words. Explain any technical or domain term in plain English the first time it appears.
- Never use em dashes (`—`). Use periods, commas, colons, or parentheses instead.
- Avoid AI clichés, padded transitions, and generic hype ("In today's fast-paced world...", "This book is a must-read...", "Ultimately, it serves as a reminder...").
- Use concrete examples instead of abstract slogans, and write in active voice.

Structure the body with these headings:

- `## The Core Idea`: 2-3 short paragraphs stating the book's central argument and why it matters.
- `## Key Takeaways`: 3-6 focused subsections (`### ...`), each covering one major concept with a plain-English explanation and a concrete example.
- `## Who Should Read It`: 1 short paragraph on who gets the most value from the book and who can skip it.

## Step 3: Generate Action Items

Add an `## Action Plan` section with specific, doable actions derived directly from the book's ideas (not vague advice like "communicate better" or "think about systems"):

- **Start This Week**: 2-4 small, concrete steps the reader can try immediately, each phrased as a clear action with what to do and how to tell it worked.
- **Keep In Practice**: 2-3 repeatable habits, checklists, or review questions to apply over time.
- Tailor actions to `category`: engineering/architecture/workflow experiments for `tech`; habits, decisions, or interpersonal practices for `non-tech`.

## Step 4: Save the book entry

Write `src/data/books/<slug>.md` using kebab-case `<slug>`. Match the `books` schema in `src/content.config.ts`:

```yaml
---
title: "Book Title"
author: "Book Author"
category: "tech" # or "non-tech"
pubDatetime: 2026-01-01T00:00:00Z
description: "One or two plain-English sentences summarizing the book."
coverImage: "../../assets/books/<slug>.jpg" # optional
amazonLink: "https://www.amazon.in/..." # optional affiliate URL
tags: ["topic-one", "topic-two"]
draft: false
---
```

Follow the site's Markdown rules in `AGENTS.md`: use bold blockquotes (`> **Note**: ...`) instead of GitHub alert syntax, and use `$$` on its own line for display math.

Completion criterion: `src/data/books/<slug>.md` exists with valid frontmatter, Simple English summary, and Action Plan.

## Step 5: Verify

Run `npm run format`, `npm run lint`, and `npm run build` in the workspace and confirm all pass before reporting completion.
