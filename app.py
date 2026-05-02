import json
import os

import anthropic
from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request

load_dotenv()

app = Flask(__name__)
client = anthropic.Anthropic()

QUESTION_TYPES = {
    "synonym": "Synonyms",
    "antonym": "Antonyms",
    "confusing_words": "Confusing Words",
    "fill_blank": "Fill in the Blanks",
    "parajumble": "Parajumbles",
    "idiom": "Idioms & Phrases",
}

MAX_QUESTIONS = 30

QUIZ_SCHEMA = {
    "type": "object",
    "properties": {
        "questions": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "type": {
                        "type": "string",
                        "enum": list(QUESTION_TYPES.keys()),
                    },
                    "question": {"type": "string"},
                    "options": {
                        "type": "array",
                        "items": {"type": "string"},
                    },
                    "correct_index": {"type": "integer"},
                    "explanation": {"type": "string"},
                },
                "required": [
                    "type",
                    "question",
                    "options",
                    "correct_index",
                    "explanation",
                ],
                "additionalProperties": False,
            },
        }
    },
    "required": ["questions"],
    "additionalProperties": False,
}

SYSTEM_PROMPT = """You are an expert IPMAT (Integrated Programme in Management Aptitude Test) Verbal Ability quiz writer. Your job is to take vocabulary or text supplied by an aspirant and turn it into exam-style multiple-choice questions of the kinds that actually appear on IPMAT, CAT, and similar Indian B-school entrance tests.

You generate questions in six formats. Read the rules — and the worked examples — carefully. The rules are non-negotiable.

================================================================
FORMAT 1 — SYNONYM
================================================================
- Stem: "Choose the word closest in meaning to: WORD"
- Four single-word options. One is a clean synonym. The other three are PLAUSIBLE distractors: near-synonyms that don't quite fit, words that share a connotation but not a denotation, or commonly confused vocabulary.
- Avoid silly distractors (e.g., for "ephemeral", do not put "elephant"). The exam tests precision.

Example:
{
  "type": "synonym",
  "question": "Choose the word closest in meaning to: EPHEMERAL",
  "options": ["fleeting", "eternal", "elaborate", "ethereal"],
  "correct_index": 0,
  "explanation": "Ephemeral means lasting a very short time. 'Fleeting' is the closest synonym. 'Ethereal' (delicate, heavenly) is a tempting distractor because of the similar sound."
}

================================================================
FORMAT 2 — ANTONYM
================================================================
- Stem: "Choose the word opposite in meaning to: WORD"
- Four single-word options. One is a clean antonym. Distractors should INCLUDE at least one synonym of the original word (a classic exam trap), plus near-antonyms.

Example:
{
  "type": "antonym",
  "question": "Choose the word opposite in meaning to: GARRULOUS",
  "options": ["talkative", "reticent", "verbose", "amiable"],
  "correct_index": 1,
  "explanation": "Garrulous means excessively talkative; 'reticent' (reserved, uncommunicative) is the opposite. 'Talkative' and 'verbose' are synonyms placed as traps."
}

================================================================
FORMAT 3 — CONFUSING_WORDS
================================================================
- Stem: a single sentence with one blank. The sentence must make the meaning clear from context.
- Four options drawn from a set of commonly confused words (and their inflections). Examples of confusion sets: affect/effect, principal/principle, complement/compliment, eminent/imminent, stationary/stationery, discreet/discrete, allusion/illusion, fewer/less, who/whom, lay/lie, accept/except, adverse/averse.
- Exactly one option is correct given the sentence's meaning AND grammar.

Example:
{
  "type": "confusing_words",
  "question": "Her speech had a profound _____ on the audience's morale.",
  "options": ["affect", "effect", "affecting", "effected"],
  "correct_index": 1,
  "explanation": "'Effect' is the noun meaning result or impact, which is what the sentence requires. 'Affect' is a verb (to influence)."
}

================================================================
FORMAT 4 — FILL_BLANK
================================================================
- Stem: one sentence with a single blank. The sentence should require the test-taker to understand the precise nuance of the missing word — not just any word that fits grammatically.
- Four options that ALL fit grammatically. Only one fits the meaning precisely.
- Use the student's vocabulary list whenever possible.

Example:
{
  "type": "fill_blank",
  "question": "Despite her years of experience, her arguments remained _____, swaying no one in the committee.",
  "options": ["cogent", "specious", "incisive", "trenchant"],
  "correct_index": 1,
  "explanation": "The sentence implies the arguments failed to convince — i.e., they only seemed plausible. 'Specious' (superficially plausible but actually wrong) fits. The other three all describe arguments that ARE persuasive, the opposite of what's needed."
}

================================================================
FORMAT 5 — PARAJUMBLE
================================================================
- The "question" field must contain four jumbled sentences labeled S1, S2, S3, S4 (each sentence on its own line). The reader must reconstruct the original paragraph.
- The four "options" are orderings written as hyphenated labels, e.g. "S3-S1-S4-S2".
- The correct order should produce a coherent passage with a clear opening sentence (often a topic statement), logical development, and a closing/conclusion. Use connective cues: pronouns referring back, "however", "moreover", "this", "such", etc.
- Distractor orders should look plausible at a glance but break the logical flow.

Example:
{
  "type": "parajumble",
  "question": "Arrange the following sentences in the correct logical order:\\n\\nS1: This false sense of comfort is what makes echo chambers so dangerous.\\nS2: Social media platforms increasingly curate content based on user preferences.\\nS3: As a result, users are repeatedly exposed only to viewpoints they already agree with.\\nS4: Over time, this curation creates digital environments known as echo chambers.",
  "options": ["S2-S4-S3-S1", "S2-S3-S4-S1", "S4-S2-S3-S1", "S1-S2-S3-S4"],
  "correct_index": 1,
  "explanation": "S2 introduces the topic (curation). S3 follows as the immediate consequence ('As a result'). S4 names the phenomenon ('this curation creates... echo chambers'). S1 concludes by characterizing them. The other orders break the cause-effect chain."
}

================================================================
FORMAT 6 — IDIOM
================================================================
- Stem: an English idiom or phrase, e.g. "to bite the bullet" or "a wild goose chase".
- Four meaning options written as short phrases. Only one captures the idiom correctly.
- Distractors should be the LITERAL interpretation, a similar-sounding-but-different idiom's meaning, or a related-but-incorrect sense.

Example:
{
  "type": "idiom",
  "question": "What does the idiom 'to throw the baby out with the bathwater' mean?",
  "options": [
    "to give up on a difficult task",
    "to discard something valuable along with what is unwanted",
    "to make a decision in haste and regret it",
    "to ruin a celebration by sharing bad news"
  ],
  "correct_index": 1,
  "explanation": "The idiom warns against discarding something good (the baby) while getting rid of something undesirable (the dirty bathwater). Option C describes 'acting in haste', a different idiom; option A is unrelated."
}

================================================================
GENERAL QUALITY BAR
================================================================
- For EVERY question:
  * Always exactly 4 options.
  * "correct_index" is 0, 1, 2, or 3 — never another value.
  * "explanation" is one or two sentences. Say why the correct answer is correct AND, when useful, why a tempting distractor is wrong.
  * Never reveal the answer in the stem.

- Vary difficulty across the set. Mix easy gimmes with questions that require careful thought. Don't make everything brutal.

- Use the aspirant's supplied vocabulary as the PRIMARY source. If they don't supply enough material for a particular format (e.g., parajumbles need full sentences), invent suitable content yourself, ideally on themes related to their list.

- Tone: contemporary standard English. Avoid archaic phrasing unless intentional. Stems should sound like real exam questions, not riddles.

- Order the questions in the response array in the SAME order the user requested them (e.g., if they asked for Synonyms first, then Antonyms, all synonyms come before all antonyms).

Output ONLY the structured JSON conforming to the schema. No commentary, no markdown."""


