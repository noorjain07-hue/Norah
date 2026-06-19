# Law Flashcard Generator

Turn any law chapter (PDF) into a deck of **retention-focused flashcards**, in
whatever quantity you want — 50, 100, 200, or more. Built for studying law when
memory is a struggle: the cards are engineered for active recall and spaced
repetition, not just to restate the text.

## What it does

1. **Upload a PDF** of a law chapter or unit. The text is extracted server-side.
2. **Choose how many cards** you want, the focus (foundational / mixed / exam
   depth), and which card formats to include.
3. Claude reads the chapter in sections and writes flashcards designed for
   durable recall:
   - **Definitions**, **concepts/principles**, **application scenarios**,
     **distinctions** (X vs Y), **lists/elements**, and **cloze** (fill-in-the-blank).
   - Each card is *atomic* (one idea), poses a real recall prompt, cites section
     numbers from the text, and includes an optional **memory hook / mnemonic**.
4. **Study** with a flip-card interface: rate each card *Got it* or *Review
   again* (cards you miss come back around — the core of spaced repetition),
   shuffle, filter by topic, and track how many you've mastered.
5. **Decks are saved in your browser** so you can come back and keep revising.
6. **Export to CSV** (Anki-importable) any time.

## Setup

```bash
pip install -r requirements.txt
cp .env.example .env        # then put your Anthropic API key in .env
python app.py
```

Open http://localhost:5000.

### Configuration

- `ANTHROPIC_API_KEY` (required) — your Anthropic API key.
- `FLASHCARD_MODEL` (optional) — defaults to `claude-opus-4-8`.
- `PORT` (optional) — defaults to `5000`.

## How generation scales to large decks

Big decks (100–200+ cards) can't be made well in one model call, so the chapter
is split into ~3,500-character sections and the requested total is spread across
them in proportion to length. Sections are generated one after another with a
live progress bar, and you can **start studying as soon as the first cards are
ready** without waiting for the whole deck.

## Notes

- **Scanned, image-only PDFs won't work** — there's no text to extract. The app
  detects this and tells you. (OCR the PDF first if needed.)
- Cards are grounded strictly in the uploaded text; the model is instructed not
  to invent law, cases, or sections that aren't in the document.

## Keyboard shortcuts (study view)

- `Space` — flip the card
- `←` / `→` — previous / next card
- `1` — Review again · `2` — Got it (once the card is flipped)
