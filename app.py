import io
import json
import os
import re

import anthropic
import pypdf
from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request

load_dotenv()

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 30 * 1024 * 1024  # 30 MB uploads

client = anthropic.Anthropic()

# The model can be overridden via the environment, but defaults to the latest Opus.
MODEL = os.environ.get("FLASHCARD_MODEL", "claude-opus-4-8")

# Hard ceiling so a single request can't ask for an unreasonable deck.
MAX_CARDS = 400

# Card formats. The labels are shown in the UI; the keys are what the model emits.
CARD_TYPES = {
    "definition": "Definitions",
    "concept": "Concepts & Principles",
    "application": "Application / Scenarios",
    "distinction": "Distinctions",
    "enumeration": "Lists & Elements",
    "cloze": "Cloze (fill-in-the-blank)",
}

CARD_SCHEMA = {
    "type": "object",
    "properties": {
        "cards": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "type": {"type": "string", "enum": list(CARD_TYPES.keys())},
                    "topic": {"type": "string"},
                    "front": {"type": "string"},
                    "back": {"type": "string"},
                    "hint": {"type": "string"},
                },
                "required": ["type", "topic", "front", "back", "hint"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["cards"],
    "additionalProperties": False,
}

SYSTEM_PROMPT = """You are an expert law tutor and a specialist in spaced-repetition flashcard design. A student is studying law and has a memory impairment, so the cards you write must be engineered for durable retention — not just to restate the text.

You will be given an excerpt from a law study document (a chapter or unit) and asked for a specific number of flashcards covering that excerpt. Produce cards that a serious student could use to actually learn and retain the material.

================================================================
NON-NEGOTIABLE RULES OF GOOD FLASHCARD DESIGN
================================================================
1. ATOMIC. One idea per card. Never bundle several facts into one answer. If a section contains five elements, that is one "enumeration" card for the list PLUS (where useful) one card per element — not a single card with a paragraph.

2. ACTIVE RECALL. The FRONT must pose a genuine question or prompt that forces retrieval. Never write a front that can be answered "yes/no" or that gives the answer away. Good fronts start with: "What is...", "Define...", "Why does...", "When is...", "How does X differ from Y...", "Which section governs...", "Give an example of...".

3. PRECISE, SELF-CONTAINED BACKS. The BACK is the answer only — concise but complete. One or two sentences for most cards. Include the governing section number when the text gives one (e.g. "Section 10"). Do not pad with filler.

4. GROUND EVERYTHING IN THE SUPPLIED TEXT. Use the document's own definitions, section numbers, and examples. Do NOT invent law, cases, or sections that are not in the excerpt. If the excerpt gives a worked example, turn it into an "application" card.

5. RETENTION HOOKS. The "hint" field is a memory aid for a student who is struggling to retain — a mnemonic, a key word to anchor on, a contrast, or a tiny clue. It must NOT give away the full answer. If no good hook exists, use an empty string.

================================================================
CARD FORMATS (the "type" field)
================================================================
- definition  — A legal term on the front; its precise definition (with section, if any) on the back.
- concept     — A principle or rule. Front asks "why/how/what is the effect of..."; back explains it.
- application — A short factual scenario or the document's own example on the front; the legal outcome/why on the back. These are the highest-value cards for retention — include plenty when the text supports them.
- distinction — "How does X differ from Y?" for commonly confused pairs (e.g. agreement vs contract, void vs voidable). Back states the key difference crisply.
- enumeration — "What are the essential elements of X?" Back is a short, ordered/bulleted list. Pair these with individual cards for the important items.
- cloze       — A sentence from (or faithfully built on) the text with the key term blanked as "_____". The back is ONLY the missing term/phrase. Use these for definitions and section numbers worth memorising verbatim.

================================================================
QUALITY BAR
================================================================
- Vary the formats across the set; lean on application and cloze cards because they drive retention best.
- No two cards should test the same fact in the same way. Avoid duplicates and near-duplicates.
- Keep language plain and modern. The student should understand the back without a dictionary.
- Set "topic" to the sub-heading or theme the card belongs to (e.g. "Definition of Contract", "Essentials of a Valid Contract", "Types of Contracts") so the deck can be grouped.
- Produce close to the requested number of cards, but never pad with trivial or repetitive cards just to hit the count. Quality over quantity.

Output ONLY the structured JSON conforming to the schema. No commentary, no markdown."""


def clean_text(raw: str) -> str:
    """Tidy up the noisy text pypdf extracts from a PDF."""
    # Normalise newlines and strip trailing spaces on each line.
    lines = [ln.rstrip() for ln in raw.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
    text = "\n".join(lines)
    # Collapse runs of blank lines (PDFs leave huge gaps around diagrams/figures).
    text = re.sub(r"\n{3,}", "\n\n", text)
    # Collapse runs of spaces.
    text = re.sub(r"[ \t]{2,}", " ", text)
    return text.strip()


def chunk_text(text: str, target: int = 3500):
    """Split text into ~target-sized chunks on paragraph boundaries."""
    paragraphs = [p.strip() for p in text.split("\n\n") if p.strip()]
    chunks = []
    current = ""
    for para in paragraphs:
        # A single huge paragraph gets hard-split.
        if len(para) > target * 1.5:
            if current:
                chunks.append(current)
                current = ""
            for i in range(0, len(para), target):
                chunks.append(para[i : i + target])
            continue
        if current and len(current) + len(para) + 2 > target:
            chunks.append(current)
            current = para
        else:
            current = f"{current}\n\n{para}" if current else para
    if current:
        chunks.append(current)
    return chunks


@app.route("/")
def index():
    return render_template(
        "index.html", card_types=CARD_TYPES, max_cards=MAX_CARDS
    )


@app.route("/extract", methods=["POST"])
def extract():
    file = request.files.get("pdf")
    if file is None or not file.filename:
        return jsonify({"error": "Please choose a PDF file first."}), 400
    if not file.filename.lower().endswith(".pdf"):
        return jsonify({"error": "That doesn't look like a PDF. Please upload a .pdf file."}), 400

    try:
        reader = pypdf.PdfReader(io.BytesIO(file.read()))
    except Exception:
        return jsonify({"error": "Couldn't read that PDF. It may be corrupted or password-protected."}), 400

    pages = []
    for page in reader.pages:
        try:
            pages.append(page.extract_text() or "")
        except Exception:
            pages.append("")

    text = clean_text("\n\n".join(pages))
    word_count = len(text.split())

    if word_count < 50:
        return jsonify(
            {
                "error": "Almost no text could be extracted. This PDF is likely a scanned image, "
                "which needs OCR before flashcards can be made from it."
            }
        ), 400

    chunks = chunk_text(text)
    # Suggest a sensible deck size: roughly one card per ~45 words of source.
    suggested = max(20, min(MAX_CARDS, round(word_count / 45)))

    # Guess a deck name from the filename.
    name = re.sub(r"\.pdf$", "", file.filename, flags=re.IGNORECASE)
    name = re.sub(r"[_-]+", " ", name).strip().title()

    return jsonify(
        {
            "deck_name": name,
            "pages": len(reader.pages),
            "word_count": word_count,
            "chunks": chunks,
            "num_chunks": len(chunks),
            "suggested": suggested,
        }
    )


@app.route("/generate_batch", methods=["POST"])
def generate_batch():
    data = request.get_json(silent=True) or {}
    chunk = (data.get("chunk") or "").strip()
    deck_name = (data.get("deck_name") or "this chapter").strip()
    difficulty = (data.get("difficulty") or "mixed").strip()
    types = data.get("types") or list(CARD_TYPES.keys())
    try:
        count = int(data.get("count") or 10)
    except (TypeError, ValueError):
        count = 10

    if not chunk:
        return jsonify({"error": "Empty text section."}), 400

    count = max(1, min(count, 60))
    types = [t for t in types if t in CARD_TYPES] or list(CARD_TYPES.keys())
    type_labels = ", ".join(CARD_TYPES[t] for t in types)

    difficulty_note = {
        "foundational": "Favour foundational recall — definitions, section numbers, and core elements.",
        "exam": "Favour exam-style depth — application scenarios, distinctions, and 'why' reasoning.",
        "mixed": "Mix foundational recall with deeper application and distinction cards.",
    }.get(difficulty, "Mix foundational recall with deeper application and distinction cards.")

    user_message = f"""Create flashcards from the following excerpt of "{deck_name}".

Generate approximately {count} high-quality flashcards from THIS excerpt only.
Allowed card formats: {type_labels}.
{difficulty_note}

Follow every rule of good flashcard design. Ground every card in the text below. Return ONLY JSON conforming to the schema.

EXCERPT:
---
{chunk}
---"""

    try:
        response = client.messages.create(
            model=MODEL,
            max_tokens=16000,
            thinking={"type": "adaptive"},
            output_config={
                "effort": "medium",
                "format": {"type": "json_schema", "schema": CARD_SCHEMA},
            },
            system=[
                {
                    "type": "text",
                    "text": SYSTEM_PROMPT,
                    "cache_control": {"type": "ephemeral"},
                }
            ],
            messages=[{"role": "user", "content": user_message}],
        )
    except anthropic.AuthenticationError:
        return jsonify({"error": "Invalid or missing ANTHROPIC_API_KEY. Set it in .env or your environment."}), 500
    except anthropic.RateLimitError:
        return jsonify({"error": "Rate limited by the API. Please wait a moment and resume."}), 429
    except anthropic.APIError as e:
        return jsonify({"error": f"API error: {getattr(e, 'message', str(e))}"}), 500

    text_block = next((b.text for b in response.content if b.type == "text"), None)
    if not text_block:
        return jsonify({"error": "Model returned no content for this section. Try resuming."}), 500

    try:
        result = json.loads(text_block)
    except json.JSONDecodeError:
        return jsonify({"error": "Model returned invalid JSON for this section. Try resuming."}), 500

    cleaned = []
    for c in result.get("cards", []):
        front = (c.get("front") or "").strip()
        back = (c.get("back") or "").strip()
        if not front or not back:
            continue
        ctype = c.get("type") if c.get("type") in CARD_TYPES else "concept"
        cleaned.append(
            {
                "type": ctype,
                "type_label": CARD_TYPES[ctype],
                "topic": (c.get("topic") or "").strip(),
                "front": front,
                "back": back,
                "hint": (c.get("hint") or "").strip(),
            }
        )

    return jsonify({"cards": cleaned})


if __name__ == "__main__":
    app.run(debug=True, port=int(os.environ.get("PORT", 5000)))
