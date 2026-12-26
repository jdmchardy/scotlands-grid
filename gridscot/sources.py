"""Thin clients for the two public data sources. Neither needs an API key."""
import csv
import io
import logging
import time
from datetime import date

import httpx

from .config import ELEXON, NESO, REFERENCE

log = logging.getLogger("gridscot")


class SourceError(RuntimeError):
    pass


class Http:
    def __init__(self):
        # energyconsents.scot leaves a link out of its certificate chain. This supplies it. The chain is still checked.
        trust = httpx.create_ssl_context()
        trust.load_verify_locations(REFERENCE / "digicert-g2-2020.pem")
        self.client = httpx.Client(timeout=90, follow_redirects=True, verify=trust,
                                   headers={"User-Agent": "scotland-grid/0.1"})

    def get(self, url, params=None, tries=5):
        last = None
        for n in range(tries):
            try:
                r = self.client.get(url, params=params)
                if r.status_code != 429 and r.status_code < 500:
                    if r.status_code >= 400:
                        raise SourceError(f"{r.status_code} from {r.url}")
                    return r
                last = f"HTTP {r.status_code}"
            except httpx.TransportError as e:
                last = repr(e)
                if "403" in last:          # a proxy refusal will not change on retry
                    break
            time.sleep(min(2 ** n, 20))
        raise SourceError(f"{url}: {last}")


class Elexon:
    def __init__(self, http: Http):
        self.http = http

    def rows(self, path, params=None) -> list[dict]:
        body = self.http.get(ELEXON + path, params).json()
        return body.get("data", []) if isinstance(body, dict) else body

    def units(self):
        return self.rows("/reference/bmunits/all")

    def accepted(self, what: str, side: str, d: date):
        """what: volumes | cashflows. side: bid | offer."""
        return self.rows(f"/balancing/settlement/indicative/{what}/all/{side}/{d}")

    def metered_day(self, d: date, units: list[str]):
        return self.rows("/datasets/B1610/stream", {
            "settlementDateFrom": d, "settlementDateTo": d,
            "settlementPeriodFrom": 1, "settlementPeriodTo": 50,   # without these only period 1 comes back
            "bmUnit": units})

    def notifications(self, d: date, period: int):
        return self.rows("/balancing/physical/all", {"dataset": "PN", "settlementDate": d, "settlementPeriod": period})

    def acceptances(self, d: date, period: int):
        return self.rows("/balancing/acceptances/all", {"settlementDate": d, "settlementPeriod": period})

    def system_prices(self, d: date):
        return self.rows(f"/balancing/settlement/system-prices/{d}")

    def market_index(self, t0: str, t1: str):
        return self.rows("/balancing/pricing/market-index", {"from": t0, "to": t1, "dataProviders": "APXMIDP"})

    def demand(self, d0: date, d1: date):
        return self.rows("/demand/outturn", {"settlementDateFrom": d0, "settlementDateTo": d1})

    def fuel_now(self):
        return self.rows("/datasets/FUELINST", {"format": "json"})


class Neso:
    """The NESO data portal is a CKAN catalogue: datasets hold dated CSV resources."""

    def __init__(self, http: Http):
        self.http = http

    def resources(self, dataset: str) -> list[dict]:
        body = self.http.get(f"{NESO}/package_show", {"id": dataset}).json()
        return [r for r in body["result"]["resources"] if (r.get("format") or "").upper() == "CSV"]

    def table(self, resource: dict) -> list[dict]:
        text = self.http.get(resource["url"]).content.decode("utf-8-sig", "replace")
        return [{(k or "").strip().upper(): v for k, v in row.items()} for row in csv.DictReader(io.StringIO(text))]