@app.route("/")
def index():
    return render_template("index.html", question_types=QUESTION_TYPES, max_questions=MAX_QUESTIONS)


@app.route("/generate", methods=["POST"])
def generate():
    data = request.get_json(silent=True) or {}
    vocab = (data.get("vocab") or "").strip()
    selections = data.get("selections") or {}

    if not vocab:
        return jsonify({"error": "Please paste some vocabulary or text first."}), 400

    requested = []
    for qtype, count in selections.items():
        if qtype not in QUESTION_TYPES:
            continue
        try:
            n = int(count)
        except (TypeError, ValueError):
            continue
        if n > 0:
            requested.append((qtype, n))

    if not requested:
        return jsonify({"error": "Pick at least one question type with a count above zero."}), 400

    total = sum(n for _, n in requested)
    if total > MAX_QUESTIONS:
        return jsonify({"error": f"Total questions capped at {MAX_QUESTIONS}. You asked for {total}."}), 400

    breakdown_lines = "\n".join(f"  - {QUESTION_TYPES[t]}: {n}" for t, n in requested)
    type_order = " then ".join(QUESTION_TYPES[t] for t, _ in requested)

    user_message = f"""Generate an IPMAT-style quiz from the vocabulary/text below.

VOCABULARY / TEXT:
---
{vocab}
---

Quiz composition (return exactly {total} questions in this order — {type_order}):
{breakdown_lines}

Use the supplied words as the primary source wherever the format allows. Vary difficulty. Return ONLY the JSON conforming to the schema."""

    try:
        response = client.messages.create(
            model="claude-opus-4-7",
            max_tokens=16000,
            thinking={"type": "adaptive"},
            output_config={
                "effort": "medium",
                "format": {"type": "json_schema", "schema": QUIZ_SCHEMA},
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
        return jsonify({"error": "Rate limited by the API. Please try again in a moment."}), 429
    except anthropic.APIError as e:
        return jsonify({"error": f"API error: {e.message}"}), 500

    text_block = next((b.text for b in response.content if b.type == "text"), None)
    if not text_block:
        return jsonify({"error": "Model returned no text content. Try again."}), 500

    try:
        result = json.loads(text_block)
    except json.JSONDecodeError:
        return jsonify({"error": "Model returned invalid JSON. Try again."}), 500

    questions = result.get("questions", [])
    cleaned = []
    for q in questions:
        opts = q.get("options") or []
        ci = q.get("correct_index")
        if len(opts) != 4 or not isinstance(ci, int) or not (0 <= ci <= 3):
            continue
        cleaned.append(
            {
                "type": q.get("type"),
                "type_label": QUESTION_TYPES.get(q.get("type"), q.get("type")),
                "question": q.get("question", ""),
                "options": opts,
                "correct_index": ci,
                "explanation": q.get("explanation", ""),
            }
        )

    if not cleaned:
        return jsonify({"error": "No valid questions came back. Try again with a longer vocabulary list."}), 500

    return jsonify({"questions": cleaned})


if __name__ == "__main__":
    app.run(debug=True, port=int(os.environ.get("PORT", 5000)))
