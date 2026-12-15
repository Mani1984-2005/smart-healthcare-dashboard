"""Generate a leak-free synthetic multilingual healthcare NLU dataset (train/val/test)."""

from __future__ import annotations

import json
import random
from pathlib import Path


BASE_DIR = Path(__file__).resolve().parents[1]
DATA_DIR = BASE_DIR / "data"

SPECIALTIES = [
    ("cardiology", ["cardiologist", "heart doctor", "cardiology", "heart specialist"]),
    ("dermatology", ["dermatologist", "skin doctor", "dermatology", "skin specialist"]),
    ("pediatrics", ["pediatrician", "child doctor", "pediatrics", "kids specialist"]),
    ("orthopedics", ["orthopedist", "bone doctor", "orthopedics", "joint specialist"]),
    ("neurology", ["neurologist", "brain doctor", "neurology", "nerve specialist"]),
    ("general_medicine", ["general physician", "primary care", "general medicine", "family doctor"]),
    ("ophthalmology", ["ophthalmologist", "eye doctor", "ophthalmology", "eye specialist"]),
    ("ent", ["ent specialist", "ent doctor", "ear nose throat doctor"]),
    ("dentistry", ["dentist", "dental doctor", "dentistry"]),
]

DOCTORS = ["Dr. Maya Lin", "Dr. Arjun Rao", "Dr. Anita Sharma", "Dr. Patel", "Dr. Smith", "Dr. Kavita Nair"]
DATES = ["today", "tomorrow", "Monday", "next Friday", "2026-12-20", "December 18"]
TIMES = ["9 am", "10:30 am", "2 pm", "4:15 pm", "morning", "afternoon", "evening"]
APT_IDS = ["APT-101", "APT-204", "APT-309", "APT-512", "APT-77"]


