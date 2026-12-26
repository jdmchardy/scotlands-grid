"""Settlement periods are half hours of the *local* day, so a day has 46, 48 or 50.
Everything is stored against the UTC start of the half hour, in epoch seconds."""
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

LONDON = ZoneInfo("Europe/London")
HALF_HOUR = 1800


def day_start(d: date) -> int:
    return int(datetime.combine(d, time(), LONDON).timestamp())


def periods_in(d: date) -> int:
    return (day_start(d + timedelta(days=1)) - day_start(d)) // HALF_HOUR


def ts_of(d: date, period: int) -> int:
    return day_start(d) + (period - 1) * HALF_HOUR


def period_of(ts: float) -> tuple[date, int]:
    d = datetime.fromtimestamp(ts, LONDON).date()
    return d, int(ts - day_start(d)) // HALF_HOUR + 1


def parse_utc(s: str) -> float:
    dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).timestamp()


def parse_local(s: str) -> int:
    dt = datetime.fromisoformat(s.strip().replace("Z", ""))
    return int(dt.replace(tzinfo=LONDON).timestamp())


def today() -> date:
    return datetime.now(LONDON).date()


def days(a: date, b: date):
    while a <= b:
        yield a
        a += timedelta(days=1)
