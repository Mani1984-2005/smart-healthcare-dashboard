"""Medical Natural Language Understanding (NLU) and entity extraction for MVI."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import joblib


MODEL_PATH = Path(__file__).resolve().parent / "models" / "intent_classifier.joblib"
_CACHED_ML_MODEL: Any = None


def _get_ml_model() -> Any:
    global _CACHED_ML_MODEL
    if _CACHED_ML_MODEL is None and MODEL_PATH.is_file():
        _CACHED_ML_MODEL = joblib.load(MODEL_PATH)
    return _CACHED_ML_MODEL


SPECIALTY_SYNONYMS: dict[str, tuple[str, ...]] = {
    "cardiology": ("cardiologist", "cardiology", "heart", "cardiac", "हृदय", "कार्डियोलॉजिस्ट", "ಹೃದಯ"),
    "dermatology": ("dermatologist", "dermatology", "skin", "rash", "चर्मरोग", "स्किन", "ಚರ್ಮರೋಗ"),
    "pediatrics": ("pediatrician", "pediatrics", "pediatric", "child", "children", "kids"),
    "orthopedics": ("orthopedist", "orthopedic", "orthopedics", "bone", "joint", "fracture"),
    "neurology": ("neurologist", "neurology", "brain", "nerve", "migraine"),
    "general_medicine": (
        "general physician",
        "general medicine",
        "primary care",
        "family doctor",
        "gp",
        "general practitioner",
    ),
    "gynecology": ("gynecologist", "gynecology", "obgyn", "ob-gyn"),
    "ophthalmology": ("ophthalmologist", "ophthalmology", "eye", "vision"),
    "ent": ("ent", "ear nose throat", "otolaryngologist"),
    "psychiatry": ("psychiatrist", "psychiatry", "mental health"),
    "dentistry": ("dentist", "dentistry", "dental", "tooth", "teeth"),
}

QUERY_TOPICS: dict[str, tuple[str, ...]] = {
    "prescriptions": ("prescription", "prescriptions", "refill", "refills", "प्रिस्क्रिप्शन", "ಪ್ರಿಸ್ಕ್ರಿಪ್ಷನ್"),
    "lab_results": ("lab result", "lab results", "lab report", "lab reports", "blood test", "test results", "लैब रिपोर्ट", "ಲ್ಯಾಬ್ ವರದಿ"),
    "medical_records": ("medical record", "medical records", "health record", "health records", "patient record", "patient records", "chart"),
    "visit_history": ("visit history", "past visits", "appointment history", "medical history"),
    "billing": ("bill", "billing", "invoice", "payment", "insurance"),
    "profile": ("patient profile", "my details", "my information", "patient id", "demographics"),
}

EXPLICIT_EXIT_PHRASES = {
    "exit",
    "quit",
    "stop",
    "goodbye",
    "bye",
    "bye bye",
    "end session",
    "close session",
    "exit session",
    "quit session",
    "stop session",
    "exit mvi",
    "quit mvi",
    "stop mvi",
    "shut down",
    "shutdown",
}

GREETING_PHRASES = (
    "good morning",
    "good afternoon",
    "good evening",
    "goodmorning",
    "goodafternoon",
    "goodevening",
    "hello",
    "hi",
    "hey",
)

AFFIRMATIVE_PHRASES = {
    "yes",
    "yeah",
    "yep",
    "confirm",
    "confirmed",
    "go ahead",
    "please do",
    "do it",
    "sure",
    "ok",
    "okay",
    "correct",
    "that is correct",
    "thats right",
}

NEGATIVE_PHRASES = {
    "no",
    "nope",
    "nah",
    "never mind",
    "nevermind",
    "abort",
    "do not",
    "dont",
    "cancel that",
    "not now",
}

DIAGNOSIS_OR_RX_PATTERNS = (
    r"\bdiagnos(e|is|ing)\b",
    r"\b(?:what|which) (?:medicine|medication|drug|pill|tablet|antibiotic) should i take\b",
    r"\bprescribe\b",
    r"\bdo i have (?:cancer|diabetes|covid|flu|pneumonia|infection|disease)\b",
    r"\btreat my\b",
)


@dataclass(frozen=True)
class IntentResult:
    """Structured NLU classification output."""

    intent: str
    confidence: float
    entities: dict[str, Any] = field(default_factory=dict)
    response: str = ""
    raw_text: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "intent": self.intent,
            "confidence": self.confidence,
            "entities": dict(self.entities),
            "response": self.response,
        }


def normalize_text(text: str) -> str:
    """Normalize punctuation and contractions while preserving word boundaries."""
    lowered = text.lower().strip()
    lowered = re.sub(r"\ba\.m\.", "am", lowered)
    lowered = re.sub(r"\bp\.m\.", "pm", lowered)
    contractions = {
        "what's": "what is",
        "don't": "do not",
        "can't": "cannot",
        "won't": "will not",
        "i'm": "i am",
        "i'd": "i would",
        "i'll": "i will",
        "it's": "it is",
        "that's": "that is",
    }
    for src, dst in contractions.items():
        lowered = lowered.replace(src, dst)
    cleaned = re.sub(r"[^\w\s:#/\u0900-\u097F\u0C80-\u0CFF-]", " ", lowered)
    return re.sub(r"\s+", " ", cleaned).strip()


MONTH_MAP: dict[str, int] = {
    "jan": 1, "january": 1,
    "feb": 2, "february": 2,
    "mar": 3, "march": 3,
    "apr": 4, "april": 4,
    "may": 5,
    "jun": 6, "june": 6,
    "jul": 7, "july": 7,
    "aug": 8, "august": 8,
    "sep": 9, "sept": 9, "september": 9,
    "oct": 10, "october": 10,
    "nov": 11, "november": 11,
    "dec": 12, "december": 12,
}

WEEKDAY_MAP: dict[str, int] = {
    "monday": 0,
    "tuesday": 1,
    "wednesday": 2,
    "thursday": 3,
    "friday": 4,
    "saturday": 5,
    "sunday": 6,
}


def normalize_appointment_date(
    raw_date: str,
    *,
    reference_date: date | None = None,
    allow_past_dates: bool = False,
) -> tuple[str | None, str | None]:
    """
    Parse natural date expressions dynamically against reference_date (default: today)
    and return (YYYY-MM-DD, error_message). Rejects invalid or past dates.
    """
    today = reference_date if reference_date is not None else date.today()
    cleaned = re.sub(r"\s+", " ", raw_date.lower().replace(",", " ").strip())

    parsed: date | None = None

    if cleaned == "today":
        parsed = today
    elif cleaned == "tomorrow":
        parsed = today + timedelta(days=1)
    elif cleaned == "day after tomorrow":
        parsed = today + timedelta(days=2)
    elif re.fullmatch(r"\d{4}-\d{2}-\d{2}", cleaned):
        try:
            parsed = date.fromisoformat(cleaned)
        except ValueError:
            return None, f"'{raw_date}' is not a valid calendar date."
    elif m := re.fullmatch(r"(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?", cleaned):
        d_num, m_num = int(m.group(1)), int(m.group(2))
        y_num = int(m.group(3)) if m.group(3) else today.year
        if y_num < 100:
            y_num += 2000
        # Support DD/MM/YYYY when first > 12, else MM/DD/YYYY or DD/MM
        if m_num > 12 and d_num <= 12:
            m_num, d_num = d_num, m_num
        try:
            parsed = date(y_num, m_num, d_num)
        except ValueError:
            return None, f"'{raw_date}' is not a valid calendar date."
    elif m := re.fullmatch(
        r"(?:(this|next)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)",
        cleaned,
    ):
        modifier, wd_name = m.group(1), m.group(2)
        target_wd = WEEKDAY_MAP[wd_name]
        days_ahead = (target_wd - today.weekday()) % 7
        if days_ahead == 0 and modifier != "this":
            days_ahead = 7
        parsed = today + timedelta(days=days_ahead)
    elif m := re.fullmatch(
        r"(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?", cleaned
    ):
        day_num = int(m.group(1))
        month_num = MONTH_MAP.get(m.group(2))
        year_num = int(m.group(3)) if m.group(3) else today.year
        if month_num is None:
            return None, f"Unrecognized month in '{raw_date}'."
        try:
            parsed = date(year_num, month_num, day_num)
        except ValueError:
            return None, f"'{raw_date}' is not a valid calendar date."
    elif m := re.fullmatch(
        r"([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?", cleaned
    ):
        month_num = MONTH_MAP.get(m.group(1))
        day_num = int(m.group(2))
        year_num = int(m.group(3)) if m.group(3) else today.year
        if month_num is None:
            return None, f"Unrecognized month in '{raw_date}'."
        try:
            parsed = date(year_num, month_num, day_num)
        except ValueError:
            return None, f"'{raw_date}' is not a valid calendar date."

    if parsed is None:
        return None, f"Could not parse appointment date '{raw_date}'."

    if not allow_past_dates and parsed < today:
        return (
            None,
            f"The date {parsed.isoformat()} is in the past. Please choose today ({today.isoformat()}) or a future date.",
        )

    return parsed.isoformat(), None


_NAMED_TIME_SLOTS: dict[str, str] = {
    "morning": "09:00 AM",
    "afternoon": "02:00 PM",
    "evening": "04:00 PM",
}


def normalize_appointment_time(raw_time: str) -> str:
    """
    Normalize natural or 24-hour time expressions into canonical 'HH:MM AM/PM'
    (e.g., '3 pm' -> '03:00 PM', '15:00' -> '03:00 PM', 'morning' -> '09:00 AM').
    """
    cleaned = re.sub(r"\s+", " ", raw_time.strip().lower()).replace("a.m.", "am").replace("p.m.", "pm")
    if cleaned in _NAMED_TIME_SLOTS:
        return _NAMED_TIME_SLOTS[cleaned]

    m_ampm = re.fullmatch(r"(\d{1,2})(?::(\d{2}))?\s*(am|pm)", cleaned)
    if m_ampm:
        hour = int(m_ampm.group(1))
        minute = int(m_ampm.group(2) or "0")
        meridiem = m_ampm.group(3).upper()
        if 1 <= hour <= 12 and 0 <= minute <= 59:
            return f"{hour:02d}:{minute:02d} {meridiem}"

    m_24h = re.fullmatch(r"(\d{1,2}):(\d{2})", cleaned)
    if m_24h:
        hour = int(m_24h.group(1))
        minute = int(m_24h.group(2))
        if 0 <= hour <= 23 and 0 <= minute <= 59:
            meridiem = "AM" if hour < 12 else "PM"
            hour_12 = hour % 12 or 12
            return f"{hour_12:02d}:{minute:02d} {meridiem}"

    return raw_time.strip()


def extract_entities(
    text: str,
    *,
    reference_date: date | None = None,
    allow_past_dates: bool = False,
) -> dict[str, Any]:
    """Extract medical appointment and doctor entities from user text."""
    normalized = normalize_text(text)
    entities: dict[str, Any] = {}

    # Specialty extraction
    for canonical, keywords in SPECIALTY_SYNONYMS.items():
        for kw in keywords:
            if re.search(rf"\b{re.escape(kw)}\b", normalized):
                entities["specialty"] = canonical
                break
        if "specialty" in entities:
            break

    # Doctor name extraction (e.g., "Dr. Smith", "Dr Anita Rao", "doctor Patel")
    doc_match = re.search(
        r"\b(?:dr\.?|doctor)\s+([a-z]+(?:\s+[a-z]+)?)\b",
        normalized,
    )
    if doc_match:
        candidate = doc_match.group(1)
        stop_words = {
            "appointment", "available", "availability", "near", "in", "for",
            "please", "today", "tomorrow", "who", "that", "here", "at", "on",
        }
        parts = [p for p in candidate.split() if p not in stop_words]
        if parts:
            entities["doctor_name"] = "Dr. " + " ".join(p.capitalize() for p in parts)

    # Appointment ID extraction (e.g., "APT-102", "appointment #45", "id 1234")
    id_match = re.search(
        r"\b(?:apt[- ]?|appointment\s*(?:id|number|#)?\s*#?|id\s*#?)([a-z0-9-]{2,12})\b",
        normalized,
    )
    if id_match:
        val = id_match.group(1)
        if any(ch.isdigit() for ch in val):
            entities["appointment_id"] = val.upper()

    # Date extraction (English + Hindi/Kannada transliterated & native -> ISO YYYY-MM-DD)
    month_names = r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
    date_patterns = (
        r"\b(day after tomorrow|tomorrow|today)\b",
        r"\b((?:this|next)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b",
        r"\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b",
        r"\b(\d{4}-\d{2}-\d{2})\b",
        r"\b(\d{1,2}/\d{1,2}(?:/\d{2,4})?)\b",
        rf"\b(\d{{1,2}}(?:st|nd|rd|th)?\s+{month_names}(?:\s+\d{{4}})?)\b",
        rf"\b({month_names}\s+\d{{1,2}}(?:st|nd|rd|th)?(?:\s*,?\s*\d{{4}})?)\b",
    )
    raw_date_match: str | None = None
    for pat in date_patterns:
        m = re.search(pat, normalized)
        if m:
            raw_date_match = m.group(1)
            break
    if raw_date_match is None:
        if any(w in normalized for w in ("कल", "nale", "ನಾಳೆ")):
            raw_date_match = "tomorrow"
        elif any(w in normalized for w in ("आज", "aaj", "indu", "ಇಂದು")):
            raw_date_match = "today"
        elif "शुक्रवार" in normalized:
            raw_date_match = "friday"

    if raw_date_match is not None:
        iso_date, date_err = normalize_appointment_date(
            raw_date_match,
            reference_date=reference_date,
            allow_past_dates=allow_past_dates,
        )
        if iso_date is not None:
            entities["date"] = iso_date
        elif date_err is not None:
            entities["date_error"] = date_err

    # Time extraction (English + Hindi/Kannada)
    time_patterns = (
        r"\b(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.))\b",
        r"\b(\d{1,2}:\d{2})\b",
        r"\b(in the morning|in the afternoon|in the evening|morning|afternoon|evening)\b",
    )
    for pat in time_patterns:
        m = re.search(pat, normalized)
        if m:
            entities["time"] = m.group(1).replace("in the ", "")
            break
    if "time" not in entities:
        if any(w in normalized for w in ("सुबह", "subah", "beligge", "ಬೆಳಿಗ್ಗೆ")):
            entities["time"] = "morning"
        elif any(w in normalized for w in ("शाम", "shaam", "sanje", "ಸಂಜೆ")):
            entities["time"] = "evening"

    # Query topic extraction for patient_queries
    for topic, keywords in QUERY_TOPICS.items():
        if any(re.search(rf"\b{re.escape(kw)}\b", normalized) for kw in keywords):
            entities["query_topic"] = topic
            break

    return entities


def is_medical_safety_restricted(text: str) -> bool:
    """Return True if the user asks MVI to diagnose or prescribe medication."""
    normalized = normalize_text(text)
    return any(re.search(pat, normalized) for pat in DIAGNOSIS_OR_RX_PATTERNS)


def is_affirmative(text: str) -> bool:
    normalized = normalize_text(text)
    return normalized in AFFIRMATIVE_PHRASES or normalized.startswith("yes ")


def is_negative(text: str) -> bool:
    normalized = normalize_text(text)
    return normalized in NEGATIVE_PHRASES or normalized.startswith("no ")


def _strip_leading_greeting(normalized: str) -> str:
    for phrase in sorted(GREETING_PHRASES, key=len, reverse=True):
        if normalized == phrase:
            return ""
        if normalized.startswith(phrase + " "):
            return normalized[len(phrase) :].strip()
    return normalized


def classify_intent(
    text: str,
    *,
    use_ml: bool = True,
    confidence_threshold: float = 0.45,
) -> IntentResult:
    """Classify user text into a structured IntentResult using hybrid rules + trained ML classifier."""
    if not isinstance(text, str) or not text.strip():
        return IntentResult(
            intent="unknown",
            confidence=0.0,
            response="I did not hear anything. Please try again.",
            raw_text="" if not isinstance(text, str) else text,
        )

    normalized = normalize_text(text)
    entities = extract_entities(text)

    # 1. Explicit exit commands only (never trigger on "stop" inside ordinary sentences)
    if normalized in EXPLICIT_EXIT_PHRASES:
        return IntentResult(
            intent="exit",
            confidence=0.99,
            entities=entities,
            response="Goodbye! Medicare Voice Intelligence is shutting down.",
            raw_text=text,
        )

    # 2. Pure greeting (do not hijack compound requests like "hi, book an appointment")
    remainder = _strip_leading_greeting(normalized)
    if remainder == "" or remainder in {"there", "mvi", "assistant", "doctor", "bot"}:
        return IntentResult(
            intent="greeting",
            confidence=0.95,
            entities=entities,
            response="Hello! Welcome to Medicare Voice Intelligence. How can I assist you today?",
            raw_text=text,
        )

    # Work with remainder if greeting was stripped (e.g., "good morning, find a cardiologist")
    target = remainder if remainder else normalized

    # 3. Safety guardrail: refuse diagnosis or prescribing requests
    if is_medical_safety_restricted(target):
        return IntentResult(
            intent="medical_advice_restricted",
            confidence=0.95,
            entities=entities,
            response=(
                "I cannot provide medical diagnoses or prescribe medication. "
                "I can help you find a doctor or book an appointment with a licensed clinician."
            ),
            raw_text=text,
        )

    # 4. Identity & Capabilities & Time
    if any(
        p in target
        for p in (
            "your name",
            "who are you",
            "what are you",
            "tell me about yourself",
            "introduce yourself",
            "who am i speaking with",
        )
    ):
        return IntentResult(
            intent="identity",
            confidence=0.95,
            entities=entities,
            response="I am Medicare Voice Intelligence, your healthcare voice assistant.",
            raw_text=text,
        )

    if any(
        p in target
        for p in (
            "what can you do",
            "your capabilities",
            "help me",
            "how can you help",
            "what features do you support",
        )
    ):
        return IntentResult(
            intent="capabilities",
            confidence=0.95,
            entities=entities,
            response=(
                "I can help you book, check, reschedule, or cancel appointments, "
                "find doctors by specialty, and check approved patient information."
            ),
            raw_text=text,
        )

    time_phrases = (
        "what time is it",
        "what time it is",
        "what is the time",
        "what is the time now",
        "tell me the time",
        "current time",
        "time now",
    )
    if any(p in target for p in time_phrases):
        current_time = datetime.now().strftime("%I:%M %p")
        return IntentResult(
            intent="time",
            confidence=0.95,
            entities=entities,
            response=f"The current time is {current_time}.",
            raw_text=text,
        )

    # 5. Medical Intents (6 core intents)
    # 5a. Cancel appointment (English + Hindi/Kannada)
    if (
        re.search(r"\b(cancel|delete|drop|call off|radd|raddu)\b", target)
        or any(w in target for w in ("कैंसल", "रद्द", "ರದ್ದು"))
    ) and (
        re.search(r"\b(appointment|appointments|booking|visit|slot)\b", target)
        or any(w in target for w in ("अपॉइंटमेंट", "ಅಪಾಯಿಂಟ್ಮೆಂಟ್"))
        or "appointment_id" in entities
    ):
        return IntentResult(
            intent="cancel_appointment",
            confidence=0.92,
            entities=entities,
            response="I can help cancel your appointment.",
            raw_text=text,
        )

    # 5b. Reschedule appointment (includes Indian English prepone/postpone + Hindi/Kannada)
    if (
        re.search(r"\b(reschedule|rebook|move|postpone|prepone|change|shift)\b", target)
        or any(w in target for w in ("बदल", "ಬದಲಾಯಿಸಿ"))
    ) and (
        re.search(r"\b(appointment|appointments|booking|visit|time|date|slot)\b", target)
        or any(w in target for w in ("अपॉइंटमेंट", "ಅಪಾಯಿಂಟ್ಮೆಂಟ್"))
        or "date" in entities
        or "time" in entities
        or "appointment_id" in entities
    ):
        return IntentResult(
            intent="reschedule_appointment",
            confidence=0.92,
            entities=entities,
            response="I can help reschedule your appointment.",
            raw_text=text,
        )

    # 5c. Patient queries (check before check_appointment so "check my visit history" routes here)
    if "query_topic" in entities or (
        re.search(r"\b(patient|my|meri|mera|nanna)\b", target)
        and re.search(r"\b(record|records|prescription|prescriptions|lab|labs|report|reports|history|bill|billing|profile)\b", target)
    ):
        return IntentResult(
            intent="patient_queries",
            confidence=0.88,
            entities=entities,
            response="I can help look up approved patient information.",
            raw_text=text,
        )

    # 5d. Check appointment (English + Hindi/Kannada)
    if (
        re.search(r"\b(check|status|view|show|list|upcoming|when is|do i have|kab|yavaga)\b", target)
        or any(w in target for w in ("स्टेटस", "चेक", "ಸ್ಥಿತಿ", "ಪರಿಶೀಲಿಸಿ"))
    ) and (
        re.search(r"\b(appointment|appointments|booking|bookings|schedule|scheduled|consultation|visit)\b", target)
        or any(w in target for w in ("अपॉइंटमेंट", "ಅಪಾಯಿಂಟ್ಮೆಂಟ್"))
    ):
        return IntentResult(
            intent="check_appointment",
            confidence=0.9,
            entities=entities,
            response="I can check your appointment details.",
            raw_text=text,
        )

    # 5e. Find doctor (English + Hindi/Kannada)
    if (
        re.search(r"\b(find|search|look up|lookup|recommend|need|available|on duty|which|list|show|batao|dikhao|torisi|yaaru)\b", target)
        or any(w in target for w in ("खोजें", "बताइए", "ಹುಡುಕಿ", "ಯಾರಿದ್ದಾರೆ"))
    ) and (
        "doctor_name" in entities
        or re.search(
            r"\b(doctor|doctors|physician|physicians|specialist|specialists|cardiologist|cardiologists|dermatologist|dermatologists|pediatrician|pediatricians|orthopedist|orthopedists|neurologist|neurologists|dentist|dentists|psychiatrist|gynecologist|ophthalmologist)\b",
            target,
        )
        or any(w in target for w in ("डॉक्टर", "ವೈದ್ಯ"))
    ) or (
        "specialty" in entities
        and not re.search(r"\b(book|schedule|make|fix|get|consult|arrange|cancel|reschedule)\b", target)
        and not any(w in target for w in ("बुक", "फिक्स", "ಬುಕ್", "ಬೇಕ"))
    ):
        return IntentResult(
            intent="find_doctor",
            confidence=0.9,
            entities=entities,
            response="I can help you find a doctor.",
            raw_text=text,
        )

    # 5f. Book appointment (includes Indian English fix/consult/arrange/get + Hindi/Kannada)
    if (
        (
            re.search(r"\b(book|schedule|make|set up|arrange|fix|get|consult|need|beku|karna|karo|chahiye|madi)\b", target)
            or any(w in target for w in ("बुक", "फिक्स", "ಬುಕ್", "ಮಾಡಬೇಕು", "ಮಾಡಿ", "ಬೇಕು"))
        )
        and (
            re.search(
                r"\b(appointment|appointments|booking|visit|consultation|checkup|doctor|slot|cardiologist|dermatologist|pediatrician|orthopedist|neurologist|dentist|psychiatrist|gynecologist|ophthalmologist)\b",
                target,
            )
            or any(w in target for w in ("अपॉइंटमेंट", "ಅಪಾಯಿಂಟ್ಮೆಂಟ್", "डॉक्टर", "ವೈದ್ಯ"))
        )
    ) or re.fullmatch(r"(?:an?\s+)?appointments?", target):
        return IntentResult(
            intent="book_appointment",
            confidence=0.9,
            entities=entities,
            response="I can help you book an appointment.",
            raw_text=text,
        )

    # 6. Ambiguous appointment mention
    if re.search(r"\b(appointment|appointments)\b", target):
        return IntentResult(
            intent="appointment_ambiguous",
            confidence=0.6,
            entities=entities,
            response=(
                "Would you like to book, check, reschedule, or cancel an appointment?"
            ),
            raw_text=text,
        )

    # 7. Trained ML Classifier fallback for Hindi/Kannada/Indian-English/paraphrased utterances
    if use_ml:
        ml_model = _get_ml_model()
        if ml_model is not None:
            probs = ml_model.predict_proba([text])[0]
            best_idx = int(probs.argmax())
            ml_intent = str(ml_model.classes_[best_idx])
            ml_conf = round(float(probs[best_idx]), 4)
            if ml_conf >= confidence_threshold and ml_intent != "unknown":
                ml_responses = {
                    "book_appointment": "I can help you book an appointment.",
                    "find_doctor": "I can help you find a doctor.",
                    "check_appointment": "I can check your appointment details.",
                    "cancel_appointment": "I can help cancel your appointment.",
                    "reschedule_appointment": "I can help reschedule your appointment.",
                    "patient_queries": "I can help look up approved patient information.",
                    "greeting": "Hello! Welcome to Medicare Voice Intelligence. How can I assist you today?",
                }
                return IntentResult(
                    intent=ml_intent,
                    confidence=ml_conf,
                    entities=entities,
                    response=ml_responses.get(ml_intent, "How can I assist you with MediCare Pro?"),
                    raw_text=text,
                )
            return IntentResult(
                intent="unknown",
                confidence=ml_conf,
                entities=entities,
                response=(
                    "I am not completely sure what you need. Could you clarify if you want "
                    "to book, check, reschedule, or cancel an appointment, find a doctor, or check patient records?"
                ),
                raw_text=text,
            )

    return IntentResult(
        intent="unknown",
        confidence=0.0,
        entities=entities,
        response="Sorry, I could not understand your request. Please try saying that again.",
        raw_text=text,
    )


def recognize_intent(text: str) -> dict[str, Any]:
    """Backward-compatible intent recognition function returning a dictionary."""
    return classify_intent(text).to_dict()