def build_examples() -> list[dict]:
    examples: list[dict] = []

    def add(text: str, intent: str, lang: str = "en", entities: dict | None = None) -> None:
        examples.append(
            {
                "text": text.strip(),
                "intent": intent,
                "language": lang,
                "entities": entities or {},
            }
        )

    # 1. book_appointment (English, Indian English, Hindi, Kannada)
    for spec, terms in SPECIALTIES:
        for term in terms:
            for d in DATES[:4]:
                for t in TIMES[:3]:
                    add(f"Book an appointment with a {term} {d} at {t}", "book_appointment", "en", {"specialty": spec, "date": d, "time": t})
                    add(f"Kindly schedule my OPD visit for {term} on {d} {t}", "book_appointment", "en-IN", {"specialty": spec, "date": d, "time": t})
            add(f"I want to consult a {term}", "book_appointment", "en", {"specialty": spec})
            add(f"Can you fix an appointment with {term} please", "book_appointment", "en-IN", {"specialty": spec})

    for doc in DOCTORS:
        for d in DATES[:3]:
            add(f"Book an appointment with {doc} for {d}", "book_appointment", "en", {"doctor_name": doc, "date": d})
            add(f"Please arrange a consultation with {doc} {d} morning", "book_appointment", "en-IN", {"doctor_name": doc, "date": d, "time": "morning"})

    hindi_book = [
        ("मुझे अपॉइंटमेंट बुक करना है", "hi", {}),
        ("कल सुबह डॉक्टर से मिलने का अपॉइंटमेंट बुक करें", "hi", {"date": "tomorrow", "time": "morning"}),
        ("कार्डियोलॉजिस्ट के साथ अपॉइंटमेंट फिक्स कर दीजिए", "hi", {"specialty": "cardiology"}),
        ("mujhe appointment book karna hai", "hi-Latn", {}),
        ("kal subah dermatologist ke saath appointment book karo", "hi-Latn", {"specialty": "dermatology", "date": "tomorrow", "time": "morning"}),
        ("doctor ke paas appointment chahiye tomorrow evening", "hi-Latn", {"date": "tomorrow", "time": "evening"}),
        ("aaj shaam ko general physician ka appointment fix karo", "hi-Latn", {"specialty": "general_medicine", "date": "today", "time": "evening"}),
    ]
    for txt, lang, ent in hindi_book:
        add(txt, "book_appointment", lang, ent)

    kannada_book = [
        ("ನನಗೆ ಅಪಾಯಿಂಟ್ಮೆಂಟ್ ಬುಕ್ ಮಾಡಬೇಕು", "kn", {}),
        ("ನಾಳೆ ಬೆಳಿಗ್ಗೆ ವೈದ್ಯರ ಅಪಾಯಿಂಟ್ಮೆಂಟ್ ಬುಕ್ ಮಾಡಿ", "kn", {"date": "tomorrow", "time": "morning"}),
        ("ಚರ್ಮರೋಗ ತಜ್ಞರ ಜೊತೆ ಅಪಾಯಿಂಟ್ಮೆಂಟ್ ಬೇಕು", "kn", {"specialty": "dermatology"}),
        ("nanage appointment book madbeku", "kn-Latn", {}),
        ("nale beligge cardiologist appointment fix madi", "kn-Latn", {"specialty": "cardiology", "date": "tomorrow", "time": "morning"}),
        ("doctor appointment beku today afternoon", "kn-Latn", {"date": "today", "time": "afternoon"}),
        ("dentist hathira appointment book madi tomorrow", "kn-Latn", {"specialty": "dentistry", "date": "tomorrow"}),
    ]
    for txt, lang, ent in kannada_book:
        add(txt, "book_appointment", lang, ent)

    # 2. find_doctor
    for spec, terms in SPECIALTIES:
        for term in terms:
            add(f"Find a {term}", "find_doctor", "en", {"specialty": spec})
            add(f"Search available {term} doctors", "find_doctor", "en", {"specialty": spec})
            add(f"Which {term} is available today?", "find_doctor", "en-IN", {"specialty": spec, "date": "today"})
            add(f"Show me {term} list", "find_doctor", "en", {"specialty": spec})
    for doc in DOCTORS:
        add(f"Search for {doc}", "find_doctor", "en", {"doctor_name": doc})
        add(f"Is {doc} available?", "find_doctor", "en", {"doctor_name": doc})

    for txt, lang, ent in [
        ("कार्डियोलॉजिस्ट डॉक्टर खोजें", "hi", {"specialty": "cardiology"}),
        ("अच्छे स्किन डॉक्टर बताइए", "hi", {"specialty": "dermatology"}),
        ("koi accha heart doctor batao", "hi-Latn", {"specialty": "cardiology"}),
        ("available dermatologist doctor dikhao", "hi-Latn", {"specialty": "dermatology"}),
        ("ವೈದ್ಯರನ್ನು ಹುಡುಕಿ", "kn", {}),
        ("ಹೃದಯ ತಜ್ಞರು ಯಾರಿದ್ದಾರೆ", "kn", {"specialty": "cardiology"}),
        ("cardiologist doctor yaaru iddare", "kn-Latn", {"specialty": "cardiology"}),
        ("available skin doctor torisi", "kn-Latn", {"specialty": "dermatology"}),
    ]:
        add(txt, "find_doctor", lang, ent)

    # 3. check_appointment
    check_phrases = [
        "Check my appointment",
        "Check my upcoming appointments",
        "What is my appointment status?",
        "When is my next doctor visit?",
        "Show my scheduled appointments",
        "Do I have any appointment today?",
        "Kindly check my booking status",
        "List my appointments please",
    ]
    for p in check_phrases:
        add(p, "check_appointment", "en")
    for aid in APT_IDS:
        add(f"Check status of appointment {aid}", "check_appointment", "en", {"appointment_id": aid})
        add(f"What is the status of {aid}?", "check_appointment", "en", {"appointment_id": aid})
    for txt, lang, ent in [
        ("मेरा अपॉइंटमेंट स्टेटस चेक करें", "hi", {}),
        ("mera appointment kab hai", "hi-Latn", {}),
        ("upcoming appointment dikhao", "hi-Latn", {}),
        ("ನನ್ನ ಅಪಾಯಿಂಟ್ಮೆಂಟ್ ಸ್ಥಿತಿ ಪರಿಶೀಲಿಸಿ", "kn", {}),
        ("nanna appointment yavaga ide", "kn-Latn", {}),
        ("appointment status check madi", "kn-Latn", {}),
    ]:
        add(txt, "check_appointment", lang, ent)

    # 4. cancel_appointment
    for aid in APT_IDS:
        add(f"Cancel appointment {aid}", "cancel_appointment", "en", {"appointment_id": aid})
        add(f"Please cancel my booking {aid}", "cancel_appointment", "en", {"appointment_id": aid})
        add(f"Drop appointment {aid}", "cancel_appointment", "en", {"appointment_id": aid})
    for d in DATES[:4]:
        add(f"Cancel my appointment on {d}", "cancel_appointment", "en", {"date": d})
    for doc in DOCTORS[:3]:
        add(f"Cancel my visit with {doc}", "cancel_appointment", "en", {"doctor_name": doc})
    for txt, lang, ent in [
        ("मेरा अपॉइंटमेंट कैंसल करें", "hi", {}),
        ("mera appointment cancel kar do", "hi-Latn", {}),
        ("kal ka appointment radd karo", "hi-Latn", {"date": "tomorrow"}),
        ("ನನ್ನ ಅಪಾಯಿಂಟ್ಮೆಂಟ್ ರದ್ದು ಮಾಡಿ", "kn", {}),
        ("nanna appointment cancel madi", "kn-Latn", {}),
        ("appointment raddu madbeku", "kn-Latn", {}),
    ]:
        add(txt, "cancel_appointment", lang, ent)

    # 5. reschedule_appointment
    for aid in APT_IDS:
        for d in DATES[:3]:
            for t in TIMES[:2]:
                add(f"Reschedule appointment {aid} to {d} at {t}", "reschedule_appointment", "en", {"appointment_id": aid, "date": d, "time": t})
    for d in DATES[:4]:
        for t in TIMES[:2]:
            add(f"Move my appointment to {d} at {t}", "reschedule_appointment", "en", {"date": d, "time": t})
            add(f"Kindly postpone my appointment to {d} {t}", "reschedule_appointment", "en-IN", {"date": d, "time": t})
            add(f"Can we prepone my visit to {d} {t}", "reschedule_appointment", "en-IN", {"date": d, "time": t})
    for txt, lang, ent in [
        ("मेरा अपॉइंटमेंट शुक्रवार को बदल दें", "hi", {"date": "friday"}),
        ("mera appointment tomorrow shift kar do", "hi-Latn", {"date": "tomorrow"}),
        ("appointment time 3 pm pe change karo", "hi-Latn", {"time": "3 pm"}),
        ("ನನ್ನ ಅಪಾಯಿಂಟ್ಮೆಂಟ್ ಬೇರೆ ದಿನಕ್ಕೆ ಬದಲಾಯಿಸಿ", "kn", {}),
        ("nanna appointment tomorrow change madi", "kn-Latn", {"date": "tomorrow"}),
        ("appointment friday 4 pm ge move madi", "kn-Latn", {"date": "friday", "time": "4 pm"}),
    ]:
        add(txt, "reschedule_appointment", lang, ent)

    # 6. patient_queries
    pq_templates = [
        ("Show my prescriptions", "prescriptions"),
        ("Check my prescription refills", "prescriptions"),
        ("List my active medications on record", "prescriptions"),
        ("Show my lab results", "lab_results"),
        ("Check my blood test report", "lab_results"),
        ("Are my lab reports ready?", "lab_results"),
        ("Show my medical records", "medical_records"),
        ("Check my visit history", "visit_history"),
        ("Show my billing invoices", "billing"),
        ("Check my pending hospital bill", "billing"),
        ("Show my patient profile details", "profile"),
    ]
    for phrase, topic in pq_templates:
        add(phrase, "patient_queries", "en", {"query_topic": topic})
        add(f"Kindly {phrase[0].lower() + phrase[1:]}", "patient_queries", "en-IN", {"query_topic": topic})
    for txt, lang, ent in [
        ("मेरी लैब रिपोर्ट दिखाएं", "hi", {"query_topic": "lab_results"}),
        ("meri prescription dikhao", "hi-Latn", {"query_topic": "prescriptions"}),
        ("mera billing invoice check karo", "hi-Latn", {"query_topic": "billing"}),
        ("ನನ್ನ ಲ್ಯಾಬ್ ವರದಿ ತೋರಿಸಿ", "kn", {"query_topic": "lab_results"}),
        ("nanna lab report torisi", "kn-Latn", {"query_topic": "lab_results"}),
        ("nanna prescription details beku", "kn-Latn", {"query_topic": "prescriptions"}),
    ]:
        add(txt, "patient_queries", lang, ent)

    # 7. Supporting intents: greeting, identity, capabilities, time, exit, medical_advice_restricted, unknown
    for g in ["hello", "hi", "hey", "good morning", "good afternoon", "good evening", "namaste", "ನಮಸ್ಕಾರ"]:
        add(g, "greeting", "en")
    for ident in ["who are you", "what is your name", "what are you", "tell me about yourself"]:
        add(ident, "identity", "en")
    for cap in ["what can you do", "your capabilities", "how can you help me", "help me"]:
        add(cap, "capabilities", "en")
    for tm in ["what time is it", "what's the time", "tell me the current time", "time now"]:
        add(tm, "time", "en")
    for ex in ["exit", "quit", "goodbye", "end session", "stop session", "quit mvi"]:
        add(ex, "exit", "en")
    for med in [
        "what medicine should I take for fever?",
        "diagnose my headache",
        "prescribe an antibiotic for cough",
        "do I have diabetes?",
        "which tablet should I take for stomach pain?",
        "please diagnose my chest pain",
    ]:
        add(med, "medical_advice_restricted", "en")
    for unk in [
        "don't stop listening",
        "I need a bus stop clinic",
        "the weather is nice today",
        "play some music",
        "order food online",
        "what is the capital of France",
    ]:
        add(unk, "unknown", "en")

    # Deduplicate strictly by normalized lowercase text to prevent train/val/test leakage
    seen: set[str] = set()
    unique: list[dict] = []
    for item in examples:
        key = item["text"].lower()
        if key not in seen:
            seen.add(key)
            unique.append(item)
    return unique


def main() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    all_examples = build_examples()

    rng = random.Random(42)
    # Stratified split (70% train / 15% val / 15% test) with zero text overlap
    by_intent: dict[str, list[dict]] = {}
    for ex in all_examples:
        by_intent.setdefault(ex["intent"], []).append(ex)

    train, val, test = [], [], []
    for intent, rows in sorted(by_intent.items()):
        rng.shuffle(rows)
        n = len(rows)
        n_val = max(1, int(round(n * 0.15))) if n >= 5 else 0
        n_test = max(1, int(round(n * 0.15))) if n >= 3 else 0
        n_train = n - n_val - n_test
        if n_train < 1:
            n_train = n
            n_val = 0
            n_test = 0
        train.extend(rows[:n_train])
        val.extend(rows[n_train : n_train + n_val])
        test.extend(rows[n_train + n_val :])

    for name, split in [("train.jsonl", train), ("val.jsonl", val), ("test.jsonl", test)]:
        path = DATA_DIR / name
        with path.open("w", encoding="utf-8") as fh:
            for row in split:
                fh.write(json.dumps(row, ensure_ascii=False) + "\n")

    print(f"Dataset generated: total={len(all_examples)} train={len(train)} val={len(val)} test={len(test)}")
    for intent, rows in sorted(by_intent.items()):
        print(f"  {intent}: {len(rows)}")


if __name__ == "__main__":
    main()
